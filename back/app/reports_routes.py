"""
Sales, Financial, and Inventory Consumption Reports API.

Accounting Formulas & Business Rules:
1. Business Timezone: All order timestamps (`paid_at` if settled, else `created_at`) and
   inventory movements are converted to `ZoneInfo(tenant.timezone)` (defaulting to UTC when unset)
   before range filtering and daily/weekly/monthly/hourly grouping.
2. Revenue Recognition: Only non-deleted orders in `REVENUE_STATUSES` (`paid`, `completed`) count
   toward paid revenue. Cancelled, soft-deleted, or unpaid open orders NEVER count as paid revenue.
3. Revenue vs Profit & Cost:
   - `revenue_cents` = SUM(active `order_item.price_cents * order_item.quantity`)
   - `cost_cents` = SUM(active `order_item.cost_cents * order_item.quantity`)
   - `profit_cents` = `revenue_cents - cost_cents`
   - `average_revenue_per_order_cents` = `total_revenue_cents // total_orders` (0 when empty)
4. Discounts, Taxes & Void/Refund Visibility:
   - `total_discounts_cents` = item-level (`order_item.discount_cents * quantity`) + order-level
     (`loyalty_discount_cents`) on revenue orders in range.
   - `total_tax_cents` = SUM(`order_item.tax_amount_cents` for active items on revenue orders).
   - `total_refunded_or_voided_cents` = SUM(voided `order_payment.amount_cents`) + cancelled
     orders total value in range (reported separately so gross revenue is never inflated or silently reduced).
5. Batched Loading: Tables, floors, staff users, order items, products, payments, and inventory
   transactions are preloaded in bulk per request to avoid N+1 database queries.
"""

from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from io import BytesIO, StringIO
from typing import Annotated, Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlmodel import Session, select

from . import models
from .db import get_session
from .inventory_models import InventoryItem, InventoryTransaction, TransactionType
from .permissions import Permission, require_permission
from .rate_limits import admin_user_limit
from .report_export_i18n import report_export_labels
from .work_session_serialization import serialize_work_session

router = APIRouter()

# Order statuses we count as "revenue"
REVENUE_STATUSES = {models.OrderStatus.paid, models.OrderStatus.completed}
# Item statuses we exclude from revenue
EXCLUDED_ITEM_STATUSES = {models.OrderItemStatus.cancelled}


def _resolve_tenant_tz(tenant: models.Tenant | None) -> timezone | ZoneInfo:
    raw = (getattr(tenant, "timezone", None) or "").strip() if tenant else ""
    if not raw:
        return timezone.utc
    try:
        return ZoneInfo(raw)
    except ZoneInfoNotFoundError:
        return timezone.utc


def _to_local_dt(d: datetime | None, tz: timezone | ZoneInfo) -> datetime | None:
    if not d or not isinstance(d, datetime):
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.astimezone(tz)


def _revenue_date(order: models.Order) -> datetime | None:
    """Date used for attributing revenue (paid_at if set, else created_at)."""
    return order.paid_at or order.created_at


def _in_range(
    d: datetime | None,
    from_date: date,
    to_date: date,
    tz: timezone | ZoneInfo = timezone.utc,
) -> bool:
    if not d:
        return False
    if isinstance(d, datetime):
        local = _to_local_dt(d, tz)
        d_date = local.date() if local else d.date()
    else:
        d_date = d
    return from_date <= d_date <= to_date


def _normalize_payment_method(raw: str | None) -> str:
    m = (raw or "").strip().lower()[:32]
    return m or "unknown"


def _load_report_context(
    session: Session,
    tenant_id: int,
    from_date: date,
    to_date: date,
) -> dict[str, Any]:
    """Batch-load all tenant records needed across report builders (zero N+1)."""
    tenant = session.get(models.Tenant, tenant_id)
    tz = _resolve_tenant_tz(tenant)

    all_orders = list(
        session.exec(
            select(models.Order)
            .where(models.Order.tenant_id == tenant_id)
            .where(models.Order.deleted_at.is_(None))
            .order_by(models.Order.created_at.asc())
        ).all()
    )

    revenue_orders: list[tuple[models.Order, datetime]] = []
    cancelled_orders: list[tuple[models.Order, datetime]] = []
    for order in all_orders:
        if order.status in REVENUE_STATUSES:
            rev_dt = _revenue_date(order)
            local_dt = _to_local_dt(rev_dt, tz)
            if local_dt and from_date <= local_dt.date() <= to_date:
                revenue_orders.append((order, local_dt))
        elif order.status == models.OrderStatus.cancelled:
            canc_dt = order.cancelled_at or order.created_at
            local_dt = _to_local_dt(canc_dt, tz)
            if local_dt and from_date <= local_dt.date() <= to_date:
                cancelled_orders.append((order, local_dt))

    order_ids = [o.id for o, _ in revenue_orders if o.id is not None]
    canc_ids = [o.id for o, _ in cancelled_orders if o.id is not None]
    combined_order_ids = list(set(order_ids + canc_ids))

    items_by_order: dict[int, list[models.OrderItem]] = defaultdict(list)
    if combined_order_ids:
        for it in session.exec(
            select(models.OrderItem).where(models.OrderItem.order_id.in_(combined_order_ids))
        ).all():
            items_by_order[it.order_id].append(it)

    tables_list = list(
        session.exec(select(models.Table).where(models.Table.tenant_id == tenant_id)).all()
    )
    tables_by_id = {t.id: t for t in tables_list if t.id is not None}

    floors_by_id = {
        f.id: f
        for f in session.exec(
            select(models.Floor).where(models.Floor.tenant_id == tenant_id)
        ).all()
        if f.id is not None
    }
    users_by_id = {
        u.id: u
        for u in session.exec(
            select(models.User).where(models.User.tenant_id == tenant_id)
        ).all()
        if u.id is not None
    }

    products_list = list(
        session.exec(select(models.Product).where(models.Product.tenant_id == tenant_id)).all()
    )
    products_by_id = {p.id: p for p in products_list if p.id is not None}

    payments_by_order: dict[int, list[models.OrderPayment]] = defaultdict(list)
    voided_payments_in_range: list[models.OrderPayment] = []
    if order_ids:
        all_payments = list(
            session.exec(
                select(models.OrderPayment)
                .where(models.OrderPayment.tenant_id == tenant_id)
                .where(models.OrderPayment.order_id.in_(order_ids))
                .order_by(models.OrderPayment.paid_at.asc(), models.OrderPayment.id.asc())
            ).all()
        )
    else:
        all_payments = list(
            session.exec(
                select(models.OrderPayment)
                .where(models.OrderPayment.tenant_id == tenant_id)
                .where(models.OrderPayment.voided_at.is_not(None))
            ).all()
        )

    payment_ids_with_alloc: list[int] = []
    for p in all_payments:
        if p.voided_at is None:
            payments_by_order[p.order_id].append(p)
            if p.id is not None:
                payment_ids_with_alloc.append(p.id)

    # Include any voided payment whose voided_at falls inside [from_date, to_date] in tenant tz
    for vp in session.exec(
        select(models.OrderPayment)
        .where(models.OrderPayment.tenant_id == tenant_id)
        .where(models.OrderPayment.voided_at.is_not(None))
    ).all():
        v_local = _to_local_dt(vp.voided_at, tz)
        if v_local and from_date <= v_local.date() <= to_date:
            voided_payments_in_range.append(vp)

    allocs_by_payment: dict[int, list[models.OrderPaymentItem]] = defaultdict(list)
    if payment_ids_with_alloc:
        for alloc in session.exec(
            select(models.OrderPaymentItem).where(
                models.OrderPaymentItem.order_payment_id.in_(payment_ids_with_alloc)
            )
        ).all():
            allocs_by_payment[alloc.order_payment_id].append(alloc)

    return {
        "tenant": tenant,
        "tz": tz,
        "revenue_orders": revenue_orders,
        "cancelled_orders": cancelled_orders,
        "items_by_order": items_by_order,
        "tables": tables_list,
        "tables_by_id": tables_by_id,
        "floors_by_id": floors_by_id,
        "users_by_id": users_by_id,
        "products_list": products_list,
        "products_by_id": products_by_id,
        "payments_by_order": payments_by_order,
        "allocs_by_payment": allocs_by_payment,
        "voided_payments_in_range": voided_payments_in_range,
    }


