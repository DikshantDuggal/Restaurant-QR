"""Optional India payment integrations: honest Manual UPI QR + Razorpay checkout & verified webhooks."""

from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from typing import Annotated, Any

import requests
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from . import loyalty_service as loyalty_svc
from . import models
from . import order_payment_service as order_pay_svc
from .db import get_session
from .india_payments_service import (
    build_upi_deep_link,
    decrypt_payment_secret,
    verify_razorpay_webhook_signature,
)
from .permissions import Permission, require_permission
from .rate_limits import admin_user_limit, limiter, public_menu_ip_limit
from .settings import settings

logger = logging.getLogger(__name__)

public_india_payments_router = APIRouter()
staff_india_payments_router = APIRouter()

RAZORPAY_ORDERS_URL = "https://api.razorpay.com/v1/orders"


class ManualUpiIntentBody(BaseModel):
    upi_reference: str | None = Field(default=None, max_length=120)
    note: str | None = Field(default=None, max_length=160)


@public_india_payments_router.post("/menu/{table_token}/order/{order_id}/upi-intent")
@limiter.limit(f"{getattr(settings, 'rate_limit_payment_per_minute', 10)}/minute")
def create_manual_upi_intent(
    request: Request,
    response: Response,
    table_token: str,
    order_id: int,
    body: ManualUpiIntentBody | None = None,
    session: Session = Depends(get_session),
) -> JSONResponse:
    """
    Generate an NPCI UPI deep-link URI/QR payload for manual UPI collection.

    CRITICAL: Manual UPI transfers cannot be verified automatically without an external bank/PG
    webhook. This route strictly records status='pending_verification' and auto_confirmed=False
    so staff must inspect the payment proof/app before settling the order in POS.
    """
    from .main import publish_order_update

    table = session.exec(
        select(models.Table).where(models.Table.token == table_token)
    ).first()
    if not table:
        raise HTTPException(status_code=404, detail="Table not found")

    order = session.exec(
        select(models.Order).where(
            models.Order.id == order_id,
            models.Order.tenant_id == table.tenant_id,
            models.Order.table_id == table.id,
            models.Order.deleted_at.is_(None),
        )
    ).first()
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    if order.status == models.OrderStatus.cancelled:
        raise HTTPException(status_code=400, detail="Cannot pay a cancelled order")
    if order.paid_at is not None or order.status == models.OrderStatus.paid:
        raise HTTPException(status_code=400, detail="Order is already paid")

    tenant = session.get(models.Tenant, table.tenant_id)
    if not tenant or not getattr(tenant, "upi_enabled", False) or not (tenant.upi_vpa or "").strip():
        raise HTTPException(status_code=400, detail="Manual UPI collection is not configured")

    recon = order_pay_svc.reconciliation_dict(session, order)
    remaining_cents = int(recon.get("amount_remaining_cents") or 0)
    if remaining_cents <= 0:
        raise HTTPException(status_code=400, detail="Order has no remaining balance")

    currency = (getattr(tenant, "currency_code", None) or "INR").strip().upper()[:3] or "INR"
    payee = (tenant.upi_payee_name or tenant.name or "Restaurant").strip()
    ref = (body.upi_reference if body else None) or f"SAT-{order.id}"
    clean_ref = ref.strip()[:120]
    note_txt = (body.note if body else None) or f"Order #{order.id} ({table.name})"

    upi_uri = build_upi_deep_link(
        vpa=tenant.upi_vpa.strip(),
        payee_name=payee,
        amount_cents=remaining_cents,
        transaction_ref=clean_ref,
        transaction_note=note_txt,
        currency=currency,
    )

    order.upi_status = "pending_verification"
    order.upi_reference = clean_ref
    session.add(order)
    session.commit()

    publish_order_update(
        table.tenant_id,
        {
            "type": "upi_payment_pending",
            "order_id": order.id,
            "table_id": table.id,
            "table_name": table.name,
            "amount_cents": remaining_cents,
            "upi_reference": clean_ref,
        },
        table_id=table.id,
    )

    return JSONResponse(
        status_code=200,
        content={
            "order_id": order.id,
            "provider": "manual_upi",
            "status": "pending_verification",
            "auto_confirmed": False,
            "amount_cents": remaining_cents,
            "currency": currency,
            "upi_vpa": tenant.upi_vpa.strip(),
            "upi_payee_name": payee,
            "upi_reference": clean_ref,
            "upi_uri": upi_uri,
            "message": "Scan with any UPI app to pay. Staff verification in POS is required before marking paid.",
        },
    )


