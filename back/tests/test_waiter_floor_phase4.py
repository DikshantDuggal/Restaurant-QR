"""Phase 4 backend regression tests: atomic table transfers & strict waiter RBAC boundaries."""

from __future__ import annotations

import uuid
from datetime import date, datetime, time, timezone

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, delete, select

from app import models, security
from app.db import engine
from app.main import app


def _make_auth_headers(user: models.User) -> dict[str, str]:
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
def phase4_env():
    sfx = uuid.uuid4().hex[:8]
    with Session(engine) as s:
        tenant_a_id = None
        tenant_b_id = None
        try:
            tenant_a = models.Tenant(name=f"WaiterFloorA {sfx}", slug=f"wfa-{sfx}")
            tenant_b = models.Tenant(name=f"WaiterFloorB {sfx}", slug=f"wfb-{sfx}")
            s.add(tenant_a)
            s.add(tenant_b)
            s.commit()
            s.refresh(tenant_a)
            s.refresh(tenant_b)
            tenant_a_id = tenant_a.id
            tenant_b_id = tenant_b.id

            owner_a = models.User(
                email=f"owner.a.{sfx}@test.local",
                hashed_password=security.get_password_hash("Pass123!"),
                full_name="Owner A",
                role=models.UserRole.owner,
                tenant_id=tenant_a.id,
            )
            waiter_a = models.User(
                email=f"waiter.a.{sfx}@test.local",
                hashed_password=security.get_password_hash("Pass123!"),
                full_name="Waiter A",
                role=models.UserRole.waiter,
                tenant_id=tenant_a.id,
            )
            acct_a = models.User(
                email=f"acct.a.{sfx}@test.local",
                hashed_password=security.get_password_hash("Pass123!"),
                full_name="Accountant A",
                role=models.UserRole.accountant,
                tenant_id=tenant_a.id,
            )
            owner_b = models.User(
                email=f"owner.b.{sfx}@test.local",
                hashed_password=security.get_password_hash("Pass123!"),
                full_name="Owner B",
                role=models.UserRole.owner,
                tenant_id=tenant_b.id,
            )
            s.add_all([owner_a, waiter_a, acct_a, owner_b])
            s.commit()
            for u in (owner_a, waiter_a, acct_a, owner_b):
                s.refresh(u)

            floor_a = models.Floor(tenant_id=tenant_a.id, name="Main Floor", sort_order=0)
            s.add(floor_a)
            s.commit()
            s.refresh(floor_a)

            t1 = models.Table(
                tenant_id=tenant_a.id,
                floor_id=floor_a.id,
                name="Table 1",
                token=f"t1-{sfx}",
                seats=4,
                is_active=True,
                order_pin="1234",
                activated_at=datetime.now(timezone.utc),
            )
            t2 = models.Table(
                tenant_id=tenant_a.id,
                floor_id=floor_a.id,
                name="Table 2",
                token=f"t2-{sfx}",
                seats=4,
                is_active=False,
            )
            t3 = models.Table(
                tenant_id=tenant_a.id,
                floor_id=floor_a.id,
                name="Table 3",
                token=f"t3-{sfx}",
                seats=4,
                is_active=True,
                order_pin="4321",
                activated_at=datetime.now(timezone.utc),
            )
            t_b = models.Table(
                tenant_id=tenant_b.id,
                name="Other Table",
                token=f"tb-{sfx}",
                seats=2,
                is_active=False,
            )
            s.add_all([t1, t2, t3, t_b])
            s.commit()
            for t in (t1, t2, t3, t_b):
                s.refresh(t)

            prod = models.Product(
                tenant_id=tenant_a.id,
                name="Masala Dosa",
                price_cents=1200,
                category="Main Course",
            )
            s.add(prod)
            s.commit()
            s.refresh(prod)

            o1 = models.Order(
                tenant_id=tenant_a.id,
                table_id=t1.id,
                status=models.OrderStatus.preparing,
                order_channel=models.OrderChannel.table,
                total_cents=1200,
            )
            o3 = models.Order(
                tenant_id=tenant_a.id,
                table_id=t3.id,
                status=models.OrderStatus.pending,
                order_channel=models.OrderChannel.table,
                total_cents=1200,
            )
            o_paid = models.Order(
                tenant_id=tenant_a.id,
                table_id=t1.id,
                status=models.OrderStatus.paid,
                order_channel=models.OrderChannel.table,
                total_cents=1200,
                paid_at=datetime.now(timezone.utc),
            )
            s.add_all([o1, o3, o_paid])
            s.commit()
            for o in (o1, o3, o_paid):
                s.refresh(o)

            t1.active_order_id = o1.id
            t3.active_order_id = o3.id
            s.add_all([t1, t3])
            s.commit()

            res = models.Reservation(
                tenant_id=tenant_a.id,
                table_id=t1.id,
                customer_name="Sharma Party",
                customer_phone="+15550109988",
                party_size=4,
                reservation_date=date.today(),
                reservation_time=time(19, 0),
                status=models.ReservationStatus.seated,
            )
            assist = models.GuestAssistanceRequest(
                tenant_id=tenant_a.id,
                table_id=t1.id,
                order_id=o1.id,
                category="water",
                status="NEW",
                message="Still water please",
            )
            s.add_all([res, assist])
            s.commit()
            s.refresh(res)
            s.refresh(assist)

            yield {
                "tenant_a_id": tenant_a.id,
                "tenant_b_id": tenant_b.id,
                "owner_a": _make_auth_headers(owner_a),
                "waiter_a": _make_auth_headers(waiter_a),
                "acct_a": _make_auth_headers(acct_a),
                "owner_b": _make_auth_headers(owner_b),
                "t1_id": t1.id,
                "t2_id": t2.id,
                "t3_id": t3.id,
                "t_b_id": t_b.id,
                "o1_id": o1.id,
                "o3_id": o3.id,
                "o_paid_id": o_paid.id,
                "res_id": res.id,
                "assist_id": assist.id,
            }
        finally:
            tids = [x for x in (tenant_a_id, tenant_b_id) if x is not None]
            if tids:
                with Session(engine) as cs:
                    order_ids = list(
                        cs.exec(select(models.Order.id).where(models.Order.tenant_id.in_(tids))).all()
                    )
                    if order_ids:
                        cs.exec(delete(models.OrderItem).where(models.OrderItem.order_id.in_(order_ids)))
                    for model in (
                        models.OrderChangeEvent,
                        models.TenantActivityEvent,
                        models.GuestAssistanceRequest,
                        models.Reservation,
                    ):
                        cs.exec(delete(model).where(model.tenant_id.in_(tids)))
                    for tbl in cs.exec(select(models.Table).where(models.Table.tenant_id.in_(tids))).all():
                        tbl.active_order_id = None
                        cs.add(tbl)
                    cs.commit()
                    for model in (
                        models.Order,
                        models.Product,
                        models.Table,
                        models.Floor,
                        models.User,
                        models.Tenant,
                    ):
                        if hasattr(model, "tenant_id"):
                            cs.exec(delete(model).where(model.tenant_id.in_(tids)))
                        else:
                            cs.exec(delete(model).where(model.id.in_(tids)))
                    cs.commit()


