"""Phase 5 regression tests: transactional inventory, idempotency, reversals, recipes, wastage & concurrency."""

from __future__ import annotations

import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, delete, select

from app import models, security
from app.db import engine
from app.inventory_models import (
    InventoryBatch,
    InventoryCategory,
    InventoryItem,
    InventoryOrderLedger,
    InventoryTransaction,
    ProductRecipe,
    TransactionType,
    UnitOfMeasure,
    Warehouse,
    WarehouseStock,
)
from app.inventory_service import deduct_inventory_for_order, get_or_create_default_warehouse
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
def inv_phase5_env():
    sfx = uuid.uuid4().hex[:8]
    t_a_id = None
    t_b_id = None
    try:
        with Session(engine) as s:
            t_a = models.Tenant(
                name=f"InvKitchen {sfx}",
                slug=f"inv-a-{sfx}",
                inventory_tracking_enabled=True,
                inventory_deduction_policy="on_order",
                inventory_allow_negative_stock=False,
            )
            t_b = models.Tenant(name=f"InvOther {sfx}", slug=f"inv-b-{sfx}")
            s.add_all([t_a, t_b])
            s.commit()
            s.refresh(t_a)
            s.refresh(t_b)
            t_a_id = t_a.id
            t_b_id = t_b.id

            owner_a = models.User(
                email=f"inv-owner-{sfx}@test.local",
                hashed_password=security.get_password_hash("Pass123!"),
                full_name="Owner A",
                role=models.UserRole.owner,
                tenant_id=t_a.id,
            )
            owner_b = models.User(
                email=f"inv-owner-b-{sfx}@test.local",
                hashed_password=security.get_password_hash("Pass123!"),
                full_name="Owner B",
                role=models.UserRole.owner,
                tenant_id=t_b.id,
            )
            s.add_all([owner_a, owner_b])
            s.commit()
            s.refresh(owner_a)
            s.refresh(owner_b)

            wh = get_or_create_default_warehouse(s, t_a.id)

            paneer = InventoryItem(
                tenant_id=t_a.id,
                sku=f"PAN-{sfx}",
                name="Paneer",
                unit=UnitOfMeasure.kilogram,
                reorder_level=Decimal("1.0000"),
                current_quantity=Decimal("5.0000"),
                average_cost_cents=800,
                category=InventoryCategory.ingredients,
            )
            cream = InventoryItem(
                tenant_id=t_a.id,
                sku=f"CRM-{sfx}",
                name="Fresh Cream",
                unit=UnitOfMeasure.liter,
                reorder_level=Decimal("0.5000"),
                current_quantity=Decimal("2.0000"),
                average_cost_cents=400,
                category=InventoryCategory.ingredients,
            )
            s.add_all([paneer, cream])
            s.commit()
            s.refresh(paneer)
            s.refresh(cream)

            s.add_all([
                InventoryBatch(
                    tenant_id=t_a.id,
                    inventory_item_id=paneer.id,
                    warehouse_id=wh.id,
                    batch_number="LOT-P1",
                    quantity_received=Decimal("5.0000"),
                    quantity_remaining=Decimal("5.0000"),
                    cost_per_unit_cents=800,
                ),
                InventoryBatch(
                    tenant_id=t_a.id,
                    inventory_item_id=cream.id,
                    warehouse_id=wh.id,
                    batch_number="LOT-C1",
                    quantity_received=Decimal("2.0000"),
                    quantity_remaining=Decimal("2.0000"),
                    cost_per_unit_cents=400,
                ),
                WarehouseStock(
                    tenant_id=t_a.id,
                    warehouse_id=wh.id,
                    inventory_item_id=paneer.id,
                    quantity=Decimal("5.0000"),
                ),
                WarehouseStock(
                    tenant_id=t_a.id,
                    warehouse_id=wh.id,
                    inventory_item_id=cream.id,
                    quantity=Decimal("2.0000"),
                ),
            ])

            prod = models.Product(
                tenant_id=t_a.id,
                name="Paneer Butter Masala",
                price_cents=1600,
                category="Main Course",
                is_available=True,
            )
            tbl = models.Table(
                tenant_id=t_a.id,
                name="T-Inv-1",
                token=f"tinv-{sfx}",
                is_active=True,
                order_pin="1234",
            )
            s.add_all([prod, tbl])
            s.commit()
            s.refresh(prod)
            s.refresh(tbl)

            yield {
                "tenant_a_id": t_a.id,
                "tenant_b_id": t_b.id,
                "owner_a": _auth(owner_a),
                "owner_b": _auth(owner_b),
                "wh_id": wh.id,
                "paneer_id": paneer.id,
                "cream_id": cream.id,
                "product_id": prod.id,
                "table_id": tbl.id,
                "table_token": tbl.token,
            }
    finally:
        tids = [x for x in (t_a_id, t_b_id) if x is not None]
        if tids:
            with Session(engine) as cs:
                order_ids = list(
                    cs.exec(select(models.Order.id).where(models.Order.tenant_id.in_(tids))).all()
                )
                if order_ids:
                    cs.exec(delete(models.OrderPaymentItem).where(models.OrderPaymentItem.tenant_id.in_(tids)))
                    cs.exec(delete(models.OrderPayment).where(models.OrderPayment.tenant_id.in_(tids)))
                    cs.exec(delete(models.OrderItem).where(models.OrderItem.order_id.in_(order_ids)))
                for model in (
                    InventoryOrderLedger,
                    InventoryTransaction,
                    InventoryBatch,
                    WarehouseStock,
                    ProductRecipe,
                    models.OrderChangeEvent,
                    models.TenantActivityEvent,
                ):
                    cs.exec(delete(model).where(model.tenant_id.in_(tids)))
                for tbl in cs.exec(select(models.Table).where(models.Table.tenant_id.in_(tids))).all():
                    tbl.active_order_id = None
                    cs.add(tbl)
                cs.commit()
                for model in (
                    models.Order,
                    models.Product,
                    InventoryItem,
                    Warehouse,
                    models.Table,
                    models.User,
                    models.Tenant,
                ):
                    if hasattr(model, "tenant_id"):
                        cs.exec(delete(model).where(model.tenant_id.in_(tids)))
                    else:
                        cs.exec(delete(model).where(model.id.in_(tids)))
                cs.commit()


