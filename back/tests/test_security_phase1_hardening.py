"""Phase 1 regression tests: SEC-001 HTML sanitization, SEC-002 WS auth,
SEC-003/BUG-005 public paid-order protection, and BUG-010 Revolut remaining-balance checks.
"""
from __future__ import annotations

import hashlib
import hmac
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from pg_client_mixin import PgClientTestCase

from app import html_sanitize, models, security
from app.settings import settings


def _staff_headers(user: models.User) -> dict[str, str]:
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


def _staff_token(user: models.User) -> str:
    return security.create_access_token(
        {
            "sub": user.email,
            "tenant_id": user.tenant_id,
            "provider_id": getattr(user, "provider_id", None),
            "token_version": user.token_version,
        },
        expires_delta=timedelta(minutes=30),
    )


def _ws_bridge_sig() -> str:
    return hmac.new(
        settings.secret_key.encode("utf-8"),
        b"ws-bridge-internal-validate",
        hashlib.sha256,
    ).hexdigest()


class TestPhase1SecurityHardening(PgClientTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.tenant_a = models.Tenant(
            name="Bistro Alpha",
            revolut_merchant_secret="rev_sk_test_alpha",
            currency_code="EUR",
            currency="€",
        )
        self.tenant_b = models.Tenant(name="Bistro Beta")
        self.session.add(self.tenant_a)
        self.session.add(self.tenant_b)
        self.session.commit()
        self.session.refresh(self.tenant_a)
        self.session.refresh(self.tenant_b)

        pw_hash = security.get_password_hash("Phase1TestPass!123")
        self.owner_a = models.User(
            email="owner-a@test.local",
            hashed_password=pw_hash,
            role=models.UserRole.owner,
            tenant_id=self.tenant_a.id,
        )
        self.waiter_a = models.User(
            email="waiter-a@test.local",
            hashed_password=pw_hash,
            role=models.UserRole.waiter,
            tenant_id=self.tenant_a.id,
        )
        self.courier_a = models.User(
            email="courier-a@test.local",
            hashed_password=pw_hash,
            role=models.UserRole.courier,
            tenant_id=self.tenant_a.id,
        )
        self.owner_b = models.User(
            email="owner-b@test.local",
            hashed_password=pw_hash,
            role=models.UserRole.owner,
            tenant_id=self.tenant_b.id,
        )
        self.session.add_all([self.owner_a, self.waiter_a, self.courier_a, self.owner_b])
        self.session.commit()
        for u in (self.owner_a, self.waiter_a, self.courier_a, self.owner_b):
            self.session.refresh(u)

        self.table_a = models.Table(
            tenant_id=self.tenant_a.id,
            name="T1",
            token="tok_phase1_t1",
        )
        self.product_a = models.Product(
            tenant_id=self.tenant_a.id,
            name="Paneer Tikka",
            price_cents=1000,
        )
        self.session.add_all([self.table_a, self.product_a])
        self.session.commit()
        self.session.refresh(self.table_a)
        self.session.refresh(self.product_a)

    # ---- SEC-001: Stored HTML/Script Sanitization ----

    def test_contract_template_html_sanitizer_strips_xss_vectors(self) -> None:
        dirty = (
            '<p onclick="alert(1)" style="font-weight:bold;color:expression(alert(1))">'
            'Hello {{worker_name}}</p>'
            '<script>fetch("https://evil.test")</script>'
            '<iframe src="https://evil.test"></iframe>'
            '<a href="javascript:alert(2)" target="_blank">Click</a>'
            '<img src="x" onerror="alert(3)">'
        )
        cleaned = html_sanitize.sanitize_contract_template_html(dirty)
        self.assertIn("Hello {{worker_name}}", cleaned)
        self.assertIn("<strong>" if "<strong>" in cleaned else "<p", cleaned)
        self.assertNotIn("<script", cleaned.lower())
        self.assertNotIn("<iframe", cleaned.lower())
        self.assertNotIn("onclick", cleaned.lower())
        self.assertNotIn("onerror", cleaned.lower())
        self.assertNotIn("javascript:", cleaned.lower())
        self.assertNotIn("expression(", cleaned.lower())

    def test_contract_template_create_update_and_print_sanitize_html(self) -> None:
        headers = _staff_headers(self.owner_a)
        r_create = self.client.post(
            "/staff-contract-templates",
            headers=headers,
            json={
                "template_key": "xss_check",
                "name": "XSS Check Template",
                "body": '<p onload="bad()">Employee {{worker_name}}</p><script>alert(1)</script>',
            },
        )
        self.assertEqual(r_create.status_code, 200, r_create.text)
        tpl = r_create.json()
        self.assertNotIn("<script", tpl["body"].lower())
        self.assertNotIn("onload", tpl["body"].lower())
        self.assertIn("{{worker_name}}", tpl["body"])

        r_patch = self.client.patch(
            f"/staff-contract-templates/{tpl['id']}",
            headers=headers,
            json={
                "body": '<div onmouseover="x()">Signed for {{worker_name}}</div><iframe src="https://evil.local"></iframe>',
            },
        )
        self.assertEqual(r_patch.status_code, 200, r_patch.text)
        self.assertNotIn("<iframe", r_patch.json()["body"].lower())
        self.assertNotIn("onmouseover", r_patch.json()["body"].lower())

        r_contract = self.client.post(
            "/staff-contracts",
            headers=headers,
            json={
                "subject_user_id": self.waiter_a.id,
                "kind": "employee",
                "role_title": "Waiter",
                "template_key": "xss_check",
            },
        )
        self.assertEqual(r_contract.status_code, 200, r_contract.text)
        contract_id = r_contract.json()["id"]

        r_print = self.client.get(f"/staff-contracts/{contract_id}/print", headers=headers)
        self.assertEqual(r_print.status_code, 200, r_print.text)
        self.assertNotIn("<script", r_print.text.lower())
        self.assertNotIn("<iframe", r_print.text.lower())
        self.assertNotIn("onmouseover", r_print.text.lower())
        self.assertIn("default-src 'none'", r_print.headers.get("content-security-policy", ""))
        self.assertEqual(r_print.headers.get("x-content-type-options"), "nosniff")

    # ---- SEC-002: WebSocket Role & Token Version Enforcement ----

    def test_ws_token_and_internal_validate_ws_token_enforce_role_and_revocation(self) -> None:
        waiter_tok = _staff_token(self.waiter_a)
        courier_tok = _staff_token(self.courier_a)

        r_waiter_ws = self.client.get("/ws-token", cookies={"access_token": waiter_tok})
        self.assertEqual(r_waiter_ws.status_code, 200, r_waiter_ws.text)

        r_courier_ws = self.client.get("/ws-token", cookies={"access_token": courier_tok})
        self.assertEqual(r_courier_ws.status_code, 403)

        # Missing internal HMAC header must fail closed
        r_no_sig = self.client.post(
            f"/internal/validate-ws-token?tenant_id={self.tenant_a.id}",
            headers={"Authorization": f"Bearer {waiter_tok}"},
        )
        self.assertEqual(r_no_sig.status_code, 403)

        # Valid bridge HMAC + waiter allowed
        sig_headers = {"X-WS-Bridge-Auth": _ws_bridge_sig()}
        r_ok = self.client.post(
            f"/internal/validate-ws-token?tenant_id={self.tenant_a.id}",
            headers={**sig_headers, "Authorization": f"Bearer {waiter_tok}"},
        )
        self.assertEqual(r_ok.status_code, 200, r_ok.text)
        self.assertTrue(r_ok.json()["valid"])
        self.assertEqual(r_ok.json()["role"], "waiter")

        # Courier blocked even with valid signature
        r_courier = self.client.post(
            f"/internal/validate-ws-token?tenant_id={self.tenant_a.id}",
            headers={**sig_headers, "Authorization": f"Bearer {courier_tok}"},
        )
        self.assertEqual(r_courier.status_code, 403)

        # Wrong tenant blocked
        r_wrong_tenant = self.client.post(
            f"/internal/validate-ws-token?tenant_id={self.tenant_b.id}",
            headers={**sig_headers, "Authorization": f"Bearer {waiter_tok}"},
        )
        self.assertEqual(r_wrong_tenant.status_code, 403)

        # Revoked token_version rejected immediately
        self.waiter_a.token_version = (self.waiter_a.token_version or 0) + 1
        self.session.add(self.waiter_a)
        self.session.commit()
        r_revoked = self.client.post(
            f"/internal/validate-ws-token?tenant_id={self.tenant_a.id}",
            headers={**sig_headers, "Authorization": f"Bearer {waiter_tok}"},
        )
        self.assertEqual(r_revoked.status_code, 401)

    # ---- BUG-005 / SEC-003 & BUG-010: Public Order Immutability After Payment + Revolut Balance ----

    def test_public_order_cannot_cancel_or_modify_after_payment_and_revolut_uses_remaining(self) -> None:
        order = models.Order(
            tenant_id=self.tenant_a.id,
            table_id=self.table_a.id,
            session_id="guest-sess-1",
            status=models.OrderStatus.pending,
            total_cents=2000,
        )
        self.session.add(order)
        self.session.commit()
        self.session.refresh(order)

        item = models.OrderItem(
            order_id=order.id,
            product_id=self.product_a.id,
            product_name=self.product_a.name,
            quantity=2,
            price_cents=1000,
            status=models.OrderItemStatus.pending,
        )
        self.session.add(item)
        self.session.commit()
        self.session.refresh(item)

        self.table_a.active_order_id = order.id
        self.session.add(self.table_a)
        self.session.commit()

        # Partial payment of 1200 cents recorded -> Revolut must only charge remaining 800 cents
        partial_pay = models.OrderPayment(
            tenant_id=self.tenant_a.id,
            order_id=order.id,
            amount_cents=1200,
            payment_method="cash",
            status="completed",
        )
        self.session.add(partial_pay)
        self.session.commit()

        captured_amounts: list[int] = []

        def _fake_revolut(**kwargs):
            captured_amounts.append(kwargs["amount_cents"])
            return {"id": "rev_order_1", "checkout_url": "https://checkout.revolut.test/pay/1"}

        with patch("app.main._revolut_create_order", side_effect=_fake_revolut):
            r_rev = self.client.post(
                f"/orders/{order.id}/create-revolut-order",
                params={"table_token": self.table_a.token},
            )
        self.assertEqual(r_rev.status_code, 200, r_rev.text)
        self.assertEqual(captured_amounts, [800])

        # Once a payment leg is recorded, customer cannot tamper with items or cancel
        r_qty_paid_leg = self.client.put(
            f"/menu/{self.table_a.token}/order/{order.id}/items/{item.id}",
            params={"session_id": "guest-sess-1"},
            json={"quantity": 1},
        )
        self.assertEqual(r_qty_paid_leg.status_code, 400)

        # Mark order fully paid -> item delete, order cancel, and new Revolut order all rejected
        order.paid_at = datetime.now(timezone.utc)
        order.status = models.OrderStatus.paid
        self.session.add(order)
        self.session.commit()

        r_del_item = self.client.delete(
            f"/menu/{self.table_a.token}/order/{order.id}/items/{item.id}",
            params={"session_id": "guest-sess-1"},
        )
        self.assertEqual(r_del_item.status_code, 400)

        r_cancel = self.client.delete(
            f"/menu/{self.table_a.token}/order/{order.id}",
            params={"session_id": "guest-sess-1"},
        )
        self.assertEqual(r_cancel.status_code, 400)

        r_rev_paid = self.client.post(
            f"/orders/{order.id}/create-revolut-order",
            params={"table_token": self.table_a.token},
        )
        self.assertEqual(r_rev_paid.status_code, 400)
