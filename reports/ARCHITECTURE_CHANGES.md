# Satisfecho POS - Architecture Changes Log

This document records architectural, schema, API, and infrastructure changes introduced during stabilization and feature delivery.

## Baseline Reference (Before Changes)
- Multi-service Docker Compose stack (`db`, `redis`, `back`, `ws-bridge`, `front`, `haproxy`).
- Database schema initialized via `SQLModel.metadata.create_all(engine)` followed by custom SQL migration runner (`back/app/migrate.py`).
- No architectural changes applied yet; Phase 1 changes will be logged here as each vertical slice lands.

## Phase 1 - Audit Stabilization & Security Hardening (2026-12-25)
- **Virgin PostgreSQL Enum & Startup Boot (`back/app/pg_enums.py`, `back/app/db.py`):** Added idempotent `ensure_postgres_enum_types()` prior to `SQLModel.metadata.create_all()`, plus pre-migration `DEFAULT TRUE` guard on `platform_activation_settings.event_three_login_days`, enabling clean 180-migration bootstrap from empty PostgreSQL 18 volumes.
- **Line-Ending Hygiene (`.gitattributes`):** Enforced LF (`eol=lf`) for `.sh`, `.sql`, `.py`, `.ts`, `.html`, `.scss`, `.json`, `.yml`, and `back/migrations/*` to stop Windows CRLF container entrypoint failures.
- **Stored HTML Sanitization (`back/app/html_sanitize.py`, `staff_contract_template_routes.py`, `staff_contract_routes.py`, `contract-templates-settings.component.ts`):** Added allowlist HTML sanitizer on template create/update/import/print/preview and CSP/`nosniff` response headers on `/staff-contracts/{id}/print` (`SEC-001`).
- **WebSocket Staff Role & Revocation Check (`back/app/auth_routes.py`, `back/app/main.py`, `ws-bridge/main.py`, `ws-bridge/Dockerfile`):** Restricted `/ws-token` to internal restaurant roles (`owner`, `admin`, `kitchen`, `bartender`, `waiter`, `receptionist`, `accountant`) and added HMAC-authenticated `POST /internal/validate-ws-token` so `ws-bridge` verifies live `token_version` revocation and role suitability (`1008` on revocation/forbidden role, `1013` on transient backend unavailability) (`SEC-002`).
- **Guest Payment & Mutation Guards (`back/app/main.py`):** Added `_assert_public_order_mutable()` across public item delete/quantity/cancel routes (`SEC-003`/`BUG-005`) and remaining-balance / paid guards to `create_revolut_order` (`BUG-010`).
- **WebSocket Client Backoff (`front/src/app/services/api.service.ts`, `menu/menu.component.ts`, `customer-display/customer-display.component.ts`):** Replaced fixed 3s/5s reconnect timers with bounded exponential backoff + jitter and reconnect state resync hooks (`BUG-014`).
- **Frontend Test Harness & Bugfixes (`front/package.json`, `intl-locale.ts`, `waiter-floor-view-preference.service.ts`):** Aligned `jasmine-core@5.13.0` + `@types/jasmine@5.1.15` for `zone.js@0.15.1` compatibility and fixed legacy key cleanup in `waiter-floor-view-preference.service.ts`, fallback language reading in `intl-locale.ts`, and snap test geometry in `table-floor-snap.util.spec.ts` (`BUG-011`).

## Phase 2 - Customer QR Experience & Persisted Call Waiter (2026-12-25)
- **Database Schema & Model (`back/migrations/20261225100000_guest_assistance_requests.sql`, `back/app/models.py`):** Added `guest_assistance_request` table storing category (`call_waiter`, `water`, `assistance`, `bill`, `report_issue`), lifecycle status (`NEW -> ACKNOWLEDGED -> IN_PROGRESS -> RESOLVED` or `CANCELLED`), assigned waiter, session ownership, and transition timestamps.
- **Backend API (`back/app/assistance_routes.py`, `back/app/public_menu_routes.py`, `back/app/main.py`):** Added `POST/GET /menu/{table_token}/assistance`, guest cancel (`/cancel`), legacy `/call-waiter` persistence delegation with `409` duplicate active-category guard, bill-request linking from `request-payment`, Redis `guest_assistance_created` / `guest_assistance_updated` broadcasts, and staff RBAC queue/transition routes (`/assistance-requests/*`).
- **Frontend QR Menu (`front/src/app/menu/menu.component.*`, `front/src/app/services/api.service.ts`, `front/public/i18n/en.json`):** Added search bar, dietary & in-stock filters, localized table greeting and item/order status badges, prominent Call Waiter CTA, dedicated 5-category service request drawer, live status banner, and guest cancellation (`menu-assistance.component.spec.ts`).