def _waiter_name_from_ctx(order: models.Order, ctx: dict[str, Any]) -> tuple[int | None, str]:
    users_by_id = ctx["users_by_id"]
    tables_by_id = ctx["tables_by_id"]
    floors_by_id = ctx["floors_by_id"]

    tip_uid = getattr(order, "tip_attributed_user_id", None)
    if tip_uid and tip_uid in users_by_id:
        u = users_by_id[tip_uid]
        return tip_uid, (u.full_name or u.email or str(tip_uid))

    table = tables_by_id.get(order.table_id) if order.table_id is not None else None
    if table:
        waiter_id = table.assigned_waiter_id
        if waiter_id is None and table.floor_id:
            floor = floors_by_id.get(table.floor_id)
            if floor:
                waiter_id = floor.default_waiter_id
        if waiter_id:
            u = users_by_id.get(waiter_id)
            return waiter_id, ((u.full_name or u.email) if u else str(waiter_id))
    return None, "Unassigned"


def _build_payment_method_sections(
    ctx: dict[str, Any],
    item_rows: list[dict],
) -> dict:
    """Cash/card/UPI/online totals from payment legs; split bills use legs (#470)."""
    by_method: dict[str, dict] = defaultdict(
        lambda: {"amount_cents": 0, "tips_cents": 0, "order_count": set()}
    )
    by_day_method: dict[tuple[str, str], int] = defaultdict(int)
    by_method_category: dict[tuple[str, str], int] = defaultdict(int)
    by_method_table: dict[tuple[str, str], int] = defaultdict(int)

    items_by_order_rows: dict[int, list[dict]] = defaultdict(list)
    for r in item_rows:
        items_by_order_rows[r["order_id"]].append(r)

    tables_by_id = ctx["tables_by_id"]
    products_by_id = ctx["products_by_id"]
    payments_by_order = ctx["payments_by_order"]
    allocs_by_payment = ctx["allocs_by_payment"]

    order_item_lookup: dict[int, models.OrderItem] = {}
    for lst in ctx["items_by_order"].values():
        for oi in lst:
            if oi.id is not None:
                order_item_lookup[oi.id] = oi

    for order, local_dt in ctx["revenue_orders"]:
        day = local_dt.strftime("%Y-%m-%d")
        table = tables_by_id.get(order.table_id) if order.table_id is not None else None
        table_name = table.name if table else "Unknown"
        order_items = items_by_order_rows.get(order.id or 0, [])
        item_rev_total = sum(int(r["revenue_cents"]) for r in order_items)

        payments = payments_by_order.get(order.id or 0, [])
        if payments:
            for p in payments:
                method = _normalize_payment_method(p.payment_method)
                amt = int(p.amount_cents or 0)
                tip = int(p.tip_amount_cents or 0)
                by_method[method]["amount_cents"] += amt
                by_method[method]["tips_cents"] += tip
                by_method[method]["order_count"].add(order.id)
                by_day_method[(day, method)] += amt

                allocs = allocs_by_payment.get(p.id or 0, [])
                if allocs:
                    for a in allocs:
                        oi = order_item_lookup.get(a.order_item_id)
                        product = products_by_id.get(oi.product_id) if oi else None
                        category = (product.category or "Uncategorized") if product else "Uncategorized"
                        line_amt = int(a.amount_cents or 0)
                        by_method_category[(method, category)] += line_amt
                        by_method_table[(method, table_name)] += line_amt
                else:
                    base = max(0, amt - tip)
                    if base <= 0 or item_rev_total <= 0:
                        by_method_table[(method, table_name)] += base
                        continue
                    allocated = 0
                    for i, r in enumerate(order_items):
                        if i == len(order_items) - 1:
                            share = base - allocated
                        else:
                            share = (base * int(r["revenue_cents"])) // item_rev_total
                            allocated += share
                        cat = r.get("category") or "Uncategorized"
                        by_method_category[(method, cat)] += share
                        by_method_table[(method, table_name)] += share
        else:
            method = _normalize_payment_method(order.payment_method)
            tip = int(order.tip_amount_cents or 0)
            surcharge = int(getattr(order, "floor_surcharge_cents", 0) or 0)
            amt = item_rev_total + tip + surcharge
            if amt <= 0 and tip <= 0 and surcharge <= 0:
                continue
            by_method[method]["amount_cents"] += amt
            by_method[method]["tips_cents"] += tip
            by_method[method]["order_count"].add(order.id)
            by_day_method[(day, method)] += amt
            for r in order_items:
                cat = r.get("category") or "Uncategorized"
                by_method_category[(method, cat)] += int(r["revenue_cents"])
                by_method_table[(method, table_name)] += int(r["revenue_cents"])
            if tip > 0:
                by_method_table[(method, table_name)] += tip
            if surcharge > 0:
                by_method_table[(method, table_name)] += surcharge

    by_payment_method = [
        {
            "payment_method": k,
            "amount_cents": v["amount_cents"],
            "tips_cents": v["tips_cents"],
            "order_count": len(v["order_count"]),
        }
        for k, v in sorted(by_method.items(), key=lambda x: -x[1]["amount_cents"])
    ]
    by_payment_method_daily = [
        {"date": d, "payment_method": m, "amount_cents": amt}
        for (d, m), amt in sorted(by_day_method.items(), key=lambda x: (x[0][0], -x[1]))
    ]
    by_payment_method_and_category = [
        {"payment_method": m, "category": c, "amount_cents": amt}
        for (m, c), amt in sorted(by_method_category.items(), key=lambda x: (x[0][0], -x[1]))
    ]
    by_payment_method_and_table = [
        {"payment_method": m, "table_name": t, "amount_cents": amt}
        for (m, t), amt in sorted(by_method_table.items(), key=lambda x: (x[0][0], -x[1]))
    ]
    return {
        "by_payment_method": by_payment_method,
        "by_payment_method_daily": by_payment_method_daily,
        "by_payment_method_and_category": by_payment_method_and_category,
        "by_payment_method_and_table": by_payment_method_and_table,
    }


