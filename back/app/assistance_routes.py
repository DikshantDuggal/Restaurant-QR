"""Guest assistance & call-waiter request lifecycle routes.

Lifecycle: NEW -> ACKNOWLEDGED -> IN_PROGRESS -> RESOLVED (or CANCELLED).
Supports categories: call_waiter, water, assistance, bill, report_issue.
Strictly tenant- and table-scoped with duplicate active request protection.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from . import models
from .db import get_session
from .permissions import Permission, require_permission
from .rate_limits import (
    admin_user_limit,
    limiter,
    rate_limit_key_table_client,
    rate_limit_key_table_token,
)
from .settings import settings

public_assistance_router = APIRouter()
staff_assistance_router = APIRouter()


class AssistanceCreateBody(BaseModel):
    category: str = Field(default="call_waiter", max_length=32)
    message: str | None = Field(default=None, max_length=500)
    session_id: str | None = Field(default=None, max_length=128)
    customer_name: str | None = Field(default=None, max_length=120)
    order_id: int | None = None


class AssistanceCancelBody(BaseModel):
    session_id: str | None = Field(default=None, max_length=128)


def _normalize_category(raw: str | None) -> str:
    cat = (raw or "call_waiter").strip().lower()
    if cat not in models.GUEST_ASSISTANCE_CATEGORIES:
        allowed = ", ".join(sorted(models.GUEST_ASSISTANCE_CATEGORIES))
        raise HTTPException(
            status_code=400,
            detail=f"Invalid assistance category. Allowed: {allowed}",
        )
    return cat


def _resolve_waiter_for_table(
    session: Session, table: models.Table
) -> tuple[int | None, str | None]:
    waiter_id = table.assigned_waiter_id
    if not waiter_id and table.floor_id:
        floor = session.get(models.Floor, table.floor_id)
        if floor:
            waiter_id = floor.default_waiter_id
    if not waiter_id:
        return None, None
    waiter = session.get(models.User, waiter_id)
    if not waiter or waiter.tenant_id != table.tenant_id:
        return None, None
    return waiter.id, waiter.full_name


def _serialize_assistance(
    req: models.GuestAssistanceRequest,
    *,
    table_name: str | None = None,
    floor_name: str | None = None,
    waiter_name: str | None = None,
    guest_view: bool = False,
    viewer_session_id: str | None = None,
) -> dict[str, Any]:
    is_active = req.status in models.GUEST_ASSISTANCE_ACTIVE_STATUSES
    viewer_sid = (viewer_session_id or "").strip() or None
    if guest_view:
        can_cancel = is_active and (
            req.session_id is None or (viewer_sid is not None and req.session_id == viewer_sid)
        )
        # Never expose staff emails in guest payloads; display first name only.
        safe_waiter = (waiter_name or "").strip().split(" ")[0] if waiter_name else None
    else:
        can_cancel = is_active
        safe_waiter = waiter_name

    payload: dict[str, Any] = {
        "id": req.id,
        "table_id": req.table_id,
        "table_name": table_name,
        "floor_name": floor_name,
        "order_id": req.order_id,
        "category": req.category,
        "status": req.status,
        "message": req.message,
        "customer_name": req.customer_name,
        "assigned_waiter_id": req.assigned_waiter_id,
        "assigned_waiter_name": safe_waiter,
        "created_at": req.created_at.isoformat() if req.created_at else None,
        "acknowledged_at": req.acknowledged_at.isoformat() if req.acknowledged_at else None,
        "in_progress_at": req.in_progress_at.isoformat() if req.in_progress_at else None,
        "resolved_at": req.resolved_at.isoformat() if req.resolved_at else None,
        "cancelled_at": req.cancelled_at.isoformat() if req.cancelled_at else None,
        "updated_at": req.updated_at.isoformat() if req.updated_at else None,
        "can_cancel": can_cancel,
    }
    if not guest_view:
        payload["tenant_id"] = req.tenant_id
        payload["acknowledged_by_user_id"] = req.acknowledged_by_user_id
        payload["resolved_by_user_id"] = req.resolved_by_user_id
    else:
        payload["is_mine"] = bool(viewer_sid and req.session_id == viewer_sid)
    return payload


def _publish_assistance_event(
    event_type: str,
    req: models.GuestAssistanceRequest,
    *,
    table_name: str | None = None,
    floor_name: str | None = None,
    waiter_name: str | None = None,
) -> None:
    from app.main import publish_order_update

    staff_payload = _serialize_assistance(
        req,
        table_name=table_name,
        floor_name=floor_name,
        waiter_name=waiter_name,
        guest_view=False,
    )
    publish_order_update(
        req.tenant_id,
        {
            "type": event_type,
            "request": staff_payload,
            "request_id": req.id,
            "table_id": req.table_id,
            "table_name": table_name,
            "category": req.category,
            "status": req.status,
            "message": req.message,
            "assigned_waiter_id": req.assigned_waiter_id,
            "assigned_waiter_name": waiter_name,
        },
        table_id=req.table_id,
    )


def create_guest_assistance_internal(
    session: Session,
    *,
    table: models.Table,
    category: str = "call_waiter",
    message: str | None = None,
    session_id: str | None = None,
    customer_name: str | None = None,
    order_id: int | None = None,
) -> tuple[models.GuestAssistanceRequest, bool, str | None, str | None, str | None]:
    """Create a persisted guest assistance request or return an existing active same-category row.

    Returns (request, created, table_name, floor_name, waiter_name).
    """
    norm_category = _normalize_category(category)
    clean_msg = (message or "").strip()[:500] or None
    clean_sid = (session_id or "").strip()[:128] or None
    clean_cname = (customer_name or "").strip()[:120] or None

    floor_name: str | None = None
    if table.floor_id:
        floor = session.get(models.Floor, table.floor_id)
        if floor and floor.tenant_id == table.tenant_id:
            floor_name = floor.name

    waiter_id, waiter_name = _resolve_waiter_for_table(session, table)

    existing = session.exec(
        select(models.GuestAssistanceRequest)
        .where(
            models.GuestAssistanceRequest.tenant_id == table.tenant_id,
            models.GuestAssistanceRequest.table_id == table.id,
            models.GuestAssistanceRequest.category == norm_category,
            models.GuestAssistanceRequest.status.in_(list(models.GUEST_ASSISTANCE_ACTIVE_STATUSES)),
        )
        .order_by(models.GuestAssistanceRequest.id.desc())
    ).first()
    if existing is not None:
        return existing, False, table.name, floor_name, waiter_name

    resolved_order_id: int | None = None
    candidate_order_id = order_id or table.active_order_id
    if candidate_order_id:
        order_obj = session.get(models.Order, candidate_order_id)
        if (
            order_obj is not None
            and order_obj.tenant_id == table.tenant_id
            and order_obj.table_id == table.id
        ):
            resolved_order_id = order_obj.id

    now = datetime.now(timezone.utc)
    req = models.GuestAssistanceRequest(
        tenant_id=table.tenant_id,
        table_id=table.id,
        order_id=resolved_order_id,
        session_id=clean_sid,
        category=norm_category,
        status="NEW",
        message=clean_msg,
        customer_name=clean_cname,
        assigned_waiter_id=waiter_id,
        created_at=now,
        updated_at=now,
    )
    session.add(req)
    session.commit()
    session.refresh(req)

    _publish_assistance_event(
        "guest_assistance_created",
        req,
        table_name=table.name,
        floor_name=floor_name,
        waiter_name=waiter_name,
    )
    return req, True, table.name, floor_name, waiter_name


@public_assistance_router.post("/menu/{table_token}/assistance")
@limiter.limit(
    lambda: f"{getattr(settings, 'rate_limit_public_assistance_per_client_minute', 10)}/minute",
    key_func=rate_limit_key_table_client,
)
@limiter.limit(
    lambda: f"{getattr(settings, 'rate_limit_public_assistance_per_table_minute', 20)}/minute",
    key_func=rate_limit_key_table_token,
)
def create_guest_assistance(
    request: Request,
    response: Response,
    table_token: str,
    body: AssistanceCreateBody,
    session: Session = Depends(get_session),
) -> JSONResponse:
    """Create a categorized, persisted assistance request for an active QR table."""
    table = session.exec(
        select(models.Table).where(models.Table.token == table_token)
    ).first()
    if not table:
        raise HTTPException(status_code=404, detail="Table not found")
    if not table.is_active:
        raise HTTPException(status_code=403, detail="Table is not active.")

    req, created, table_name, floor_name, waiter_name = create_guest_assistance_internal(
        session,
        table=table,
        category=body.category,
        message=body.message,
        session_id=body.session_id,
        customer_name=body.customer_name,
        order_id=body.order_id,
    )
    payload = _serialize_assistance(
        req,
        table_name=table_name,
        floor_name=floor_name,
        waiter_name=waiter_name,
        guest_view=True,
        viewer_session_id=body.session_id,
    )
    if not created:
        return JSONResponse(
            status_code=409,
            content={
                "detail": "An active request of this category already exists for this table.",
                "existing_request": payload,
            },
        )
    return JSONResponse(status_code=200, content={"request": payload})


@public_assistance_router.get("/menu/{table_token}/assistance")
@limiter.limit(
    f"{getattr(settings, 'rate_limit_public_menu_per_minute', 30)}/minute"
)
def list_table_assistance_requests(
    request: Request,
    response: Response,
    table_token: str,
    session_id: str | None = Query(default=None),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    """List active and recent assistance requests for a single QR table."""
    table = session.exec(
        select(models.Table).where(models.Table.token == table_token)
    ).first()
    if not table:
        raise HTTPException(status_code=404, detail="Table not found")

    cutoff = datetime.now(timezone.utc) - timedelta(hours=12)
    rows = session.exec(
        select(models.GuestAssistanceRequest)
        .where(
            models.GuestAssistanceRequest.tenant_id == table.tenant_id,
            models.GuestAssistanceRequest.table_id == table.id,
            models.GuestAssistanceRequest.created_at >= cutoff,
        )
        .order_by(models.GuestAssistanceRequest.created_at.desc(), models.GuestAssistanceRequest.id.desc())
    ).all()

    waiter_ids = {r.assigned_waiter_id for r in rows if r.assigned_waiter_id is not None}
    waiter_names: dict[int, str | None] = {}
    if waiter_ids:
        for u in session.exec(select(models.User).where(models.User.id.in_(list(waiter_ids)))).all():
            waiter_names[u.id] = u.full_name

    floor_name = None
    if table.floor_id:
        floor = session.get(models.Floor, table.floor_id)
        if floor and floor.tenant_id == table.tenant_id:
            floor_name = floor.name

    return {
        "requests": [
            _serialize_assistance(
                r,
                table_name=table.name,
                floor_name=floor_name,
                waiter_name=waiter_names.get(r.assigned_waiter_id) if r.assigned_waiter_id else None,
                guest_view=True,
                viewer_session_id=session_id,
            )
            for r in rows
        ]
    }


@public_assistance_router.post("/menu/{table_token}/assistance/{request_id}/cancel")
@limiter.limit(
    lambda: f"{getattr(settings, 'rate_limit_public_assistance_per_client_minute', 10)}/minute",
    key_func=rate_limit_key_table_client,
)
@limiter.limit(
    lambda: f"{getattr(settings, 'rate_limit_public_assistance_per_table_minute', 20)}/minute",
    key_func=rate_limit_key_table_token,
)
def cancel_guest_assistance(
    request: Request,
    response: Response,
    table_token: str,
    request_id: int,
    body: AssistanceCancelBody | None = None,
    session_id: str | None = Query(default=None),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    """Allow guests at the table/session to cancel their own unresolved assistance request."""
    table = session.exec(
        select(models.Table).where(models.Table.token == table_token)
    ).first()
    if not table:
        raise HTTPException(status_code=404, detail="Table not found")

    req = session.get(models.GuestAssistanceRequest, request_id)
    if (
        not req
        or req.tenant_id != table.tenant_id
        or req.table_id != table.id
    ):
        raise HTTPException(status_code=404, detail="Assistance request not found")

    effective_sid = (body.session_id if body and body.session_id else session_id) or None
    effective_sid = effective_sid.strip() if effective_sid else None
    if req.session_id and req.session_id != effective_sid:
        raise HTTPException(
            status_code=403,
            detail="Only the guest session that created this request can cancel it.",
        )

    if req.status not in models.GUEST_ASSISTANCE_ACTIVE_STATUSES:
        raise HTTPException(
            status_code=400,
            detail="Resolved or cancelled requests cannot be cancelled.",
        )

    now = datetime.now(timezone.utc)
    req.status = "CANCELLED"
    req.cancelled_at = now
    req.updated_at = now
    session.add(req)
    session.commit()
    session.refresh(req)

    _, waiter_name = _resolve_waiter_for_table(session, table)
    floor_name = None
    if table.floor_id:
        floor = session.get(models.Floor, table.floor_id)
        if floor and floor.tenant_id == table.tenant_id:
            floor_name = floor.name

    _publish_assistance_event(
        "guest_assistance_updated",
        req,
        table_name=table.name,
        floor_name=floor_name,
        waiter_name=waiter_name,
    )
    return {
        "request": _serialize_assistance(
            req,
            table_name=table.name,
            floor_name=floor_name,
            waiter_name=waiter_name,
            guest_view=True,
            viewer_session_id=effective_sid,
        )
    }


@staff_assistance_router.get("/assistance-requests")
@admin_user_limit()
def list_staff_assistance_requests(
    request: Request,
    response: Response,
    current_user: Annotated[models.User, Depends(require_permission(Permission.ORDER_READ))],
    active_only: bool = Query(default=True),
    status: str | None = Query(default=None),
    table_id: int | None = Query(default=None),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    """List tenant-scoped guest assistance requests (batched joins, zero N+1)."""
    if current_user.tenant_id is None:
        raise HTTPException(status_code=403, detail="Tenant staff only")
    tid = current_user.tenant_id

    stmt = select(models.GuestAssistanceRequest).where(
        models.GuestAssistanceRequest.tenant_id == tid
    )
    if status:
        norm_status = status.strip().upper()
        if norm_status not in models.GUEST_ASSISTANCE_ALL_STATUSES:
            raise HTTPException(status_code=400, detail="Invalid assistance status")
        stmt = stmt.where(models.GuestAssistanceRequest.status == norm_status)
    elif active_only:
        stmt = stmt.where(
            models.GuestAssistanceRequest.status.in_(
                list(models.GUEST_ASSISTANCE_ACTIVE_STATUSES)
            )
        )
    if table_id is not None:
        stmt = stmt.where(models.GuestAssistanceRequest.table_id == table_id)

    rows = session.exec(
        stmt.order_by(
            models.GuestAssistanceRequest.created_at.desc(),
            models.GuestAssistanceRequest.id.desc(),
        )
    ).all()

    table_ids = {r.table_id for r in rows}
    tables_by_id: dict[int, models.Table] = {}
    if table_ids:
        for t in session.exec(
            select(models.Table).where(
                models.Table.tenant_id == tid,
                models.Table.id.in_(list(table_ids)),
            )
        ).all():
            tables_by_id[t.id] = t

    floor_ids = {t.floor_id for t in tables_by_id.values() if t.floor_id is not None}
    floors_by_id: dict[int, models.Floor] = {}
    if floor_ids:
        for fl in session.exec(
            select(models.Floor).where(
                models.Floor.tenant_id == tid,
                models.Floor.id.in_(list(floor_ids)),
            )
        ).all():
            floors_by_id[fl.id] = fl

    user_ids = {r.assigned_waiter_id for r in rows if r.assigned_waiter_id is not None}
    users_by_id: dict[int, models.User] = {}
    if user_ids:
        for u in session.exec(
            select(models.User).where(
                models.User.tenant_id == tid,
                models.User.id.in_(list(user_ids)),
            )
        ).all():
            users_by_id[u.id] = u

    out: list[dict[str, Any]] = []
    for r in rows:
        t = tables_by_id.get(r.table_id)
        fl = floors_by_id.get(t.floor_id) if t and t.floor_id else None
        w = users_by_id.get(r.assigned_waiter_id) if r.assigned_waiter_id else None
        out.append(
            _serialize_assistance(
                r,
                table_name=t.name if t else None,
                floor_name=fl.name if fl else None,
                waiter_name=(w.full_name or w.email) if w else None,
                guest_view=False,
            )
        )
    return {"requests": out}


def _transition_assistance_staff(
    session: Session,
    *,
    request_id: int,
    actor: models.User,
    target_status: str,
    allowed_from: frozenset[str],
) -> dict[str, Any]:
    if actor.tenant_id is None:
        raise HTTPException(status_code=403, detail="Tenant staff only")
    req = session.get(models.GuestAssistanceRequest, request_id)
    if not req or req.tenant_id != actor.tenant_id:
        raise HTTPException(status_code=404, detail="Assistance request not found")

    if req.status not in allowed_from:
        raise HTTPException(
            status_code=400,
            detail=f"Cannot transition assistance request from {req.status} to {target_status}",
        )

    now = datetime.now(timezone.utc)
    req.status = target_status
    req.updated_at = now
    if target_status == "ACKNOWLEDGED":
        req.acknowledged_by_user_id = actor.id
        req.acknowledged_at = req.acknowledged_at or now
    elif target_status == "IN_PROGRESS":
        if req.acknowledged_at is None:
            req.acknowledged_at = now
            req.acknowledged_by_user_id = req.acknowledged_by_user_id or actor.id
        req.in_progress_at = req.in_progress_at or now
    elif target_status == "RESOLVED":
        if req.acknowledged_at is None:
            req.acknowledged_at = now
            req.acknowledged_by_user_id = req.acknowledged_by_user_id or actor.id
        req.resolved_by_user_id = actor.id
        req.resolved_at = now
    elif target_status == "CANCELLED":
        req.cancelled_at = now

    session.add(req)
    session.commit()
    session.refresh(req)

    table = session.get(models.Table, req.table_id)
    floor = session.get(models.Floor, table.floor_id) if table and table.floor_id else None
    waiter = session.get(models.User, req.assigned_waiter_id) if req.assigned_waiter_id else None
    table_name = table.name if table else None
    floor_name = floor.name if floor else None
    waiter_name = (waiter.full_name or waiter.email) if waiter else None

    _publish_assistance_event(
        "guest_assistance_updated",
        req,
        table_name=table_name,
        floor_name=floor_name,
        waiter_name=waiter_name,
    )
    return {
        "request": _serialize_assistance(
            req,
            table_name=table_name,
            floor_name=floor_name,
            waiter_name=waiter_name,
            guest_view=False,
        )
    }


@staff_assistance_router.post("/assistance-requests/{request_id}/acknowledge")
@admin_user_limit()
def acknowledge_assistance_request(
    request: Request,
    response: Response,
    request_id: int,
    current_user: Annotated[models.User, Depends(require_permission(Permission.ORDER_UPDATE_STATUS))],
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    return _transition_assistance_staff(
        session,
        request_id=request_id,
        actor=current_user,
        target_status="ACKNOWLEDGED",
        allowed_from=frozenset({"NEW"}),
    )


@staff_assistance_router.post("/assistance-requests/{request_id}/in-progress")
@admin_user_limit()
def start_assistance_request(
    request: Request,
    response: Response,
    request_id: int,
    current_user: Annotated[models.User, Depends(require_permission(Permission.ORDER_UPDATE_STATUS))],
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    return _transition_assistance_staff(
        session,
        request_id=request_id,
        actor=current_user,
        target_status="IN_PROGRESS",
        allowed_from=frozenset({"NEW", "ACKNOWLEDGED"}),
    )


@staff_assistance_router.post("/assistance-requests/{request_id}/resolve")
@admin_user_limit()
def resolve_assistance_request(
    request: Request,
    response: Response,
    request_id: int,
    current_user: Annotated[models.User, Depends(require_permission(Permission.ORDER_UPDATE_STATUS))],
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    return _transition_assistance_staff(
        session,
        request_id=request_id,
        actor=current_user,
        target_status="RESOLVED",
        allowed_from=frozenset({"NEW", "ACKNOWLEDGED", "IN_PROGRESS"}),
    )


@staff_assistance_router.post("/assistance-requests/{request_id}/cancel")
@admin_user_limit()
def staff_cancel_assistance_request(
    request: Request,
    response: Response,
    request_id: int,
    current_user: Annotated[models.User, Depends(require_permission(Permission.ORDER_UPDATE_STATUS))],
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    return _transition_assistance_staff(
        session,
        request_id=request_id,
        actor=current_user,
        target_status="CANCELLED",
        allowed_from=frozenset({"NEW", "ACKNOWLEDGED", "IN_PROGRESS"}),
    )