def test_transfer_table_atomic_conflicts_and_isolation(phase4_env):
    cli = TestClient(app)
    waiter_h = phase4_env["waiter_a"]
    acct_h = phase4_env["acct_a"]
    other_h = phase4_env["owner_b"]

    # Conflict: cannot transfer onto an already occupied target table (t3)
    r_conflict = cli.post(
        f"/orders/{phase4_env['o1_id']}/transfer-table",
        json={"target_table_id": phase4_env["t3_id"]},
        headers=waiter_h,
    )
    assert r_conflict.status_code == 409, r_conflict.text

    # Same-table no-op rejected
    r_same = cli.post(
        f"/orders/{phase4_env['o1_id']}/transfer-table",
        json={"target_table_id": phase4_env["t1_id"]},
        headers=waiter_h,
    )
    assert r_same.status_code == 400

    # Paid order cannot be transferred
    r_paid = cli.post(
        f"/orders/{phase4_env['o_paid_id']}/transfer-table",
        json={"target_table_id": phase4_env["t2_id"]},
        headers=waiter_h,
    )
    assert r_paid.status_code == 400

    # Accountant role lacks ORDER_UPDATE_STATUS
    r_acct = cli.post(
        f"/orders/{phase4_env['o1_id']}/transfer-table",
        json={"target_table_id": phase4_env["t2_id"]},
        headers=acct_h,
    )
    assert r_acct.status_code == 403

    # Cross-tenant isolation: tenant B cannot transfer tenant A's order or onto B's table
    r_idor_order = cli.post(
        f"/orders/{phase4_env['o1_id']}/transfer-table",
        json={"target_table_id": phase4_env["t_b_id"]},
        headers=other_h,
    )
    assert r_idor_order.status_code == 404

    r_idor_table = cli.post(
        f"/orders/{phase4_env['o1_id']}/transfer-table",
        json={"target_table_id": phase4_env["t_b_id"]},
        headers=waiter_h,
    )
    assert r_idor_table.status_code == 404

    # Happy path atomic transfer o1 from t1 -> t2 (with reason)
    r_ok = cli.post(
        f"/orders/{phase4_env['o1_id']}/transfer-table",
        json={"target_table_id": phase4_env["t2_id"], "reason": "Party moved to patio"},
        headers=waiter_h,
    )
    assert r_ok.status_code == 200, r_ok.text
    body = r_ok.json()
    assert body["order_id"] == phase4_env["o1_id"]
    assert body["from_table_id"] == phase4_env["t1_id"]
    assert body["to_table_id"] == phase4_env["t2_id"]
    assert body["source_freed"] is True
    assert body["moved_reservations"] == 1
    assert body["moved_assistance_requests"] == 1

    with Session(engine) as s:
        o1 = s.get(models.Order, phase4_env["o1_id"])
        t1 = s.get(models.Table, phase4_env["t1_id"])
        t2 = s.get(models.Table, phase4_env["t2_id"])
        res = s.get(models.Reservation, phase4_env["res_id"])
        assist = s.get(models.GuestAssistanceRequest, phase4_env["assist_id"])
        assert o1.table_id == phase4_env["t2_id"]
        assert t1.is_active is False
        assert t1.active_order_id is None
        assert t1.order_pin is None
        assert t2.is_active is True
        assert t2.active_order_id == o1.id
        assert t2.order_pin == "1234"
        assert res.table_id == phase4_env["t2_id"]
        assert assist.table_id == phase4_env["t2_id"]