def _inventory_report_sections(
    session: Session,
    tenant_id: int,
    from_date: date,
    to_date: date,
    tz: timezone | ZoneInfo,
) -> dict[str, Any]:
    """Inventory consumption (sales) and recorded waste within business-timezone range."""
    txns = list(
        session.exec(
            select(InventoryTransaction)
            .where(InventoryTransaction.tenant_id == tenant_id)
            .where(
                InventoryTransaction.transaction_type.in_(
                    [TransactionType.sale, TransactionType.waste]
                )
            )
            .order_by(InventoryTransaction.created_at.desc())
        ).all()
    )
    items_by_id = {
        it.id: it
        for it in session.exec(
            select(InventoryItem).where(InventoryItem.tenant_id == tenant_id)
        ).all()
        if it.id is not None
    }

    cons_agg: dict[int, dict[str, Any]] = {}
    waste_agg: dict[int, dict[str, Any]] = {}
    for txn in txns:
        local_dt = _to_local_dt(txn.created_at, tz)
        if not local_dt or not (from_date <= local_dt.date() <= to_date):
            continue
        inv_item = items_by_id.get(txn.inventory_item_id)
        name = inv_item.name if inv_item else f"Item #{txn.inventory_item_id}"
        unit = inv_item.unit.value if inv_item else (txn.unit.value if txn.unit else "piece")
        abs_qty = abs(float(txn.quantity or 0))
        cost_c = abs(int(txn.total_cost_cents or 0))

        target = cons_agg if txn.transaction_type == TransactionType.sale else waste_agg
        entry = target.setdefault(
            txn.inventory_item_id,
            {
                "inventory_item_id": txn.inventory_item_id,
                "name": name,
                "unit": unit,
                "quantity": 0.0,
                "cost_cents": 0,
            },
        )
        entry["quantity"] = round(entry["quantity"] + abs_qty, 4)
        entry["cost_cents"] += cost_c

    consumption = sorted(cons_agg.values(), key=lambda x: -x["cost_cents"])
    waste = sorted(waste_agg.values(), key=lambda x: -x["cost_cents"])
    return {
        "consumption": consumption,
        "waste": waste,
        "total_consumption_cost_cents": sum(x["cost_cents"] for x in consumption),
        "total_waste_cost_cents": sum(x["cost_cents"] for x in waste),
    }


