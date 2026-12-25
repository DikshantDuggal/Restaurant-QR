"""Phase 3 regression tests for KDS category/station routing, allergies propagation,
and optimistic concurrency protection on concurrent kitchen/bar item status updates.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, time, timedelta
import uuid

from fastapi.testclient import TestClient
from pg_client_mixin import PgClientTestCase
from sqlmodel import Session

from app import models, security
from app.db import engine
from app.main import app


def _headers(user: models.User) -> dict[str, str]:
    token = security.create_access_token(
        {
            "sub": user.email,
            "tenant_id": user.tenant_id,
            "provider_id": getattr(user, "provider_id", None),
            "token_version": user.token_version,
        },
        expires_delta=timedelta(minutes=30),
    )
    return {"Authorization": f"Bearer {token}"}


class TestKdsPhase3Concurrency(PgClientTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.tenant = models.Tenant(name="KDS Kitchen Bistro")
        self.session.add(self.tenant)
        self.session.commit()
        self.session.refresh(self.tenant)

        pw = security.get_password_hash("KitchenPass!123")
        self.owner = models.User(
            email="kds-owner@test.local",
            hashed_password=pw,
            role=models.UserRole.owner,
            tenant_id=self.tenant.id,
        )
        self.cook1 = models.User(
            email="cook1@test.local",
            hashed_password=pw,
            role=models.UserRole.kitchen,
            tenant_id=self.tenant.id,
        )
        self.cook2 = models.User(
            email="cook2@test.local",
            hashed_password=pw,
            role=models.UserRole.kitchen,
            tenant_id=self.tenant.id,
        )
        self.session.add_all([self.owner, self.cook1, self.cook2])
        self.session.commit()
        for u in (self.owner, self.cook1, self.cook2):
            self.session.refresh(u)

        self.table = models.Table(
            tenant_id=self.tenant.id,
            name="Table 5",
            token="tok_kds_p3_t5",
            is_active=True,
        )
        self.session.add(self.table)
        self.session.commit()
        self.session.refresh(self.table)

    def test_allergens_and_seated_reservation_allergies_in_orders_feed(self) -> None:
        r_prod = self.client.post(
            "/products",
            headers=_headers(self.owner),
            json={
                "name": "Thai Peanut Noodles",
                "price_cents": 1500,
                "category": "Starters",
                "allergens": "Peanuts, Soy",
            },
        )
        self.assertEqual(r_prod.status_code, 200, r_prod.text)
        prod_id = r_prod.json()["id"]
        self.assertEqual(r_prod.json()["allergens"], "Peanuts, Soy")

        drink_prod = models.Product(
            tenant_id=self.tenant.id,
            name="Masala Chai",
            price_cents=400,
            category="Beverages",
        )
        self.session.add(drink_prod)
        self.session.commit()
        self.session.refresh(drink_prod)

        resv = models.Reservation(
            tenant_id=self.tenant.id,
            customer_name="Ananya",
            customer_phone="+919876543210",
            reservation_date=date.today(),
            reservation_time=time(19, 30),
            party_size=4,
            table_id=self.table.id,
            status=models.ReservationStatus.seated,
            allergies_has=True,
            allergies_detail="Severe Tree Nut Allergy",
        )
        order = models.Order(
            tenant_id=self.tenant.id,
            table_id=self.table.id,
            status=models.OrderStatus.pending,
            total_cents=1900,
        )
        self.session.add_all([resv, order])
        self.session.commit()
        self.session.refresh(order)

        starter_oi = models.OrderItem(
            order_id=order.id,
            product_id=prod_id,
            product_name="Thai Peanut Noodles",
            quantity=1,
            price_cents=1500,
            status=models.OrderItemStatus.pending,
        )
        drink_oi = models.OrderItem(
            order_id=order.id,
            product_id=drink_prod.id,
            product_name="Masala Chai",
            quantity=1,
            price_cents=400,
            status=models.OrderItemStatus.pending,
        )
        self.session.add_all([starter_oi, drink_oi])
        self.session.commit()

        r_orders = self.client.get("/orders", headers=_headers(self.cook1))
        self.assertEqual(r_orders.status_code, 200, r_orders.text)
        payload = next(o for o in r_orders.json() if o["id"] == order.id)
        self.assertEqual(payload["table_allergies"], "Severe Tree Nut Allergy")

        by_name = {i["product_name"]: i for i in payload["items"]}
        self.assertEqual(by_name["Thai Peanut Noodles"]["allergens"], "Peanuts, Soy")
        self.assertEqual(by_name["Thai Peanut Noodles"]["kitchen_station_route"], "kitchen")
        self.assertEqual(by_name["Masala Chai"]["kitchen_station_route"], "bar")

    def test_optimistic_concurrency_item_and_batch_status_conflict(self) -> None:
        prod = models.Product(
            tenant_id=self.tenant.id,
            name="Paneer Butter Masala",
            price_cents=1800,
            category="Main Course",
        )
        self.session.add(prod)
        self.session.commit()
        self.session.refresh(prod)

        order = models.Order(
            tenant_id=self.tenant.id,
            table_id=self.table.id,
            status=models.OrderStatus.pending,
            total_cents=1800,
        )
        self.session.add(order)
        self.session.commit()
        self.session.refresh(order)

        item = models.OrderItem(
            order_id=order.id,
            product_id=prod.id,
            product_name=prod.name,
            quantity=1,
            price_cents=1800,
            status=models.OrderItemStatus.pending,
        )
        self.session.add(item)
        self.session.commit()
        self.session.refresh(item)

        # Worker 1 moves pending -> preparing with expected_current_status=pending
        r1 = self.client.put(
            f"/orders/{order.id}/items/{item.id}/status",
            headers=_headers(self.cook1),
            json={"status": "preparing", "expected_current_status": "pending"},
        )
        self.assertEqual(r1.status_code, 200, r1.text)
        self.assertEqual(r1.json()["item_status"], "preparing")

        # Worker 2 submits stale expected_current_status=pending -> 409 Conflict
        r2 = self.client.put(
            f"/orders/{order.id}/items/{item.id}/status",
            headers=_headers(self.cook2),
            json={"status": "ready", "expected_current_status": "pending"},
        )
        self.assertEqual(r2.status_code, 409, r2.text)

        self.session.refresh(item)
        self.assertEqual(item.status, models.OrderItemStatus.preparing)

        # Batch update also rejects stale expected_current_status with 409
        r_batch = self.client.put(
            f"/orders/{order.id}/items/batch-status",
            headers=_headers(self.cook2),
            json={
                "items": [
                    {
                        "item_id": item.id,
                        "status": "ready",
                        "expected_current_status": "pending",
                    }
                ]
            },
        )
        self.assertEqual(r_batch.status_code, 409, r_batch.text)
        self.session.refresh(item)
        self.assertEqual(item.status, models.OrderItemStatus.preparing)

    def test_multithreaded_concurrent_item_updates_allow_only_one_winner(self) -> None:
        # Use committed isolated DB rows across two threads, then clean up strictly in finally
        with Session(engine) as s:
            tenant = models.Tenant(name="Concurrent KDS Tenant")
            s.add(tenant)
            s.commit()
            s.refresh(tenant)

            pw = security.get_password_hash("ConcPass!123")
            suffix = uuid.uuid4().hex[:8]
            c1 = models.User(
                email=f"conc-c1-{suffix}@test.local",
                hashed_password=pw,
                role=models.UserRole.kitchen,
                tenant_id=tenant.id,
            )
            c2 = models.User(
                email=f"conc-c2-{suffix}@test.local",
                hashed_password=pw,
                role=models.UserRole.kitchen,
                tenant_id=tenant.id,
            )
            tbl = models.Table(tenant_id=tenant.id, name="TC1", token=f"tok_conc_kds_{suffix}")
            prod = models.Product(tenant_id=tenant.id, name="Biryani", price_cents=1600, category="Main Course")
            s.add_all([c1, c2, tbl, prod])
            s.commit()
            for obj in (c1, c2, tbl, prod):
                s.refresh(obj)

            ord_row = models.Order(tenant_id=tenant.id, table_id=tbl.id, status=models.OrderStatus.pending, total_cents=1600)
            s.add(ord_row)
            s.commit()
            s.refresh(ord_row)

            oi = models.OrderItem(
                order_id=ord_row.id,
                product_id=prod.id,
                product_name=prod.name,
                quantity=1,
                price_cents=1600,
                status=models.OrderItemStatus.pending,
            )
            s.add(oi)
            s.commit()
            s.refresh(oi)

            tid, oid, iid = tenant.id, ord_row.id, oi.id
            h1, h2 = _headers(c1), _headers(c2)

        from threading import Barrier

        barrier = Barrier(2)
        app.dependency_overrides.clear()
        try:
            def _race(headers: dict[str, str], target_status: str) -> int:
                cli = TestClient(app)
                barrier.wait(timeout=10)
                resp = cli.put(
                    f"/orders/{oid}/items/{iid}/status",
                    headers=headers,
                    json={"status": target_status, "expected_current_status": "pending"},
                )
                return resp.status_code

            with ThreadPoolExecutor(max_workers=2) as pool:
                f1 = pool.submit(_race, h1, "preparing")
                f2 = pool.submit(_race, h2, "ready")
                codes = sorted([f1.result(), f2.result()])

            # With FOR UPDATE + expected_current_status='pending', exactly one succeeds (200)
            # and the competing second worker receives 409 Conflict instead of overwriting.
            self.assertEqual(codes, [200, 409])
        finally:
            with Session(engine) as cleanup:
                from sqlmodel import delete

                cleanup.exec(delete(models.OrderItem).where(models.OrderItem.order_id == oid))
                cleanup.exec(delete(models.Order).where(models.Order.id == oid))
                cleanup.exec(delete(models.Table).where(models.Table.tenant_id == tid))
                cleanup.exec(delete(models.Product).where(models.Product.tenant_id == tid))
                cleanup.exec(delete(models.User).where(models.User.tenant_id == tid))
                cleanup.exec(delete(models.Tenant).where(models.Tenant.id == tid))
                cleanup.commit()
