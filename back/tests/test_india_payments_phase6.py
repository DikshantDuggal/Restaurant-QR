"""Phase 6 backend tests: India Manual UPI QR honesty, Razorpay order/webhook HMAC & duplicate webhook idempotency."""

from __future__ import annotations

import hashlib
import hmac
import json
import uuid
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, delete, select

from app import models, security
from app.db import engine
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
def india_pay_env():
    sfx = uuid.uuid4().hex[:8]
    tid = None
    try:
        with Session(engine) as s:
            t = models.Tenant(
                name=f"SpiceVilla {sfx}",
                slug=f"spice-{sfx}",
                currency_code="INR",
            )
            s.add(t)
            s.commit()
            s.refresh(t)
            tid = t.id

            owner = models.User(
                email=f"in-owner-{sfx}@test.local",
                hashed_password=security.get_password_hash("Pass123!"),
                full_name="Owner IN",
                role=models.UserRole.owner,
                tenant_id=t.id,
            )
            tbl = models.Table(
                tenant_id=t.id,
                name="Table 9",
                token=f"tin-{sfx}",
                is_active=True,
                order_pin="9999",
            )
            prod = models.Product(
                tenant_id=t.id,
                name="Thali",
                price_cents=1500,
                category="Main Course",
            )
            s.add_all([owner, tbl, prod])
            s.commit()
            for obj in (owner, tbl, prod):
                s.refresh(obj)

            order = models.Order(
                tenant_id=t.id,
                table_id=tbl.id,
                status=models.OrderStatus.preparing,
                order_channel=models.OrderChannel.table,
                total_cents=1500,
            )
            s.add(order)
            s.commit()
            s.refresh(order)

            oi = models.OrderItem(
                order_id=order.id,
                product_id=prod.id,
                product_name="Thali",
                quantity=1,
                price_cents=1500,
                status=models.OrderItemStatus.preparing,
            )
            s.add(oi)
            s.commit()

            yield {
                "tenant_id": t.id,
                "owner": _auth(owner),
                "table_token": tbl.token,
                "order_id": order.id,
            }
    finally:
        if tid is not None:
            with Session(engine) as cs:
                order_ids = list(
                    cs.exec(select(models.Order.id).where(models.Order.tenant_id == tid)).all()
                )
                cs.exec(delete(models.PaymentWebhookEvent).where(models.PaymentWebhookEvent.tenant_id == tid))
                if order_ids:
                    cs.exec(delete(models.OrderPaymentItem).where(models.OrderPaymentItem.tenant_id == tid))
                    cs.exec(delete(models.OrderPayment).where(models.OrderPayment.tenant_id == tid))
                    cs.exec(delete(models.OrderItem).where(models.OrderItem.order_id.in_(order_ids)))
                cs.exec(delete(models.OrderChangeEvent).where(models.OrderChangeEvent.tenant_id == tid))
                for model in (models.Order, models.Product, models.Table, models.User, models.Tenant):
                    if hasattr(model, "tenant_id"):
                        cs.exec(delete(model).where(model.tenant_id == tid))
                    else:
                        cs.exec(delete(model).where(model.id == tid))
                cs.commit()


def test_settings_masking_and_honest_manual_upi_qr(india_pay_env):
    cli = TestClient(app)
    hdr = india_pay_env["owner"]
    oid = india_pay_env["order_id"]

    # Invalid VPA rejected
    r_bad = cli.put(
        "/tenant/settings",
        json={"upi_enabled": True, "upi_vpa": "not_a_vpa"},
        headers=hdr,
    )
    assert r_bad.status_code == 400

    # Save valid UPI + Razorpay secrets (secrets must never leak back in GET)
    r_ok = cli.put(
        "/tenant/settings",
        json={
            "upi_enabled": True,
            "upi_vpa": "spicevilla@okicici",
            "upi_payee_name": "Spice Villa",
            "razorpay_enabled": True,
            "razorpay_key_id": "rzp_test_12345",
            "razorpay_key_secret": "rzp_secret_very_confidential",
            "razorpay_webhook_secret": "rzp_wh_secret_987",
        },
        headers=hdr,
    )
    assert r_ok.status_code == 200, r_ok.text
    settings_json = cli.get("/tenant/settings", headers=hdr).json()
    assert settings_json["upi_enabled"] is True
    assert settings_json["upi_vpa"] == "spicevilla@okicici"
    assert settings_json["razorpay_key_secret_set"] is True
    assert settings_json["razorpay_webhook_secret_set"] is True
    assert "rzp_secret_very_confidential" not in json.dumps(settings_json)
    assert "rzp_wh_secret_987" not in json.dumps(settings_json)

    # Manual UPI intent creates pending_verification and NEVER marks order paid automatically
    r_upi = cli.post(
        f"/menu/{india_pay_env['table_token']}/order/{oid}/upi-intent",
        json={"upi_reference": "UTR-998877"},
    )
    assert r_upi.status_code == 200, r_upi.text
    body = r_upi.json()
    assert body["provider"] == "manual_upi"
    assert body["status"] == "pending_verification"
    assert body["auto_confirmed"] is False
    assert "upi://pay?pa=spicevilla@okicici" in body["upi_uri"]
    assert "am=15.00" in body["upi_uri"]

    with Session(engine) as s:
        ord_row = s.get(models.Order, oid)
        assert ord_row.paid_at is None
        assert ord_row.status != models.OrderStatus.paid
        assert ord_row.upi_status == "pending_verification"
        assert ord_row.upi_reference == "UTR-998877"