def _build_report_payload(tenant_id: int, session: Session, from_date: date, to_date: date) -> dict:
    """Build complete timezone-aware analytics & financial report dict (zero N+1)."""
    if from_date > to_date:
        from_date, to_date = to_date, from_date

    ctx = _load_report_context(session, tenant_id, from_date, to_date)
    tz = ctx["tz"]
    tables_by_id = ctx["tables_by_id"]
    floors_by_id = ctx["floors_by_id"]
    users_by_id = ctx["users_by_id"]
    products_by_id = ctx["products_by_id"]
    items_by_order = ctx["items_by_order"]

    rows: list[dict] = []
    tips_by_day: dict[str, int] = defaultdict(int)
    tips_by_waiter: dict[str, int] = defaultdict(int)
    total_tips_cents = 0
    total_order_discounts_cents = 0
    total_item_discounts_cents = 0
    total_tax_cents = 0
    hourly_agg: dict[int, dict[str, int]] = {
        h: {"hour": h, "order_count": 0, "revenue_cents": 0} for h in range(24)
    }

    for order, local_dt in ctx["revenue_orders"]:
        tip = int(order.tip_amount_cents or 0)
        day_str = local_dt.strftime("%Y-%m-%d")
        week_str = local_dt.strftime("%G-W%V")
        month_str = local_dt.strftime("%Y-%m")
        hour_bucket = local_dt.hour
        _, tip_waiter_name = _waiter_name_from_ctx(order, ctx)

        if tip > 0:
            total_tips_cents += tip
            tips_by_day[day_str] += tip
            tips_by_waiter[tip_waiter_name] += tip

        order_disc = int(getattr(order, "loyalty_discount_cents", 0) or 0)
        total_order_discounts_cents += order_disc

        table = tables_by_id.get(order.table_id) if order.table_id is not None else None
        table_name = table.name if table else "Unknown"
        waiter_id = None
        waiter_name = None
        if table:
            waiter_id = table.assigned_waiter_id
            if waiter_id is None and table.floor_id:
                fl = floors_by_id.get(table.floor_id)
                if fl:
                    waiter_id = fl.default_waiter_id
            if waiter_id:
                wu = users_by_id.get(waiter_id)
                waiter_name = (wu.full_name or wu.email) if wu else str(waiter_id)

        order_items = [
            it
            for it in items_by_order.get(order.id or 0, [])
            if not it.removed_by_customer
            and it.removed_by_user_id is None
            and it.status not in EXCLUDED_ITEM_STATUSES
        ]
        order_rev = 0
        for item in order_items:
            product = products_by_id.get(item.product_id)
            category = (product.category or "Uncategorized") if product else "Uncategorized"
            subcategory = (product.subcategory or "") if product else ""
            qty = int(item.quantity or 0)
            unit_cost = getattr(item, "cost_cents", None) or 0
            revenue_cents = qty * int(item.price_cents or 0)
            cost_cents = qty * int(unit_cost)
            item_disc = int(getattr(item, "discount_cents", 0) or 0) * qty
            item_tax = int(getattr(item, "tax_amount_cents", 0) or 0)
            total_item_discounts_cents += item_disc
            total_tax_cents += item_tax
            order_rev += revenue_cents

            rows.append({
                "order_id": order.id,
                "local_dt": local_dt,
                "date_str": day_str,
                "week_str": week_str,
                "month_str": month_str,
                "table_id": order.table_id,
                "table_name": table_name,
                "waiter_id": waiter_id,
                "waiter_name": waiter_name or "Unassigned",
                "product_id": item.product_id,
                "product_name": item.product_name,
                "category": category,
                "subcategory": subcategory,
                "quantity": qty,
                "price_cents": item.price_cents,
                "cost_cents": cost_cents,
                "revenue_cents": revenue_cents,
                "profit_cents": revenue_cents - cost_cents,
            })

        if order_items:
            hourly_agg[hour_bucket]["order_count"] += 1
            hourly_agg[hour_bucket]["revenue_cents"] += order_rev

    # Refunds / voided payment legs & cancelled orders summary (excluded from paid revenue)
    voided_payments_cents = sum(int(vp.amount_cents or 0) for vp in ctx["voided_payments_in_range"])
    cancelled_orders_cents = 0
    for c_order, _ in ctx["cancelled_orders"]:
        c_items = [
            it for it in items_by_order.get(c_order.id or 0, [])
            if not it.removed_by_customer and it.removed_by_user_id is None
        ]
        cancelled_orders_cents += (
            sum(int(it.price_cents or 0) * int(it.quantity or 0) for it in c_items)
            or int(getattr(c_order, "total_cents", 0) or 0)
        )

    # Daily, Weekly, and Monthly summaries
    by_day_agg: dict[str, dict] = defaultdict(
        lambda: {"revenue_cents": 0, "cost_cents": 0, "profit_cents": 0, "order_count": set()}
    )
    by_week_agg: dict[str, dict] = defaultdict(
        lambda: {"revenue_cents": 0, "cost_cents": 0, "profit_cents": 0, "order_count": set()}
    )
    by_month_agg: dict[str, dict] = defaultdict(
        lambda: {"revenue_cents": 0, "cost_cents": 0, "profit_cents": 0, "order_count": set()}
    )
    for r in rows:
        for bucket_map, key_str in (
            (by_day_agg, r["date_str"]),
            (by_week_agg, r["week_str"]),
            (by_month_agg, r["month_str"]),
        ):
            bucket_map[key_str]["revenue_cents"] += r["revenue_cents"]
            bucket_map[key_str]["cost_cents"] += r["cost_cents"]
            bucket_map[key_str]["profit_cents"] += r["profit_cents"]
            bucket_map[key_str]["order_count"].add(r["order_id"])

    summary_daily = [
        {
            "date": d,
            "revenue_cents": data["revenue_cents"],
            "cost_cents": data["cost_cents"],
            "profit_cents": data["profit_cents"],
            "order_count": len(data["order_count"]),
            "tips_cents": tips_by_day.get(d, 0),
        }
        for d, data in sorted(by_day_agg.items())
    ]
    summary_weekly = [
        {
            "week": w,
            "revenue_cents": data["revenue_cents"],
            "cost_cents": data["cost_cents"],
            "profit_cents": data["profit_cents"],
            "order_count": len(data["order_count"]),
        }
        for w, data in sorted(by_week_agg.items())
    ]
    summary_monthly = [
        {
            "month": m,
            "revenue_cents": data["revenue_cents"],
            "cost_cents": data["cost_cents"],
            "profit_cents": data["profit_cents"],
            "order_count": len(data["order_count"]),
        }
        for m, data in sorted(by_month_agg.items())
    ]

    total_revenue_cents = sum(r["revenue_cents"] for r in rows)
    total_cost_cents = sum(r["cost_cents"] for r in rows)
    total_profit_cents = total_revenue_cents - total_cost_cents
    total_orders = len(set(r["order_id"] for r in rows))
    total_discounts_cents = total_order_discounts_cents + total_item_discounts_cents

    # By product (best selling descending & least selling ascending)
    by_product: dict[tuple[int, str], dict] = defaultdict(
        lambda: {"quantity": 0, "revenue_cents": 0, "cost_cents": 0, "profit_cents": 0, "category": ""}
    )
    for r in rows:
        key = (r["product_id"], r["product_name"])
        by_product[key]["quantity"] += r["quantity"]
        by_product[key]["revenue_cents"] += r["revenue_cents"]
        by_product[key]["cost_cents"] += r["cost_cents"]
        by_product[key]["profit_cents"] += r["profit_cents"]
        if not by_product[key]["category"]:
            by_product[key]["category"] = r.get("category") or "Uncategorized"
    by_product_list = [
        {
            "product_id": k[0],
            "product_name": k[1],
            "category": v["category"],
            "quantity": v["quantity"],
            "revenue_cents": v["revenue_cents"],
            "cost_cents": v["cost_cents"],
            "profit_cents": v["profit_cents"],
        }
        for k, v in sorted(by_product.items(), key=lambda x: -x[1]["revenue_cents"])
    ]
    least_selling_list = sorted(
        by_product_list,
        key=lambda x: (x["quantity"], x["revenue_cents"], x["product_name"]),
    )[:10]

    # By category
    by_category: dict[str, dict] = defaultdict(
        lambda: {"quantity": 0, "revenue_cents": 0, "cost_cents": 0, "profit_cents": 0}
    )
    for r in rows:
        c = r["category"] or "Uncategorized"
        by_category[c]["quantity"] += r["quantity"]
        by_category[c]["revenue_cents"] += r["revenue_cents"]
        by_category[c]["cost_cents"] += r["cost_cents"]
        by_category[c]["profit_cents"] += r["profit_cents"]
    by_category_list = [
        {
            "category": k,
            "quantity": v["quantity"],
            "revenue_cents": v["revenue_cents"],
            "cost_cents": v["cost_cents"],
            "profit_cents": v["profit_cents"],
        }
        for k, v in sorted(by_category.items(), key=lambda x: -x[1]["revenue_cents"])
    ]

    # By table
    by_table: dict[str, dict] = defaultdict(
        lambda: {"revenue_cents": 0, "cost_cents": 0, "profit_cents": 0, "order_count": set()}
    )
    for r in rows:
        t = r["table_name"]
        by_table[t]["revenue_cents"] += r["revenue_cents"]
        by_table[t]["cost_cents"] += r["cost_cents"]
        by_table[t]["profit_cents"] += r["profit_cents"]
        by_table[t]["order_count"].add(r["order_id"])
    by_table_list = [
        {
            "table_name": k,
            "revenue_cents": v["revenue_cents"],
            "cost_cents": v["cost_cents"],
            "profit_cents": v["profit_cents"],
            "order_count": len(v["order_count"]),
        }
        for k, v in sorted(by_table.items(), key=lambda x: -x[1]["revenue_cents"])
    ]

    # By waiter
    by_waiter: dict[str, dict] = defaultdict(
        lambda: {"revenue_cents": 0, "cost_cents": 0, "profit_cents": 0, "order_count": set()}
    )
    for r in rows:
        w = r["waiter_name"]
        by_waiter[w]["revenue_cents"] += r["revenue_cents"]
        by_waiter[w]["cost_cents"] += r["cost_cents"]
        by_waiter[w]["profit_cents"] += r["profit_cents"]
        by_waiter[w]["order_count"].add(r["order_id"])
    by_waiter_list = [
        {
            "waiter_name": k,
            "revenue_cents": v["revenue_cents"],
            "cost_cents": v["cost_cents"],
            "profit_cents": v["profit_cents"],
            "order_count": len(v["order_count"]),
            "tips_cents": tips_by_waiter.get(k, 0),
        }
        for k, v in sorted(by_waiter.items(), key=lambda x: -x[1]["revenue_cents"])
    ]

    # Peak business hours (business local time)
    peak_hours = [
        {
            "hour": h,
            "hour_label": f"{h:02d}:00",
            "order_count": hourly_agg[h]["order_count"],
            "revenue_cents": hourly_agg[h]["revenue_cents"],
        }
        for h in range(24)
        if hourly_agg[h]["order_count"] > 0
    ]
    peak_hours.sort(key=lambda x: (-x["order_count"], -x["revenue_cents"], x["hour"]))

    # Reservations in date range
    reservations = session.exec(
        select(models.Reservation)
        .where(models.Reservation.tenant_id == tenant_id)
        .where(models.Reservation.reservation_date >= from_date)
        .where(models.Reservation.reservation_date <= to_date)
    ).all()
    total_reservations = len(reservations)
    by_source: dict[str, int] = defaultdict(int)
    by_status: dict[str, int] = defaultdict(int)
    for r in reservations:
        source = "public" if r.token else "staff"
        by_source[source] += 1
        by_status[r.status.value] += 1

    tables = ctx["tables"]
    total_seats = sum(t.seat_count for t in tables)
    total_tables = len(tables)
    active_reservations = [
        r for r in reservations
        if r.status in (models.ReservationStatus.booked, models.ReservationStatus.seated)
    ]
    slot_aggregates: dict[tuple[date, time], tuple[int, int]] = defaultdict(lambda: (0, 0))
    for r in active_reservations:
        key = (r.reservation_date, r.reservation_time)
        g, p = slot_aggregates[key]
        slot_aggregates[key] = (g + r.party_size, p + 1)
    overbooking_slots_count = sum(
        1 for (g, p) in slot_aggregates.values() if g > total_seats or p > total_tables
    )

    reservations_summary = {
        "total": total_reservations,
        "by_source": [
            {"source": k, "count": v} for k, v in sorted(by_source.items(), key=lambda x: -x[1])
        ],
        "by_status": [
            {"status": k, "count": v} for k, v in sorted(by_status.items(), key=lambda x: -x[1])
        ],
        "overbooking_slots_count": overbooking_slots_count,
    }

    average_revenue_per_order_cents = total_revenue_cents // total_orders if total_orders else 0
    payment_sections = _build_payment_method_sections(ctx, rows)
    inventory_sections = _inventory_report_sections(session, tenant_id, from_date, to_date, tz)
    tz_name = getattr(ctx["tenant"], "timezone", None) or "UTC"

    return {
        "from_date": from_date.isoformat(),
        "to_date": to_date.isoformat(),
        "timezone": tz_name,
        "summary": {
            "total_revenue_cents": total_revenue_cents,
            "total_cost_cents": total_cost_cents,
            "total_profit_cents": total_profit_cents,
            "total_tips_cents": total_tips_cents,
            "total_tax_cents": total_tax_cents,
            "total_discounts_cents": total_discounts_cents,
            "total_refunded_or_voided_cents": voided_payments_cents + cancelled_orders_cents,
            "voided_payments_cents": voided_payments_cents,
            "cancelled_orders_cents": cancelled_orders_cents,
            "cancelled_orders_count": len(ctx["cancelled_orders"]),
            "total_orders": total_orders,
            "average_revenue_per_order_cents": average_revenue_per_order_cents,
            "daily": summary_daily,
            "weekly": summary_weekly,
            "monthly": summary_monthly,
        },
        "reservations": reservations_summary,
        "by_product": by_product_list,
        "least_selling": least_selling_list,
        "by_category": by_category_list,
        "by_table": by_table_list,
        "by_waiter": by_waiter_list,
        "peak_hours": peak_hours,
        "inventory": inventory_sections,
        **payment_sections,
    }