def _configure_recipe(cli: TestClient, env: dict) -> None:
    r = cli.put(
        f"/inventory/recipes/product/{env['product_id']}",
        json={
            "items": [
                {
                    "inventory_item_id": env["paneer_id"],
                    "quantity_required": "0.20",
                    "unit": "kilogram",
                    "waste_percentage": "5",
                    "notes": "200g paneer + 5% trim -> 0.21 kg/dish",
                },
                {
                    "inventory_item_id": env["cream_id"],
                    "quantity_required": "50",
                    "unit": "milliliter",
                    "waste_percentage": "0",
                    "notes": "50 ml -> 0.05 L/dish",
                },
            ]
        },
        headers=env["owner_a"],
    )
    assert r.status_code == 200, r.text


def test_recipe_cost_idempotent_deduct_add_and_cancel_reversal(inv_phase5_env):
    env = inv_phase5_env
    cli = TestClient(app)

    # Reject incompatible unit types on recipe (milliliter for kilogram ingredient)
    bad = cli.put(
        f"/inventory/recipes/product/{env['product_id']}",
        json={
            "items": [
                {
                    "inventory_item_id": env["paneer_id"],
                    "quantity_required": "100",
                    "unit": "milliliter",
                    "waste_percentage": "0",
                }
            ]
        },
        headers=env["owner_a"],
    )
    assert bad.status_code == 400

    _configure_recipe(cli, env)

    # Theoretical cost: 0.21kg * 800 + 0.05L * 400 = 168 + 20 = 188 cents
    r_cost = cli.get(
        f"/inventory/recipes/product/{env['product_id']}/cost",
        headers=env["owner_a"],
    )
    assert r_cost.status_code == 200
    assert r_cost.json()["total_cost_cents"] == 188

    # 1. Guest orders 2x Paneer Butter Masala -> deduct 0.42 kg paneer & 0.10 L cream
    r_ord1 = cli.post(
        f"/menu/{env['table_token']}/order",
        json={
            "pin": "1234",
            "session_id": "sess-inv-1",
            "items": [{"product_id": env["product_id"], "quantity": 2}],
        },
    )
    assert r_ord1.status_code in (200, 201), r_ord1.text
    order_id = r_ord1.json()["order_id"]

    with Session(engine) as s:
        paneer = s.get(InventoryItem, env["paneer_id"])
        cream = s.get(InventoryItem, env["cream_id"])
        ws_p = s.exec(
            select(WarehouseStock).where(
                WarehouseStock.warehouse_id == env["wh_id"],
                WarehouseStock.inventory_item_id == env["paneer_id"],
            )
        ).first()
        assert paneer.current_quantity == Decimal("4.5800")
        assert ws_p.quantity == Decimal("4.5800")
        assert cream.current_quantity == Decimal("1.9000")

        # Repeated sync call must NOT double-deduct
        ord_row = s.get(models.Order, order_id)
        ten_row = s.get(models.Tenant, env["tenant_a_id"])
        txs_repeat = deduct_inventory_for_order(s, ord_row, ten_row)
        s.commit()
        assert txs_repeat == []
        s.refresh(paneer)
        assert paneer.current_quantity == Decimal("4.5800")

    # 2. Guest adds 1 more of same dish (qty 2 -> 3) -> only +0.21 kg deducted
    r_ord2 = cli.post(
        f"/menu/{env['table_token']}/order",
        json={
            "pin": "1234",
            "session_id": "sess-inv-1",
            "items": [{"product_id": env["product_id"], "quantity": 1}],
        },
    )
    assert r_ord2.status_code in (200, 201), r_ord2.text

    with Session(engine) as s:
        paneer = s.get(InventoryItem, env["paneer_id"])
        cream = s.get(InventoryItem, env["cream_id"])
        assert paneer.current_quantity == Decimal("4.3700")  # 5.0 - 0.63
        assert cream.current_quantity == Decimal("1.8500")   # 2.0 - 0.15

        item = s.exec(
            select(models.OrderItem).where(models.OrderItem.order_id == order_id)
        ).first()
        item_id = item.id

    # 3. Reduce quantity 3 -> 1 -> restores +0.42 kg paneer & +0.10 L cream
    r_qty = cli.put(
        f"/menu/{env['table_token']}/order/{order_id}/items/{item_id}?session_id=sess-inv-1",
        json={"quantity": 1},
    )
    assert r_qty.status_code == 200, r_qty.text

    with Session(engine) as s:
        paneer = s.get(InventoryItem, env["paneer_id"])
        assert paneer.current_quantity == Decimal("4.7900")  # 5.0 - 0.21

    # 4. Cancel remaining order -> restores remaining +0.21 kg to exact 5.0000
    r_cancel = cli.delete(
        f"/menu/{env['table_token']}/order/{order_id}?session_id=sess-inv-1"
    )
    assert r_cancel.status_code == 200, r_cancel.text

    with Session(engine) as s:
        paneer = s.get(InventoryItem, env["paneer_id"])
        cream = s.get(InventoryItem, env["cream_id"])
        ws_p = s.exec(
            select(WarehouseStock).where(
                WarehouseStock.warehouse_id == env["wh_id"],
                WarehouseStock.inventory_item_id == env["paneer_id"],
            )
        ).first()
        assert paneer.current_quantity == Decimal("5.0000")
        assert ws_p.quantity == Decimal("5.0000")
        assert cream.current_quantity == Decimal("2.0000")

        # Audit ledger rows are immutable & preserved
        ledgers = s.exec(
            select(InventoryOrderLedger).where(InventoryOrderLedger.order_id == order_id)
        ).all()
        assert any(l.event_type == "deduct" for l in ledgers)
        assert any(l.event_type == "reverse" for l in ledgers)