@staff_india_payments_router.post("/orders/{order_id}/razorpay/order")
@admin_user_limit()
def create_razorpay_order_for_pos(
    request: Request,
    response: Response,
    order_id: int,
    current_user: Annotated[models.User, Depends(require_permission(Permission.ORDER_MARK_PAID))],
    session: Session = Depends(get_session),
) -> JSONResponse:
    """Create an optional Razorpay order for the remaining balance on a tenant order."""
    if current_user.tenant_id is None:
        raise HTTPException(status_code=403, detail="Tenant staff only")
    tid = current_user.tenant_id

    order = session.exec(
        select(models.Order).where(
            models.Order.id == order_id,
            models.Order.tenant_id == tid,
            models.Order.deleted_at.is_(None),
        )
    ).first()
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    if order.status == models.OrderStatus.cancelled:
        raise HTTPException(status_code=400, detail="Cannot pay a cancelled order")
    if order.paid_at is not None or order.status == models.OrderStatus.paid:
        raise HTTPException(status_code=400, detail="Order is already paid")

    tenant = session.get(models.Tenant, tid)
    key_id = (getattr(tenant, "razorpay_key_id", None) or "").strip() if tenant else ""
    key_secret = (
        decrypt_payment_secret(getattr(tenant, "razorpay_key_secret_encrypted", None))
        if tenant
        else None
    )
    if not tenant or not getattr(tenant, "razorpay_enabled", False) or not key_id or not key_secret:
        raise HTTPException(status_code=400, detail="Razorpay is not configured for this tenant")

    recon = order_pay_svc.reconciliation_dict(session, order)
    remaining_cents = int(recon.get("amount_remaining_cents") or 0)
    if remaining_cents <= 0:
        raise HTTPException(status_code=400, detail="Order has no remaining balance")

    currency = (getattr(tenant, "currency_code", None) or "INR").strip().upper()[:3] or "INR"
    try:
        resp = requests.post(
            RAZORPAY_ORDERS_URL,
            auth=(key_id, key_secret),
            json={
                "amount": remaining_cents,
                "currency": currency,
                "receipt": f"sat_ord_{order.id}",
                "notes": {"tenant_id": str(tid), "order_id": str(order.id)},
            },
            timeout=10,
        )
        resp.raise_for_status()
        rz_data = resp.json()
    except requests.RequestException as exc:
        logger.warning("Razorpay order creation failed order_id=%s", order.id)
        raise HTTPException(status_code=502, detail="Razorpay request failed") from exc

    rz_order_id = str(rz_data.get("id") or "").strip()
    if not rz_order_id:
        raise HTTPException(status_code=502, detail="Invalid Razorpay order response")

    order.razorpay_order_id = rz_order_id
    session.add(order)
    session.commit()

    return JSONResponse(
        status_code=200,
        content={
            "provider": "razorpay",
            "order_id": order.id,
            "key_id": key_id,
            "razorpay_order_id": rz_order_id,
            "amount_paise": remaining_cents,
            "currency": currency,
        },
    )


