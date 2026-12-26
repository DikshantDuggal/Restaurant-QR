"""Regression tests ensuring GET /orders executes bounded O(1) batched queries with exact reconciliation parity."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlmodel import Session, delete, select

from app import models, order_payment_service as ops
from app.db import engine
from app.main import app
from app.security import create_access_token, get_password_hash
from app.tenant_lifecycle import delete_tenant_cascade


def test_list_orders_batched_queries_and_reconciliation_parity():
    suffix = uuid.uuid4().hex[:8]
    tenant_id = None
    try:
        with Session(engine) as s:
            t = models.Tenant(name=f"BatchOrder {suffix}", slug=f"batch-{suffix}")
            s.add(t)
            s.commit()
            s.refresh(t)
            tenant_id = t.id

            u = models.User(
                email=f"batch-{suffix}@example.com",
                hashed_password=get_password_hash("Pass123!"),
                role=models.UserRole.owner,
                tenant_id=tenant_id,
                email_verified=True,
            )
            s.add(u)
            s.commit()
            s.refresh(u)

            fl = models.Floor(tenant_id=tenant_id, name="Terrace", surcharge_percent=10)
            s.add(fl)
            s.commit()
            s.refresh(fl)

            tg = models.TableGroup(tenant_id=tenant_id)
            s.add(tg)
            s.commit()
            s.refresh(tg)

            t1 = models.Table(
                tenant_id=tenant_id,
                name="T1",
                token=f"tok1-{suffix}",
                floor_id=fl.id,
                table_group_id=tg.id,
                is_active=True,
                order_pin="1111",
            )
            t2 = models.Table(
                tenant_id=tenant_id,
                name="T2",
                token=f"tok2-{suffix}",
                floor_id=fl.id,
                table_group_id=tg.id,
                is_active=True,
                order_pin="2222",
            )
            s.add(t1)
            s.add(t2)
            p = models.Product(tenant_id=tenant_id, name="Curry", price_cents=1200, category="Mains")
            s.add(p)
            s.commit()
            s.refresh(t1)
            s.refresh(t2)
            s.refresh(p)

            order_ids: list[int] = []
            for idx in range(25):
                o = models.Order(
                    tenant_id=tenant_id,
                    table_id=t1.id if idx % 2 == 0 else t2.id,
                    session_id=f"sess-{idx % 3}",
                    tip_amount_cents=100 if idx == 0 else 0,
                )
                s.add(o)
                s.flush()
                oi1 = models.OrderItem(
                    order_id=o.id,
                    product_id=p.id,
                    product_name=p.name,
                    quantity=1,
                    price_cents=1200,
                    added_by_session="guest-a",
                )
                oi2 = models.OrderItem(
                    order_id=o.id,
                    product_id=p.id,
                    product_name=p.name,
                    quantity=1,
                    price_cents=1200,
                    added_by_session="guest-b",
                )
                s.add(oi1)
                s.add(oi2)
                s.flush()
                if idx == 0:
                    pay = models.OrderPayment(
                        order_id=o.id,
                        tenant_id=tenant_id,
                        amount_cents=1200,
                        payment_method="cash",
                        paid_by_user_id=u.id,
                        paid_at=datetime.now(timezone.utc),
                    )
                    s.add(pay)
                    s.flush()
                    s.add(models.OrderPaymentItem(
                        tenant_id=tenant_id,
                        order_payment_id=pay.id,
                        order_item_id=oi1.id,
                        amount_cents=1200,
                    ))
                order_ids.append(o.id)
            s.commit()

            token = create_access_token(
                data={"sub": u.email, "role": u.role.value, "tenant_id": tenant_id, "token_version": u.token_version}
            )
            headers = {"Authorization": f"Bearer {token}"}

            sql_count = 0

            def _count_stmt(*_args, **_kwargs):
                nonlocal sql_count
                sql_count += 1

            with TestClient(app) as client:
                event.listen(engine, "before_cursor_execute", _count_stmt)
                try:
                    resp = client.get("/orders", headers=headers)
                finally:
                    event.remove(engine, "before_cursor_execute", _count_stmt)

            assert resp.status_code == 200
            rows = resp.json()
            assert len(rows) == 25
            # Batched queries should remain constant (well under 18 queries regardless of 25 orders)
            assert sql_count <= 18, f"Expected O(1) batched queries, observed {sql_count}"

            # Check exact parity with single-order reconciliation_dict on partial-paid surcharge order
            row0 = next(r for r in rows if r["id"] == order_ids[0])
            o0 = s.get(models.Order, order_ids[0])
            single_recon = ops.reconciliation_dict(s, o0)
            assert row0["amount_due_cents"] == single_recon["amount_due_cents"]
            assert row0["amount_paid_cents"] == single_recon["amount_paid_cents"]
            assert row0["amount_remaining_cents"] == single_recon["amount_remaining_cents"]
            assert row0["payments"] == single_recon["payments"]
            assert row0["guest_sessions"] == single_recon["guest_sessions"]
            assert row0["table_group_label"] == "T1 + T2"
    finally:
        if tenant_id is not None:
            with Session(engine) as cs:
                cs.exec(delete(models.OrderChangeEvent).where(models.OrderChangeEvent.tenant_id == tenant_id))
                cs.exec(delete(models.OrderPaymentItem).where(models.OrderPaymentItem.tenant_id == tenant_id))
                cs.exec(delete(models.OrderPayment).where(models.OrderPayment.tenant_id == tenant_id))
                for tbl in cs.exec(select(models.Table).where(models.Table.tenant_id == tenant_id)).all():
                    tbl.table_group_id = None
                    tbl.floor_id = None
                    cs.add(tbl)
                cs.flush()
                cs.exec(delete(models.TableGroup).where(models.TableGroup.tenant_id == tenant_id))
                cs.exec(delete(models.Floor).where(models.Floor.tenant_id == tenant_id))
                delete_tenant_cascade(cs, tenant_id)
                cs.commit()