@router.get("/sales")
@admin_user_limit()
def get_sales_reports(
    request: Request,
    response: Response,
    current_user: Annotated[models.User, Depends(require_permission(Permission.REPORT_READ))],
    session: Session = Depends(get_session),
    from_date: date = Query(..., description="Start date (YYYY-MM-DD)"),
    to_date: date = Query(..., description="End date (YYYY-MM-DD)"),
) -> dict:
    """Combined sales, tax, discount, void/refund, peak hour, and inventory report."""
    return _build_report_payload(current_user.tenant_id, session, from_date, to_date)


def _csv_stream(rows: list[dict], keys: list[str], header_row: list[str]) -> bytes:
    import csv

    buf = StringIO()
    writer = csv.writer(buf)
    writer.writerow(header_row)
    for r in rows:
        writer.writerow([r.get(k, "") for k in keys])
    return buf.getvalue().encode("utf-8-sig")


@router.get("/export")
@admin_user_limit()
def export_report(
    request: Request,
    response: Response,
    current_user: Annotated[models.User, Depends(require_permission(Permission.REPORT_READ))],
    session: Session = Depends(get_session),
    from_date: date = Query(..., description="Start date (YYYY-MM-DD)"),
    to_date: date = Query(..., description="End date (YYYY-MM-DD)"),
    format: str = Query("csv", description="csv or xlsx"),
    report: str = Query(
        "summary",
        description="summary, weekly, monthly, products, least_selling, category, table, waiter, peak_hours, inventory_consumption, inventory_waste, payment_method, payment_method_daily, payment_method_category, payment_method_table",
    ),
    lang: str | None = Query(None, description="UI language for headers (e.g. en, es, de)"),
) -> StreamingResponse:
    """Export report as CSV or Excel. Same business-timezone range as reports."""
    if from_date > to_date:
        from_date, to_date = to_date, from_date
    data = _build_report_payload(current_user.tenant_id, session, from_date, to_date)
    L = report_export_labels(lang)

    if format.lower() == "xlsx":
        try:
            from openpyxl import Workbook
        except ImportError:
            raise HTTPException(500, "Excel export requires openpyxl")
        wb = Workbook()
        ws = wb.active
        ws.title = L["sheet_summary"][:31]
        ws.append([
            L["date"],
            L["revenue_cents"],
            L["cost_cents"],
            L["profit_cents"],
            L["tips_cents"],
            L["orders"],
        ])
        for row in data["summary"]["daily"]:
            ws.append([
                row["date"],
                row["revenue_cents"],
                row.get("cost_cents", 0),
                row.get("profit_cents", 0),
                row.get("tips_cents", 0),
                row["order_count"],
            ])
        ws.append([])
        s = data["summary"]
        ws.append([
            L["total"],
            s["total_revenue_cents"],
            s.get("total_cost_cents", 0),
            s.get("total_profit_cents", 0),
            s.get("total_tips_cents", 0),
            s["total_orders"],
        ])

        res = data.get("reservations", {})
        ws_res = wb.create_sheet(L["sheet_reservations"][:31])
        ws_res.append([L["source"], L["count"]])
        for row in res.get("by_source", []):
            sk = row["source"]
            ws_res.append([L.get(f"source_{sk}", sk), row["count"]])
        ws_res.append([])
        ws_res.append([L["status"], L["count"]])
        for row in res.get("by_status", []):
            st = row["status"]
            ws_res.append([L.get(f"res_status_{st}", st), row["count"]])
        ws_res.append([])
        ws_res.append([L["total"], res.get("total", 0)])

        ws2 = wb.create_sheet(L["sheet_by_product"][:31])
        ws2.append([L["product"], L["category"], L["quantity"], L["revenue_cents"], L["cost_cents"], L["profit_cents"]])
        for p in data["by_product"]:
            ws2.append([p["product_name"], p.get("category", ""), p["quantity"], p["revenue_cents"], p.get("cost_cents", 0), p.get("profit_cents", 0)])

        ws3 = wb.create_sheet(L["sheet_by_category"][:31])
        ws3.append([L["category"], L["quantity"], L["revenue_cents"], L["cost_cents"], L["profit_cents"]])
        for c in data["by_category"]:
            ws3.append([c["category"], c["quantity"], c["revenue_cents"], c.get("cost_cents", 0), c.get("profit_cents", 0)])

        ws4 = wb.create_sheet(L["sheet_by_table"][:31])
        ws4.append([L["table"], L["revenue_cents"], L["cost_cents"], L["profit_cents"], L["orders"]])
        for t in data["by_table"]:
            ws4.append([t["table_name"], t["revenue_cents"], t.get("cost_cents", 0), t.get("profit_cents", 0), t["order_count"]])

        ws5 = wb.create_sheet(L["sheet_by_waiter"][:31])
        ws5.append([L["waiter"], L["revenue_cents"], L["cost_cents"], L["profit_cents"], L["tips_cents"], L["orders"]])
        for w in data["by_waiter"]:
            ws5.append([w["waiter_name"], w["revenue_cents"], w.get("cost_cents", 0), w.get("profit_cents", 0), w.get("tips_cents", 0), w["order_count"]])

        ws6 = wb.create_sheet(L["sheet_by_payment_method"][:31])
        ws6.append([L["payment_method"], L["amount_cents"], L["tips_cents"], L["orders"]])
        for row in data.get("by_payment_method", []):
            ws6.append([row["payment_method"], row["amount_cents"], row.get("tips_cents", 0), row["order_count"]])

        ws7 = wb.create_sheet(L["sheet_payment_method_daily"][:31])
        ws7.append([L["date"], L["payment_method"], L["amount_cents"]])
        for row in data.get("by_payment_method_daily", []):
            ws7.append([row["date"], row["payment_method"], row["amount_cents"]])

        ws8 = wb.create_sheet(L["sheet_payment_method_category"][:31])
        ws8.append([L["payment_method"], L["category"], L["amount_cents"]])
        for row in data.get("by_payment_method_and_category", []):
            ws8.append([row["payment_method"], row["category"], row["amount_cents"]])

        ws9 = wb.create_sheet(L["sheet_payment_method_table"][:31])
        ws9.append([L["payment_method"], L["table"], L["amount_cents"]])
        for row in data.get("by_payment_method_and_table", []):
            ws9.append([row["payment_method"], row["table_name"], row["amount_cents"]])

        buf = BytesIO()
        wb.save(buf)
        buf.seek(0)
        return StreamingResponse(
            buf,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f"attachment; filename=pos2-sales-{from_date}-{to_date}.xlsx"},
        )

    if report == "summary":
        rows = [
            {
                "date": r["date"],
                "revenue_cents": r["revenue_cents"],
                "cost_cents": r.get("cost_cents", 0),
                "profit_cents": r.get("profit_cents", 0),
                "tips_cents": r.get("tips_cents", 0),
                "order_count": r["order_count"],
            }
            for r in data["summary"]["daily"]
        ]
        keys = ["date", "revenue_cents", "cost_cents", "profit_cents", "tips_cents", "order_count"]
        header_row = [L["date"], L["revenue_cents"], L["cost_cents"], L["profit_cents"], L["tips_cents"], L["orders"]]
    elif report == "weekly":
        rows = data["summary"].get("weekly", [])
        keys = ["week", "revenue_cents", "cost_cents", "profit_cents", "order_count"]
        header_row = ["Week", L["revenue_cents"], L["cost_cents"], L["profit_cents"], L["orders"]]
    elif report == "monthly":
        rows = data["summary"].get("monthly", [])
        keys = ["month", "revenue_cents", "cost_cents", "profit_cents", "order_count"]
        header_row = ["Month", L["revenue_cents"], L["cost_cents"], L["profit_cents"], L["orders"]]
    elif report == "products":
        rows = data["by_product"]
        keys = ["product_name", "category", "quantity", "revenue_cents", "cost_cents", "profit_cents"]
        header_row = [L["product"], L["category"], L["quantity"], L["revenue_cents"], L["cost_cents"], L["profit_cents"]]
    elif report == "least_selling":
        rows = data.get("least_selling", [])
        keys = ["product_name", "category", "quantity", "revenue_cents", "cost_cents", "profit_cents"]
        header_row = [L["product"], L["category"], L["quantity"], L["revenue_cents"], L["cost_cents"], L["profit_cents"]]
    elif report == "category":
        rows = data["by_category"]
        keys = ["category", "quantity", "revenue_cents", "cost_cents", "profit_cents"]
        header_row = [L["category"], L["quantity"], L["revenue_cents"], L["cost_cents"], L["profit_cents"]]
    elif report == "table":
        rows = data["by_table"]
        keys = ["table_name", "revenue_cents", "cost_cents", "profit_cents", "order_count"]
        header_row = [L["table"], L["revenue_cents"], L["cost_cents"], L["profit_cents"], L["orders"]]
    elif report == "waiter":
        rows = data["by_waiter"]
        keys = ["waiter_name", "revenue_cents", "cost_cents", "profit_cents", "tips_cents", "order_count"]
        header_row = [L["waiter"], L["revenue_cents"], L["cost_cents"], L["profit_cents"], L["tips_cents"], L["orders"]]
    elif report == "peak_hours":
        rows = data.get("peak_hours", [])
        keys = ["hour_label", "order_count", "revenue_cents"]
        header_row = ["Hour", L["orders"], L["revenue_cents"]]
    elif report == "inventory_consumption":
        rows = data.get("inventory", {}).get("consumption", [])
        keys = ["name", "unit", "quantity", "cost_cents"]
        header_row = ["Ingredient", "Unit", L["quantity"], L["cost_cents"]]
    elif report == "inventory_waste":
        rows = data.get("inventory", {}).get("waste", [])
        keys = ["name", "unit", "quantity", "cost_cents"]
        header_row = ["Ingredient", "Unit", L["quantity"], L["cost_cents"]]
    elif report == "payment_method":
        rows = data.get("by_payment_method", [])
        keys = ["payment_method", "amount_cents", "tips_cents", "order_count"]
        header_row = [L["payment_method"], L["amount_cents"], L["tips_cents"], L["orders"]]
    elif report == "payment_method_daily":
        rows = data.get("by_payment_method_daily", [])
        keys = ["date", "payment_method", "amount_cents"]
        header_row = [L["date"], L["payment_method"], L["amount_cents"]]
    elif report == "payment_method_category":
        rows = data.get("by_payment_method_and_category", [])
        keys = ["payment_method", "category", "amount_cents"]
        header_row = [L["payment_method"], L["category"], L["amount_cents"]]
    elif report == "payment_method_table":
        rows = data.get("by_payment_method_and_table", [])
        keys = ["payment_method", "table_name", "amount_cents"]
        header_row = [L["payment_method"], L["table"], L["amount_cents"]]
    else:
        rows = data["summary"]["daily"]
        keys = ["date", "revenue_cents", "order_count"]
        header_row = [L["date"], L["revenue_cents"], L["orders"]]
    content = _csv_stream(rows, keys, header_row)
    return StreamingResponse(
        iter([content]),
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename=pos2-sales-{report}-{from_date}-{to_date}.csv"},
    )