def test_negative_stock_guard_policy_wastage_and_isolation(inv_phase5_env):
    env = inv_phase5_env
    cli = TestClient(app)
    _configure_recipe(cli, env)

    # Reduce Paneer to 0.30 kg (< 0.42 kg needed for qty=2)
    r_wastage = cli.post(
        "/inventory/wastage",
        json={
            "inventory_item_id": env["paneer_id"],
            "quantity": "4.70",
            "unit": "kilogram",
            "notes": "Spoilage test",
        },
        headers=env["owner_a"],
    )
    assert r_wastage.status_code == 200, r_wastage.text
    assert r_wastage.json()["new_quantity"] == pytest.approx(0.30)

    # Disallowed negative stock -> 400 and stock/order untouched
    r_fail = cli.post(
        f"/menu/{env['table_token']}/order",
        json={
            "pin": "1234",
            "session_id": "sess-neg-1",
            "items": [{"product_id": env["product_id"], "quantity": 2}],
        },
    )
    assert r_fail.status_code == 400, r_fail.text

    with Session(engine) as s:
        assert s.get(InventoryItem, env["paneer_id"]).current_quantity == Decimal("0.3000")

    # Cross-tenant isolation: owner_b cannot record wastage or read recipe on tenant_a
    assert (
        cli.post(
            "/inventory/wastage",
            json={"inventory_item_id": env["paneer_id"], "quantity": "0.1", "unit": "kilogram"},
            headers=env["owner_b"],
        ).status_code
        == 404
    )
    assert (
        cli.get(f"/inventory/recipes/product/{env['product_id']}", headers=env["owner_b"]).status_code
        == 404
    )

    # Enable on_paid policy -> order submits cleanly without deducting, deducts when paid, reverses on unmark-paid
    r_pol = cli.put(
        "/tenant/settings",
        json={"inventory_deduction_policy": "on_paid", "inventory_allow_negative_stock": False},
        headers=env["owner_a"],
    )
    assert r_pol.status_code == 200, r_pol.text

    r_ord = cli.post(
        f"/menu/{env['table_token']}/order",
        json={
            "pin": "1234",
            "session_id": "sess-paid-1",
            "items": [{"product_id": env["product_id"], "quantity": 1}],
        },
    )
    assert r_ord.status_code in (200, 201), r_ord.text
    oid = r_ord.json()["order_id"]

    with Session(engine) as s:
        assert s.get(InventoryItem, env["paneer_id"]).current_quantity == Decimal("0.3000")

    r_pay = cli.put(
        f"/orders/{oid}/mark-paid",
        json={"payment_method": "cash"},
        headers=env["owner_a"],
    )
    assert r_pay.status_code == 200, r_pay.text

    with Session(engine) as s:
        assert s.get(InventoryItem, env["paneer_id"]).current_quantity == Decimal("0.0900")

    r_unmark = cli.put(f"/orders/{oid}/unmark-paid", headers=env["owner_a"])
    assert r_unmark.status_code == 200, r_unmark.text

    with Session(engine) as s:
        assert s.get(InventoryItem, env["paneer_id"]).current_quantity == Decimal("0.3000")