def test_waiter_rbac_strict_isolation_and_assistance_workflow(phase4_env):
    cli = TestClient(app)
    waiter_h = phase4_env["waiter_a"]
    assist_id = phase4_env["assist_id"]

    # Waiter CAN view and transition assistance queue
    r_list = cli.get("/assistance-requests", headers=waiter_h)
    assert r_list.status_code == 200
    ids = [row["id"] for row in r_list.json()["requests"]]
    assert assist_id in ids

    assert cli.post(f"/assistance-requests/{assist_id}/acknowledge", headers=waiter_h).status_code == 200
    assert cli.post(f"/assistance-requests/{assist_id}/in-progress", headers=waiter_h).status_code == 200
    assert cli.post(f"/assistance-requests/{assist_id}/resolve", headers=waiter_h).status_code == 200

    # Waiter MUST NOT receive admin/owner permissions
    assert cli.put("/tenant/settings", json={"name": "Hacked"}, headers=waiter_h).status_code == 403
    assert cli.post("/tables", json={"name": "Rogue", "seats": 2}, headers=waiter_h).status_code == 403
    assert cli.delete(f"/tables/{phase4_env['t2_id']}", headers=waiter_h).status_code == 403
    assert cli.post(
        "/users",
        json={"email": "rogue@test.local", "password": "Password123!", "role": "admin"},
        headers=waiter_h,
    ).status_code == 403
    assert cli.post(
        "/products",
        json={"name": "Rogue Dish", "price_cents": 500, "category": "Mains"},
        headers=waiter_h,
    ).status_code == 403