@public_india_payments_router.post("/public/webhooks/razorpay/{tenant_id}")
@limiter.limit(public_menu_ip_limit)
async def razorpay_payment_webhook(
    request: Request,
    response: Response,
    tenant_id: int,
    session: Session = Depends(get_session),
) -> JSONResponse:
    """
    Signed Razorpay webhook with strict HMAC verification and duplicate-event idempotency.
    """
    from .main import publish_order_update

    raw_body = await request.body()
    sig = request.headers.get("X-Razorpay-Signature")

    tenant = session.get(models.Tenant, tenant_id)
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    wh_secret = decrypt_payment_secret(getattr(tenant, "razorpay_webhook_secret_encrypted", None))
    if not wh_secret:
        raise HTTPException(status_code=400, detail="Razorpay webhook secret not configured")

    if not verify_razorpay_webhook_signature(
        payload_bytes=raw_body,
        signature_header=sig,
        webhook_secret=wh_secret,
    ):
        raise HTTPException(status_code=401, detail="Invalid webhook signature")

    try:
        payload: dict[str, Any] = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail="Invalid JSON webhook body") from exc

    event_name = str(payload.get("event") or "").strip().lower()
    pay_entity = (
        payload.get("payload", {}).get("payment", {}).get("entity", {})
        if isinstance(payload.get("payload"), dict)
        else {}
    )
    payment_id = str(pay_entity.get("id") or "").strip()
    event_id = (
        str(request.headers.get("X-Razorpay-Event-Id") or "").strip()
        or f"{event_name}:{payment_id}"
    )[:160]
    if not event_id or event_id == ":":
        raise HTTPException(status_code=400, detail="Missing webhook event identifier")

    rz_order_id = str(pay_entity.get("order_id") or "").strip() or None
    notes = pay_entity.get("notes") if isinstance(pay_entity.get("notes"), dict) else {}
    order_id_raw = notes.get("order_id")
    order: models.Order | None = None
    if order_id_raw and str(order_id_raw).isdigit():
        order = session.exec(
            select(models.Order).where(
                models.Order.id == int(order_id_raw),
                models.Order.tenant_id == tenant_id,
                models.Order.deleted_at.is_(None),
            )
        ).first()
    elif rz_order_id:
        order = session.exec(
            select(models.Order).where(
                models.Order.razorpay_order_id == rz_order_id,
                models.Order.tenant_id == tenant_id,
                models.Order.deleted_at.is_(None),
            )
        ).first()

    # Duplicate webhook protection via database UNIQUE(provider, event_id)
    try:
        evt_row = models.PaymentWebhookEvent(
            tenant_id=tenant_id,
            provider="razorpay",
            event_id=event_id,
            order_id=order.id if order else None,
        )
        session.add(evt_row)
        session.flush()
    except IntegrityError:
        session.rollback()
        return JSONResponse(status_code=200, content={"status": "ok", "duplicate": True})

    if event_name not in ("payment.captured", "order.paid"):
        session.commit()
        return JSONResponse(status_code=200, content={"status": "ignored", "event": event_name})

    if not order:
        session.commit()
        return JSONResponse(status_code=200, content={"status": "ignored", "reason": "order_not_found"})

    if order.status == models.OrderStatus.cancelled:
        session.commit()
        return JSONResponse(status_code=200, content={"status": "ignored", "reason": "order_cancelled"})

    if order.paid_at is not None or order.status == models.OrderStatus.paid:
        session.commit()
        return JSONResponse(status_code=200, content={"status": "ok", "duplicate": True, "order_id": order.id})

    amount_paise = int(pay_entity.get("amount") or 0)
    recon = order_pay_svc.reconciliation_dict(session, order)
    remaining = int(recon.get("amount_remaining_cents") or 0)
    apply_cents = min(amount_paise, remaining) if remaining > 0 else 0
    if apply_cents <= 0:
        session.commit()
        return JSONResponse(status_code=200, content={"status": "ok", "order_id": order.id})

    method = "upi" if str(pay_entity.get("method") or "").lower() == "upi" else "razorpay"
    order.razorpay_payment_id = payment_id or order.razorpay_payment_id
    if rz_order_id and not order.razorpay_order_id:
        order.razorpay_order_id = rz_order_id
    session.add(order)

    payment_row, recon_after = order_pay_svc.record_payment(
        session,
        order=order,
        amount_cents=apply_cents,
        payment_method=method,
        paid_by_user_id=None,
        note=f"Razorpay {payment_id}",
        settle_if_covered=True,
    )
    if payment_id:
        payment_row.external_reference = payment_id
        session.add(payment_row)
        session.commit()

    if order.paid_at:
        try:
            session.refresh(order)
            if loyalty_svc.award_on_order_paid(session, order):
                session.commit()
        except Exception:
            logger.exception("loyalty award failed after razorpay webhook order_id=%s", order.id)

        table = session.get(models.Table, order.table_id) if order.table_id else None
        publish_order_update(
            tenant_id,
            {
                "type": "order_paid",
                "order_id": order.id,
                "table_name": table.name if table else "Unknown",
                "payment_method": method,
            },
            table_id=order.table_id,
        )

    return JSONResponse(
        status_code=200,
        content={
            "status": "paid" if order.paid_at else "partial",
            "order_id": order.id,
            "duplicate": False,
            "amount_remaining_cents": recon_after.get("amount_remaining_cents"),
        },
    )