def test_razorpay_order_webhook_signature_and_duplicate_idempotency(india_pay_env):
    cli = TestClient(app)
    hdr = india_pay_env["owner"]
    tid = india_pay_env["tenant_id"]
    oid = india_pay_env["order_id"]
    wh_secret = "whsec_test_india_99"

    assert (
        cli.put(
            "/tenant/settings",
            json={
                "razorpay_enabled": True,
                "razorpay_key_id": "rzp_test_key",
                "razorpay_key_secret": "rzp_secret_key",
                "razorpay_webhook_secret": wh_secret,
            },
            headers=hdr,
        ).status_code
        == 200
    )

    mock_resp = MagicMock()
    mock_resp.json.return_value = {"id": "order_RzpTest001", "amount": 1500, "currency": "INR"}
    mock_resp.raise_for_status.return_value = None
    with patch("app.india_payments_routes.requests.post", return_value=mock_resp):
        r_rzp = cli.post(f"/orders/{oid}/razorpay/order", headers=hdr)
    assert r_rzp.status_code == 200, r_rzp.text
    assert r_rzp.json()["razorpay_order_id"] == "order_RzpTest001"

    wh_body = json.dumps({
        "event": "payment.captured",
        "payload": {
            "payment": {
                "entity": {
                    "id": "pay_RzpCapture001",
                    "order_id": "order_RzpTest001",
                    "amount": 1500,
                    "currency": "INR",
                    "method": "upi",
                    "notes": {"order_id": str(oid)},
                }
            }
        },
    }).encode("utf-8")

    # Reject invalid HMAC signature
    r_bad_sig = cli.post(
        f"/public/webhooks/razorpay/{tid}",
        content=wh_body,
        headers={
            "X-Razorpay-Signature": "deadbeef",
            "X-Razorpay-Event-Id": "evt_1001",
        },
    )
    assert r_bad_sig.status_code == 401

    valid_sig = hmac.new(wh_secret.encode("utf-8"), wh_body, hashlib.sha256).hexdigest()

    # Valid webhook marks order paid once
    r_ok = cli.post(
        f"/public/webhooks/razorpay/{tid}",
        content=wh_body,
        headers={
            "X-Razorpay-Signature": valid_sig,
            "X-Razorpay-Event-Id": "evt_1001",
        },
    )
    assert r_ok.status_code == 200, r_ok.text
    assert r_ok.json()["status"] == "paid"
    assert r_ok.json()["duplicate"] is False

    # Replay same webhook event id -> duplicate protection prevents double payment
    r_dup = cli.post(
        f"/public/webhooks/razorpay/{tid}",
        content=wh_body,
        headers={
            "X-Razorpay-Signature": valid_sig,
            "X-Razorpay-Event-Id": "evt_1001",
        },
    )
    assert r_dup.status_code == 200
    assert r_dup.json()["duplicate"] is True

    with Session(engine) as s:
        payments = s.exec(
            select(models.OrderPayment).where(models.OrderPayment.order_id == oid)
        ).all()
        assert len(payments) == 1
        assert payments[0].amount_cents == 1500
        assert payments[0].payment_method == "upi"
        assert payments[0].external_reference == "pay_RzpCapture001"
