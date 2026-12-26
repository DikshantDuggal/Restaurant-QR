"""Phase 2 regression tests for persisted Call Waiter / Guest Assistance lifecycle,
duplicate active request prevention, guest cancellation, RBAC, and cross-tenant isolation.
"""
from __future__ import annotations

from datetime import timedelta
from unittest.mock import patch

from pg_client_mixin import PgClientTestCase

from app import models, security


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


class TestGuestAssistanceLifecycle(PgClientTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.tenant_a = models.Tenant(name="Masala House")
        self.tenant_b = models.Tenant(name="Other Diner")
        self.session.add_all([self.tenant_a, self.tenant_b])
        self.session.commit()
        self.session.refresh(self.tenant_a)
        self.session.refresh(self.tenant_b)

        pw = security.get_password_hash("WaiterPass!123")
        self.waiter_a = models.User(
            email="waiter-a@test.local",
            full_name="Asha Sharma",
            hashed_password=pw,
            role=models.UserRole.waiter,
            tenant_id=self.tenant_a.id,
        )
        self.kitchen_a = models.User(
            email="kitchen-a@test.local",
            full_name="Chef Dev",
            hashed_password=pw,
            role=models.UserRole.kitchen,
            tenant_id=self.tenant_a.id,
        )
        self.waiter_b = models.User(
            email="waiter-b@test.local",
            full_name="Waiter B",
            hashed_password=pw,
            role=models.UserRole.waiter,
            tenant_id=self.tenant_b.id,
        )
        self.session.add_all([self.waiter_a, self.kitchen_a, self.waiter_b])
        self.session.commit()
        for u in (self.waiter_a, self.kitchen_a, self.waiter_b):
            self.session.refresh(u)

        self.floor_a = models.Floor(
            tenant_id=self.tenant_a.id,
            name="Main Dining",
            default_waiter_id=self.waiter_a.id,
        )
        self.session.add(self.floor_a)
        self.session.commit()
        self.session.refresh(self.floor_a)

        self.table_a1 = models.Table(
            tenant_id=self.tenant_a.id,
            floor_id=self.floor_a.id,
            name="T1",
            token="tok_assist_a1",
            is_active=True,
        )
        self.table_inactive = models.Table(
            tenant_id=self.tenant_a.id,
            floor_id=self.floor_a.id,
            name="T2",
            token="tok_assist_inactive",
            is_active=False,
        )
        self.table_b1 = models.Table(
            tenant_id=self.tenant_b.id,
            name="B1",
            token="tok_assist_b1",
            is_active=True,
        )
        self.session.add_all([self.table_a1, self.table_inactive, self.table_b1])
        self.session.commit()
        for t in (self.table_a1, self.table_inactive, self.table_b1):
            self.session.refresh(t)

    def test_full_assistance_lifecycle_dedupe_and_notifications(self) -> None:
        published: list[tuple[int, dict, int | None]] = []

        def _capture_publish(tid, payload, table_id=None):
            published.append((tid, payload, table_id))

        with patch("app.main.publish_order_update", side_effect=_capture_publish):
            # Inactive table blocked
            r_inact = self.client.post(
                f"/menu/{self.table_inactive.token}/assistance",
                json={"category": "call_waiter", "session_id": "s1"},
            )
            self.assertEqual(r_inact.status_code, 403)

            # Invalid category blocked
            r_bad_cat = self.client.post(
                f"/menu/{self.table_a1.token}/assistance",
                json={"category": "unknown_kind", "session_id": "s1"},
            )
            self.assertEqual(r_bad_cat.status_code, 400)

            # Create water request -> NEW
            r_create = self.client.post(
                f"/menu/{self.table_a1.token}/assistance",
                json={
                    "category": "water",
                    "message": "Cold water for 2 please",
                    "session_id": "guest-sess-1",
                    "customer_name": "Riya",
                },
            )
            self.assertEqual(r_create.status_code, 200, r_create.text)
            req = r_create.json()["request"]
            self.assertEqual(req["status"], "NEW")
            self.assertEqual(req["category"], "water")
            self.assertEqual(req["assigned_waiter_name"], "Asha")
            self.assertNotIn("@", str(req))
            self.assertTrue(any(p[1]["type"] == "guest_assistance_created" for p in published))

            # Duplicate active water request rejected with 409
            r_dup = self.client.post(
                f"/menu/{self.table_a1.token}/assistance",
                json={"category": "water", "session_id": "guest-sess-1"},
            )
            self.assertEqual(r_dup.status_code, 409)
            self.assertEqual(r_dup.json()["existing_request"]["id"], req["id"])

            # Different category (bill) allowed concurrently
            r_bill = self.client.post(
                f"/menu/{self.table_a1.token}/assistance",
                json={"category": "bill", "session_id": "guest-sess-1"},
            )
            self.assertEqual(r_bill.status_code, 200, r_bill.text)

            # Staff transitions: NEW -> ACKNOWLEDGED -> IN_PROGRESS -> RESOLVED
            req_id = req["id"]
            r_ack = self.client.post(
                f"/assistance-requests/{req_id}/acknowledge",
                headers=_headers(self.waiter_a),
            )
            self.assertEqual(r_ack.status_code, 200, r_ack.text)
            self.assertEqual(r_ack.json()["request"]["status"], "ACKNOWLEDGED")
            self.assertIsNotNone(r_ack.json()["request"]["acknowledged_at"])

            # Waiter cannot resolve directly with invalid double-acknowledge
            r_reack = self.client.post(
                f"/assistance-requests/{req_id}/acknowledge",
                headers=_headers(self.waiter_a),
            )
            self.assertEqual(r_reack.status_code, 400)

            r_prog = self.client.post(
                f"/assistance-requests/{req_id}/in-progress",
                headers=_headers(self.waiter_a),
            )
            self.assertEqual(r_prog.status_code, 200, r_prog.text)
            self.assertEqual(r_prog.json()["request"]["status"], "IN_PROGRESS")

            r_res = self.client.post(
                f"/assistance-requests/{req_id}/resolve",
                headers=_headers(self.waiter_a),
            )
            self.assertEqual(r_res.status_code, 200, r_res.text)
            self.assertEqual(r_res.json()["request"]["status"], "RESOLVED")
            self.assertIsNotNone(r_res.json()["request"]["resolved_at"])

            # Resolved request cannot be cancelled by guest
            r_cancel_done = self.client.post(
                f"/menu/{self.table_a1.token}/assistance/{req_id}/cancel",
                json={"session_id": "guest-sess-1"},
            )
            self.assertEqual(r_cancel_done.status_code, 400)

            # Now a new water request is allowed cleanly
            r_water2 = self.client.post(
                f"/menu/{self.table_a1.token}/assistance",
                json={"category": "water", "session_id": "guest-sess-1"},
            )
            self.assertEqual(r_water2.status_code, 200, r_water2.text)

    def test_guest_cancel_session_ownership_rbac_and_tenant_isolation(self) -> None:
        r = self.client.post(
            f"/menu/{self.table_a1.token}/call-waiter",
            json={
                "category": "report_issue",
                "message": "Missing spoon",
                "session_id": "owner-guest-sid",
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        req_id = r.json()["request"]["id"]

        # Legacy /call-waiter also enforces dedupe
        r_dup = self.client.post(
            f"/menu/{self.table_a1.token}/call-waiter",
            json={"category": "report_issue", "session_id": "owner-guest-sid"},
        )
        self.assertEqual(r_dup.status_code, 409)

        # Kitchen role cannot mutate assistance queue
        r_kitchen = self.client.post(
            f"/assistance-requests/{req_id}/acknowledge",
            headers=_headers(self.kitchen_a),
        )
        self.assertEqual(r_kitchen.status_code, 403)

        # Tenant B waiter cannot see or transition Tenant A's requests
        r_list_b = self.client.get("/assistance-requests", headers=_headers(self.waiter_b))
        self.assertEqual(r_list_b.status_code, 200)
        self.assertEqual(r_list_b.json()["requests"], [])

        r_ack_b = self.client.post(
            f"/assistance-requests/{req_id}/acknowledge",
            headers=_headers(self.waiter_b),
        )
        self.assertEqual(r_ack_b.status_code, 404)

        # Different guest session cannot cancel creator's request
        r_wrong_sid = self.client.post(
            f"/menu/{self.table_a1.token}/assistance/{req_id}/cancel",
            json={"session_id": "other-guest-sid"},
        )
        self.assertEqual(r_wrong_sid.status_code, 403)

        # Wrong table token cannot cancel
        r_wrong_tbl = self.client.post(
            f"/menu/{self.table_b1.token}/assistance/{req_id}/cancel",
            json={"session_id": "owner-guest-sid"},
        )
        self.assertEqual(r_wrong_tbl.status_code, 404)

        # Owner guest session cancels cleanly -> CANCELLED
        r_ok_cancel = self.client.post(
            f"/menu/{self.table_a1.token}/assistance/{req_id}/cancel",
            json={"session_id": "owner-guest-sid"},
        )
        self.assertEqual(r_ok_cancel.status_code, 200, r_ok_cancel.text)
        self.assertEqual(r_ok_cancel.json()["request"]["status"], "CANCELLED")

    def test_per_table_assistance_rate_limiting_isolates_tables(self) -> None:
        from app.rate_limits import limiter
        from app.settings import settings

        prev_client = settings.rate_limit_public_assistance_per_client_minute
        prev_table = settings.rate_limit_public_assistance_per_table_minute
        prev_enabled = getattr(limiter, "enabled", True)
        try:
            settings.rate_limit_public_assistance_per_client_minute = 2
            settings.rate_limit_public_assistance_per_table_minute = 4
            if hasattr(limiter, "enabled"):
                limiter.enabled = True
            if hasattr(limiter, "reset"):
                limiter.reset()

            # 1) Same client IP + same table hits per-client limit (2/min) on 3rd attempt
            for idx, cat in enumerate(("call_waiter", "water")):
                r = self.client.post(
                    f"/menu/{self.table_a1.token}/assistance",
                    headers={"X-Forwarded-For": "203.0.113.10"},
                    json={"category": cat, "session_id": f"s-ip-{idx}"},
                )
                self.assertEqual(r.status_code, 200, r.text)

            r_client_429 = self.client.post(
                f"/menu/{self.table_a1.token}/assistance",
                headers={"X-Forwarded-For": "203.0.113.10"},
                json={"category": "assistance", "session_id": "s-ip-2"},
            )
            self.assertEqual(r_client_429.status_code, 429, r_client_429.text)

            # 2) Different spoofed IP succeeds within aggregate table budget, then 5th hits per-table limit (4/min)
            r_other_ip = self.client.post(
                f"/menu/{self.table_a1.token}/assistance",
                headers={"X-Forwarded-For": "203.0.113.11"},
                json={"category": "assistance", "session_id": "s-ip-3"},
            )
            self.assertEqual(r_other_ip.status_code, 200, r_other_ip.text)

            r_table_429 = self.client.post(
                f"/menu/{self.table_a1.token}/assistance",
                headers={"X-Forwarded-For": "203.0.113.12"},
                json={"category": "bill", "session_id": "s-ip-4"},
            )
            self.assertEqual(r_table_429.status_code, 429, r_table_429.text)

            # 3) Throttling table A never blocks table B (tenant isolation on limit buckets)
            r_b_ok = self.client.post(
                f"/menu/{self.table_b1.token}/assistance",
                headers={"X-Forwarded-For": "203.0.113.12"},
                json={"category": "water", "session_id": "s-b-1"},
            )
            self.assertEqual(r_b_ok.status_code, 200, r_b_ok.text)
        finally:
            settings.rate_limit_public_assistance_per_client_minute = prev_client
            settings.rate_limit_public_assistance_per_table_minute = prev_table
            if hasattr(limiter, "enabled"):
                limiter.enabled = prev_enabled
            if hasattr(limiter, "reset"):
                limiter.reset()