@router.get("/work-sessions")
@admin_user_limit()
def report_work_sessions(
    request: Request,
    response: Response,
    current_user: Annotated[models.User, Depends(require_permission(Permission.REPORT_READ))],
    session: Session = Depends(get_session),
    from_date: str = Query(..., description="Start date YYYY-MM-DD (UTC day)"),
    to_date: str = Query(..., description="End date YYYY-MM-DD (UTC day, inclusive)"),
    user_id: int | None = Query(None, description="Filter by staff user id (optional)"),
) -> list[dict]:
    """All tenant staff clock-in/out rows in range (by started_at, UTC). Owner and admin only."""
    if current_user.tenant_id is None:
        raise HTTPException(status_code=403, detail="Tenant required")
    try:
        fd = datetime.strptime(from_date, "%Y-%m-%d").date()
        td = datetime.strptime(to_date, "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date format; use YYYY-MM-DD")
    if fd > td:
        raise HTTPException(status_code=400, detail="from_date must be <= to_date")
    start_utc = datetime.combine(fd, time.min, tzinfo=timezone.utc)
    end_exclusive = datetime.combine(td + timedelta(days=1), time.min, tzinfo=timezone.utc)
    q = (
        select(models.WorkSession)
        .where(models.WorkSession.tenant_id == current_user.tenant_id)
        .where(models.WorkSession.started_at >= start_utc)
        .where(models.WorkSession.started_at < end_exclusive)
    )
    if user_id is not None:
        q = q.where(models.WorkSession.user_id == user_id)
    rows = session.exec(q.order_by(models.WorkSession.started_at.desc())).all()
    user_ids = {ws.user_id for ws in rows if ws.user_id is not None}
    users_map = {
        u.id: u
        for u in session.exec(select(models.User).where(models.User.id.in_(list(user_ids)))).all()
        if u.id is not None
    } if user_ids else {}
    out: list[dict] = []
    for ws in rows:
        u = users_map.get(ws.user_id)
        name = (u.full_name or u.email or "") if u else ""
        out.append(serialize_work_session(ws, name, session=session))
    return out


