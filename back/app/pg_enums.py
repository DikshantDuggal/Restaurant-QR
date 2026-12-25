"""Ensure PostgreSQL native ENUM types referenced with create_type=False exist before metadata.create_all()."""

from __future__ import annotations

import logging
from sqlalchemy import Engine, text

logger = logging.getLogger(__name__)

_ENUM_DEFINITIONS: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "user_role",
        (
            "owner",
            "admin",
            "kitchen",
            "bartender",
            "waiter",
            "receptionist",
            "accountant",
            "courier",
            "provider",
            "platform_operator",
        ),
    ),
    ("staff_contract_kind", ("employee", "freelancer")),
    (
        "staff_contract_status",
        ("draft", "pending_signature", "active", "expired", "superseded"),
    ),
    ("staff_contract_payment_structure", ("payroll", "invoice")),
)


def ensure_postgres_enum_types(engine: Engine) -> None:
    """Create missing native PostgreSQL ENUMs before SQLModel.metadata.create_all runs."""
    if engine.dialect.name != "postgresql":
        return

    with engine.begin() as conn:
        for enum_name, values in _ENUM_DEFINITIONS:
            quoted_vals = ", ".join(f"'{v}'" for v in values)
            conn.execute(
                text(
                    f"""
                    DO $$ BEGIN
                        CREATE TYPE {enum_name} AS ENUM ({quoted_vals});
                    EXCEPTION
                        WHEN duplicate_object THEN null;
                    END $$;
                    """
                )
            )
            for val in values:
                conn.execute(
                    text(
                        f"ALTER TYPE {enum_name} ADD VALUE IF NOT EXISTS '{val}'"
                    )
                )
    logger.debug("Verified PostgreSQL native ENUM types before create_all()")
