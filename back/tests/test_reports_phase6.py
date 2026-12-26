"""Phase 6 backend tests: timezone-aware analytics, tax/discount/void separation, peak hours, least-selling & inventory reports."""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, delete, select

from app import models, security
from app.db import engine
from app.inventory_models import (
    InventoryCategory,
    InventoryItem,
    InventoryTransaction,
    TransactionType,
    UnitOfMeasure,
)
from app.main import app


def _auth(user: models.User) -> dict[str, str]:
    token = security.create_access_token(
        {
            "sub": user.email,
            "tenant_id": user.tenant_id,
            "role": user.role.value,
            "token_version": user.token_version,
        }
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def reports_phase6_env():
    sfx = uuid.uuid4().hex[:8]
    ta_id = None
    tb_id = None
    try:
        with Session(engine) as s:
            # Asia/Kolkata = UTC+05:30
            t_a = models.Tenant(
                name=f"ReportsA {sfx}",
                slug=f"repa-{sfx}",
                timezone="Asia/Kolkata",
                currency_code="INR",
            )
            t_b = models.Tenant(name=f"ReportsB {sfx}", slug=f"repb-{sfx}", timezone="UTC")
            s.add_all([t_a, t_b])
            s.commit()
            s.refresh(t_a)
            s.refresh(t_b)
            ta_id = t_a.id
            tb_id = t_b.id

            owner_a = models.User(
                email=f"rep-owner-a-{sfx}@test.local",
                hashed_password=security.get_password_hash("Pass123!"),
                full_name="Rep Owner A",
                role=models.UserRole.owner,
                tenant_id=t_a.id,
            )
            owner_b = models.User(
                email=f"rep-owner-b-{sfx}@test.local",
                hashed_password=security.get_password_hash("Pass123!"),
                full_name="Rep Owner B",
                role=models.UserRole.owner,
                tenant_id=t_b.id,
            )
            s.add_all([owner_a, owner_b])
            s.commit()
            s.refresh(owner_a)
            s.refresh(owner_b)

            tbl = models.Table(tenant_id=t_a.id, name="T-IST", token=f"tist-{sfx}", seat_count=4)
            p_biryani = models.Product(tenant_id=t_a.id, name="Veg Biryani", price_cents=2000, category="Mains")
            p_chai = models.Product(tenant_id=t_a.id, name="Masala Chai", price_cents=500, category="Beverages")
            inv = InventoryItem(
                tenant_id=t_a.id,
                sku=f"RICE-{sfx}",
                name="Basmati Rice",
                unit=UnitOfMeasure.kilogram,
                current_quantity=Decimal("10.0000"),
                average_cost_cents=200,
                category=InventoryCategory.ingredients,
            )
            s.add_all([tbl, p_biryani, p_chai, inv])
            s.commit()
            for obj in (tbl, p_biryani, p_chai, inv):
                s.refresh(obj)

            # Order 1: 2026-12-25 19:30 UTC -> 2026-12-26 01:00 IST (Dec 26 local business day!)
            dt_dec26_ist = datetime(2026, 12, 25, 19, 30, tzinfo=timezone.utc)
            o1 = models.Order(
                tenant_id=t_a.id,
                table_id=tbl.id,
                status=models.OrderStatus.paid,
                paid_at=dt_dec26_ist,
                created_at=dt_dec26_ist,
                payment_method="cash",
                loyalty_discount_cents=100,
            )
            # Order 2: 2026-12-25 14:00 UTC -> 2026-12-25 19:30 IST (Dec 25 local business day!)
            dt_dec25_ist = datetime(2026, 12, 25, 14, 0, tzinfo=timezone.utc)
            o2 = models.Order(
                tenant_id=t_a.id,
                table_id=tbl.id,
                status=models.OrderStatus.completed,
                paid_at=dt_dec25_ist,
                created_at=dt_dec25_ist,
                payment_method="upi",
            )
            # Unpaid open check -> MUST NEVER appear in revenue
            o_unpaid = models.Order(
                tenant_id=t_a.id,
                table_id=tbl.id,
                status=models.OrderStatus.preparing,
                created_at=dt_dec26_ist,
            )
            # Cancelled order -> tracked in cancelled_orders_cents, excluded from revenue
            o_canc = models.Order(
                tenant_id=t_a.id,
                table_id=tbl.id,
                status=models.OrderStatus.cancelled,
                cancelled_at=dt_dec26_ist,
                created_at=dt_dec26_ist,
                total_cents=5000,
            )
            s.add_all([o1, o2, o_unpaid, o_canc])
            s.commit()
            for o in (o1, o2, o_unpaid, o_canc):
                s.refresh(o)

            s.add_all([
                models.OrderItem(
                    order_id=o1.id,
                    product_id=p_biryani.id,
                    product_name="Veg Biryani",
                    quantity=2,
                    price_cents=2000,
                    cost_cents=600,
                    discount_cents=200,
                    tax_amount_cents=360,
                    status=models.OrderItemStatus.delivered,
                ),
                models.OrderItem(
                    order_id=o1.id,
                    product_id=p_chai.id,
                    product_name="Masala Chai",
                    quantity=1,
                    price_cents=500,
                    cost_cents=100,
                    tax_amount_cents=45,
                    status=models.OrderItemStatus.delivered,
                ),
                models.OrderItem(
                    order_id=o2.id,
                    product_id=p_biryani.id,
                    product_name="Veg Biryani",
                    quantity=1,
                    price_cents=2000,
                    cost_cents=600,
                    tax_amount_cents=180,
                    status=models.OrderItemStatus.delivered,
                ),
                models.OrderItem(
                    order_id=o_unpaid.id,
                    product_id=p_biryani.id,
                    product_name="Veg Biryani",
                    quantity=10,
                    price_cents=2000,
                    status=models.OrderItemStatus.preparing,
                ),
                models.OrderItem(
                    order_id=o_canc.id,
                    product_id=p_biryani.id,
                    product_name="Veg Biryani",
                    quantity=2,
                    price_cents=2000,
                    status=models.OrderItemStatus.cancelled,
                ),
                models.OrderPayment(
                    tenant_id=t_a.id,
                    order_id=o1.id,
                    amount_cents=4500,
                    payment_method="cash",
                    paid_at=dt_dec26_ist,
                ),
                models.OrderPayment(
                    tenant_id=t_a.id,
                    order_id=o1.id,
                    amount_cents=700,
                    payment_method="card",
                    paid_at=dt_dec26_ist,
                    voided_at=dt_dec26_ist,
                ),
                InventoryTransaction(
                    tenant_id=t_a.id,
                    inventory_item_id=inv.id,
                    transaction_type=TransactionType.sale,
                    quantity=Decimal("-0.5000"),
                    unit=UnitOfMeasure.kilogram,
                    unit_cost_cents=200,
                    total_cost_cents=100,
                    balance_after=Decimal("9.5000"),
                    order_id=o1.id,
                    created_at=dt_dec26_ist,
                ),
                InventoryTransaction(
                    tenant_id=t_a.id,
                    inventory_item_id=inv.id,
                    transaction_type=TransactionType.waste,
                    quantity=Decimal("-0.2500"),
                    unit=UnitOfMeasure.kilogram,
                    unit_cost_cents=200,
                    total_cost_cents=50,
                    balance_after=Decimal("9.2500"),
                    created_at=dt_dec26_ist,
                ),
            ])
            s.commit()

            yield {
                "owner_a": _auth(owner_a),
                "owner_b": _auth(owner_b),
            }
    finally:
        tids = [x for x in (ta_id, tb_id) if x is not None]
        if tids:
            with Session(engine) as cs:
                order_ids = list(
                    cs.exec(select(models.Order.id).where(models.Order.tenant_id.in_(tids))).all()
                )
                if order_ids:
                    cs.exec(delete(models.OrderPaymentItem).where(models.OrderPaymentItem.tenant_id.in_(tids)))
                    cs.exec(delete(models.OrderPayment).where(models.OrderPayment.tenant_id.in_(tids)))
                    cs.exec(delete(models.OrderItem).where(models.OrderItem.order_id.in_(order_ids)))
                cs.exec(delete(InventoryTransaction).where(InventoryTransaction.tenant_id.in_(tids)))
                cs.exec(delete(InventoryItem).where(InventoryItem.tenant_id.in_(tids)))
                for model in (models.Order, models.Product, models.Table, models.User, models.Tenant):
                    if hasattr(model, "tenant_id"):
                        cs.exec(delete(model).where(model.tenant_id.in_(tids)))
                    else:
                        cs.exec(delete(model).where(model.id.in_(tids)))
                cs.commit()


def test_reports_timezone_analytics_inventory_and_exports(reports_phase6_env):
    cli = TestClient(app)
    h_a = reports_phase6_env["owner_a"]
    h_b = reports_phase6_env["owner_b"]

    # Query Dec 26 IST only -> MUST include o1 (19:30 UTC Dec 25 -> 01:00 IST Dec 26)
    # and MUST exclude o2 (19:30 IST Dec 25) and unpaid o_unpaid!
    r26 = cli.get(
        "/reports/sales?from_date=2026-12-26&to_date=2026-12-26",
        headers=h_a,
    )
    assert r26.status_code == 200, r26.text
    d26 = r26.json()
    assert d26["timezone"] == "Asia/Kolkata"
    assert d26["summary"]["total_orders"] == 1
    assert d26["summary"]["total_revenue_cents"] == 4500  # 2*2000 + 500
    assert d26["summary"]["total_cost_cents"] == 1300    # 2*600 + 100
    assert d26["summary"]["total_profit_cents"] == 3200
    assert d26["summary"]["total_tax_cents"] == 405      # 360 + 45
    assert d26["summary"]["total_discounts_cents"] == 500  # 2*200 item + 100 loyalty
    assert d26["summary"]["voided_payments_cents"] == 700
    assert d26["summary"]["cancelled_orders_count"] == 1
    assert d26["summary"]["cancelled_orders_cents"] == 4000  # 2*2000 active items on cancelled order
    assert len(d26["summary"]["weekly"]) == 1
    assert len(d26["summary"]["monthly"]) == 1
    assert d26["peak_hours"][0]["hour"] == 1  # 01:00 IST!
    assert d26["least_selling"][0]["product_name"] == "Masala Chai"
    assert d26["inventory"]["total_consumption_cost_cents"] == 100
    assert d26["inventory"]["total_waste_cost_cents"] == 50

    # Query Dec 25 IST -> only o2 (1x Veg Biryani = 2000)
    r25 = cli.get(
        "/reports/sales?from_date=2026-12-25&to_date=2026-12-25",
        headers=h_a,
    )
    assert r25.status_code == 200
    assert r25.json()["summary"]["total_orders"] == 1
    assert r25.json()["summary"]["total_revenue_cents"] == 2000

    # CSV exports for new report sections
    for rep_type in ("weekly", "peak_hours", "least_selling", "inventory_waste"):
        exp = cli.get(
            f"/reports/export?from_date=2026-12-26&to_date=2026-12-26&format=csv&report={rep_type}",
            headers=h_a,
        )
        assert exp.status_code == 200
        assert len(exp.content) > 10

    # Tenant isolation: Tenant B cannot see Tenant A's orders
    rb = cli.get(
        "/reports/sales?from_date=2026-12-25&to_date=2026-12-26",
        headers=h_b,
    )
    assert rb.status_code == 200
    assert rb.json()["summary"]["total_orders"] == 0
    assert rb.json()["summary"]["total_revenue_cents"] == 0