class WorkSessionAdjustBody(BaseModel):
    """Owner/admin manual correction of recorded times."""

    note: str = ""
    started_at: datetime | None = None
    ended_at: datetime | None = None


@router.get("/work-sessions/live")
@admin_user_limit()
def report_work_sessions_live(
    request: Request,
    response: Response,
    current_user: Annotated[models.User, Depends(require_permission(Permission.REPORT_READ))],
    session: Session = Depends(get_session),
) -> list[dict]:
    """Open clock sessions for the tenant (who is on-site / on break)."""
    if current_user.tenant_id is None:
        raise HTTPException(status_code=403, detail="Tenant required")
    rows = session.exec(
        select(models.WorkSession)
        .where(models.WorkSession.tenant_id == current_user.tenant_id)
        .where(models.WorkSession.ended_at.is_(None))
        .order_by(models.WorkSession.started_at.asc())
    ).all()
    user_ids = {ws.user_id for ws in rows if ws.user_id is not None}
    users_map = {
        u.id: u
        for u in session.exec(select(models.User).where(models.User.id.in_(list(user_ids)))).all()
        if u.id is not None
    } if user_ids else {}
    out: list[dict] = []
    for ws in rows:
        u = users_map.get(ws.user_id)
        name = (u.full_name or u.email or "") if u else ""
        d = serialize_work_session(ws, name, session=session)
        d["user_role"] = u.role.value if u else None
        out.append(d)
    return out