def test_concurrent_orders_prevent_overselling_race(inv_phase5_env):
    env = inv_phase5_env
    cli = TestClient(app)
    _configure_recipe(cli, env)

    # Set stock to 0.35 kg (enough for 1 order of 0.21 kg, NOT 2 concurrent orders)
    assert (
        cli.post(
            "/inventory/wastage",
            json={"inventory_item_id": env["paneer_id"], "quantity": "4.65", "unit": "kilogram"},
            headers=env["owner_a"],
        ).status_code
        == 200
    )

    with Session(engine) as s:
        t2 = models.Table(
            tenant_id=env["tenant_a_id"],
            name="T-Inv-2",
            token=f"tinv2-{uuid.uuid4().hex[:6]}",
            is_active=True,
            order_pin="5678",
        )
        s.add(t2)
        s.commit()
        s.refresh(t2)
        tok2 = t2.token

    barrier = threading.Barrier(2)

    def _place(tok: str, pin: str, sid: str) -> int:
        c = TestClient(app)
        barrier.wait()
        resp = c.post(
            f"/menu/{tok}/order",
            json={
                "pin": pin,
                "session_id": sid,
                "items": [{"product_id": env["product_id"], "quantity": 1}],
            },
        )
        return resp.status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(_place, env["table_token"], "1234", "race-1")
        f2 = pool.submit(_place, tok2, "5678", "race-2")
        codes = sorted([f1.result(), f2.result()])

    assert codes[0] in (200, 201), codes
    assert codes[1] == 400, f"Expected second concurrent order to be blocked at 400, got {codes}"

    with Session(engine) as s:
        paneer = s.get(InventoryItem, env["paneer_id"])
        assert paneer.current_quantity == Decimal("0.1400")  # 0.35 - 0.21, never negative
