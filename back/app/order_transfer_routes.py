"""Atomic table-transfer route for moving an active dine-in order to another table."""

from __future__ import annotations

import secrets
from datetime import datetime, timezone
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from . import models
from . import order_audit as order_audit_svc
from . import table_cart as table_cart_svc
from . import tenant_activity as tenant_activity_svc
from .db import get_session
from .permissions import Permission, require_permission
from .rate_limits import admin_user_limit

router = APIRouter()


class TransferTableBody(BaseModel):
    target_table_id: int
    move_active_assistance: bool = True
    reason: str | None = Field(default=None, max_length=250)


@router.post("/orders/{order_id}/transfer-table")
@admin_user_limit()
def transfer_order_table(
    request: Request,
    response: Response,
    order_id: int,
    body: TransferTableBody,
    current_user: Annotated[models.User, Depends(require_permission(Permission.ORDER_UPDATE_STATUS))],
    session: Session = Depends(get_session),
) -> JSONResponse:
    """
    Atomically move an unpaid active dine-in order to another table in the same tenant.

    Row-locks the order and involved tables in sorted ID order to prevent concurrent races,
    rejects occupied/conflicting target tables with 409, transfers seated reservations and
    active assistance requests, updates audit logs, and notifies staff/guest WebSockets.
    """
    from .main import get_redis, publish_order_update

    if current_user.tenant_id is None:
        raise HTTPException(status_code=403, detail="Tenant staff only")
    tid = current_user.tenant_id

    order = session.exec(
        select(models.Order)
        .where(
            models.Order.id == order_id,
            models.Order.tenant_id == tid,
            models.Order.deleted_at.is_(None),
        )
        .with_for_update()
    ).first()
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")

    if order.order_channel != models.OrderChannel.table or order.table_id is None:
        raise HTTPException(status_code=400, detail="Only dine-in table orders can be transferred")
    if order.status == models.OrderStatus.cancelled:
        raise HTTPException(status_code=400, detail="Cancelled orders cannot be transferred")
    if order.status == models.OrderStatus.paid or order.paid_at is not None:
        raise HTTPException(status_code=400, detail="Paid orders cannot be transferred")

    source_table_id = order.table_id
    target_table_id = body.target_table_id
    if target_table_id == source_table_id:
        raise HTTPException(status_code=400, detail="Order is already on that table")

    lock_ids = sorted({source_table_id, target_table_id})
    locked_tables = session.exec(
        select(models.Table)
        .where(
            models.Table.tenant_id == tid,
            models.Table.id.in_(lock_ids),
        )
        .order_by(models.Table.id.asc())
        .with_for_update()
    ).all()
    tables_by_id = {t.id: t for t in locked_tables if t.id is not None}

    source_table = tables_by_id.get(source_table_id)
    target_table = tables_by_id.get(target_table_id)
    if not target_table:
        raise HTTPException(status_code=404, detail="Target table not found")

    # Reject target tables with a conflicting live unpaid order.
    conflicting_orders = session.exec(
        select(models.Order).where(
            models.Order.tenant_id == tid,
            models.Order.deleted_at.is_(None),
            models.Order.paid_at.is_(None),
            models.Order.status.not_in([models.OrderStatus.cancelled, models.OrderStatus.paid]),
            models.Order.id != order.id,
            models.Order.table_id == target_table_id,
        )
    ).all()
    if conflicting_orders or (
        target_table.active_order_id is not None and target_table.active_order_id != order.id
    ):
        blocking_id = (
            conflicting_orders[0].id
            if conflicting_orders
            else target_table.active_order_id
        )
        raise HTTPException(
            status_code=409,
            detail=f"Target table '{target_table.name}' already has active order #{blocking_id}",
        )

    seated_src_reservations = session.exec(
        select(models.Reservation).where(
            models.Reservation.tenant_id == tid,
            models.Reservation.table_id == source_table_id,
            models.Reservation.status == models.ReservationStatus.seated,
        )
    ).all()
    seated_target_reservations = session.exec(
        select(models.Reservation).where(
            models.Reservation.tenant_id == tid,
            models.Reservation.table_id == target_table_id,
            models.Reservation.status == models.ReservationStatus.seated,
        )
    ).all()
    if seated_src_reservations and seated_target_reservations:
        raise HTTPException(
            status_code=409,
            detail=f"Target table '{target_table.name}' already has a seated reservation",
        )

    now = datetime.now(timezone.utc)
    order.table_id = target_table_id
    session.add(order)

    remaining_src_order = session.exec(
        select(models.Order)
        .where(
            models.Order.tenant_id == tid,
            models.Order.table_id == source_table_id,
            models.Order.id != order.id,
            models.Order.deleted_at.is_(None),
            models.Order.paid_at.is_(None),
            models.Order.status.not_in([models.OrderStatus.cancelled, models.OrderStatus.paid]),
        )
        .order_by(models.Order.id.desc())
    ).first()

    source_freed = False
    inherited_pin: str | None = None
    if source_table is not None:
        inherited_pin = source_table.order_pin
        if remaining_src_order is not None:
            if source_table.active_order_id == order.id:
                source_table.active_order_id = remaining_src_order.id
                session.add(source_table)
        else:
            source_table.active_order_id = None
            source_table.is_active = False
            source_table.order_pin = None
            source_table.activated_at = None
            source_freed = True
            session.add(source_table)

    target_table.is_active = True
    target_table.active_order_id = order.id
    if not target_table.order_pin:
        target_table.order_pin = (
            inherited_pin if source_freed and inherited_pin else str(secrets.randbelow(9000) + 1000)
        )
    if target_table.activated_at is None:
        target_table.activated_at = now
    session.add(target_table)

    moved_reservations = 0
    if seated_src_reservations and source_freed and not seated_target_reservations:
        for res in seated_src_reservations:
            res.table_id = target_table_id
            session.add(res)
            moved_reservations += 1

    moved_assistance = 0
    if body.move_active_assistance:
        active_reqs = session.exec(
            select(models.GuestAssistanceRequest).where(
                models.GuestAssistanceRequest.tenant_id == tid,
                models.GuestAssistanceRequest.table_id == source_table_id,
                models.GuestAssistanceRequest.status.in_(
                    list(models.GUEST_ASSISTANCE_ACTIVE_STATUSES)
                ),
            )
        ).all()
        for req in active_reqs:
            if req.order_id == order.id or source_freed:
                req.table_id = target_table_id
                req.updated_at = now
                if not req.assigned_waiter_id and target_table.assigned_waiter_id:
                    req.assigned_waiter_id = target_table.assigned_waiter_id
                session.add(req)
                moved_assistance += 1

    clean_reason = (body.reason or "").strip()[:250] or None
    source_name = source_table.name if source_table else f"#{source_table_id}"
    payload: dict[str, Any] = {
        "order_id": order.id,
        "from_table_id": source_table_id,
        "from_table_name": source_name,
        "to_table_id": target_table_id,
        "to_table_name": target_table.name,
        "source_freed": source_freed,
        "moved_reservations": moved_reservations,
        "moved_assistance_requests": moved_assistance,
    }
    if clean_reason:
        payload["reason"] = clean_reason

    order_audit_svc.record_order_change(
        session,
        tenant_id=tid,
        order_id=order.id,
        actor_user_id=current_user.id,
        action=order_audit_svc.ACTION_TRANSFER_TABLE,
        summary=f"Transferred order #{order.id} from {source_name} to {target_table.name}",
        payload=payload,
    )
    tenant_activity_svc.record_activity(
        session,
        tenant_id=tid,
        actor_user_id=current_user.id,
        action=tenant_activity_svc.ACTION_TABLE_TRANSFER,
        summary=f"Transferred order #{order.id}: {source_name} -> {target_table.name}",
        payload=payload,
    )

    session.commit()
    session.refresh(order)

    if source_freed:
        table_cart_svc.clear_cart(get_redis(), source_table_id)

    ws_payload = {
        "type": "table_transferred",
        **payload,
    }
    publish_order_update(tenant_id=tid, order_data=ws_payload)
    publish_order_update(tenant_id=tid, order_data=ws_payload, table_id=source_table_id)
    publish_order_update(tenant_id=tid, order_data=ws_payload, table_id=target_table_id)

    return JSONResponse(status_code=200, content=payload)