@router.post("/work-sessions/{work_session_id}/adjust")
@admin_user_limit()
def adjust_work_session_times(
    request: Request,
    response: Response,
    work_session_id: int,
    body: WorkSessionAdjustBody,
    current_user: Annotated[models.User, Depends(require_permission(Permission.REPORT_READ))],
    session: Session = Depends(get_session),
) -> dict:
    """Manual override of clock-in/out times (audit trail). Owner/admin via report permission."""
    if current_user.tenant_id is None:
        raise HTTPException(status_code=403, detail="Tenant required")
    ws = session.exec(
        select(models.WorkSession).where(
            models.WorkSession.id == work_session_id,
            models.WorkSession.tenant_id == current_user.tenant_id,
        )
    ).first()
    if not ws:
        raise HTTPException(status_code=404, detail="Work session not found")
    if body.started_at is None and body.ended_at is None:
        raise HTTPException(status_code=400, detail="Provide started_at and/or ended_at")

    prev_s, prev_e = ws.started_at, ws.ended_at
    new_s = body.started_at if body.started_at is not None else ws.started_at
    new_e = body.ended_at if body.ended_at is not None else ws.ended_at
    if new_s is None:
        raise HTTPException(status_code=400, detail="started_at cannot be cleared")
    if new_e is not None and new_e < new_s:
        raise HTTPException(status_code=400, detail="ended_at must be on or after started_at")

    adj = models.WorkSessionAdjustment(
        tenant_id=ws.tenant_id,
        work_session_id=ws.id,
        actor_user_id=current_user.id,
        note=(body.note or "").strip(),
        previous_started_at=prev_s,
        previous_ended_at=prev_e,
        new_started_at=new_s,
        new_ended_at=new_e,
    )
    session.add(adj)
    ws.started_at = new_s
    ws.ended_at = new_e
    session.add(ws)
    session.commit()
    session.refresh(ws)
    u = session.get(models.User, ws.user_id)
    name = (u.full_name or u.email or "") if u else ""
    return serialize_work_session(ws, name, session=session)
