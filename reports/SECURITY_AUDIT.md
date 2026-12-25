# Satisfecho POS - Security Audit Report

**Audit Scope:** Static inspection of authentication, RBAC, multi-tenancy, WebSockets, uploads, payment webhooks, BYOD custom domain checks, OAuth callbacks, HTML rendering, and secret hygiene across `back/app/`, `ws-bridge/`, `front/src/`, and CI/Docker config.
**Responsible Disclosure Note:** This document describes defensive findings and remediation requirements without exploit payloads.

---

## 1. Executive Summary

Satisfecho POS already implements a strong security foundation (`SECURITY-REVIEW.md`, `0114-security-program.md`): bcrypt password hashing (`security.py`), `token_version` invalidation on password change, refresh-token family rotation (`RefreshTokenFamily`), OTP + hashed recovery codes, WebAuthn passkey ceremonies, encrypted storage for sensitive third-party secrets (`delivery_credentials`, `whatsapp_credentials`, `social_credentials`), SVG allowlist sanitization (`svg_sanitize.py`), SSRF-hardened BYOD custom domain verification (`tenant_custom_domain.py`), strict production secret validation (`settings.py`, `ws-bridge/secret_key.py`), and Stripe/Revolut webhook signature verification (`guest_payment_webhooks.py`).

However, the audit identified **two High-severity** and **four Medium-severity** security issues that should be resolved and regression-tested.

---

## 2. Security Findings Register

### SEC-001 (HIGH) - Stored HTML/Script Injection Risk in Staff Contract Templates - FIXED (VERIFIED)
- **Locations:** `back/app/staff_contract_template_routes.py`, `back/app/staff_contract_routes.py`, `back/app/html_sanitize.py`, `front/src/app/settings/contract-templates-settings.component.ts`
- **Observation:** Placeholder values were HTML-escaped via `html.escape()` in `merge_placeholders()`, **but** the underlying template `body` stored via `POST/PATCH /staff-contract-templates` was not sanitized. Both `GET /staff-contracts/{id}/print` (`HTMLResponse`) and the frontend template preview rendered raw template HTML directly on the POS origin.
- **Remediation Applied:** Created `back/app/html_sanitize.py` (`sanitize_contract_template_html`), enforced sanitization on template create/preset-import/update/print, added `Content-Security-Policy` and `X-Content-Type-Options: nosniff` headers on `/staff-contracts/{id}/print`, and sanitized preview HTML in `ContractTemplatesSettingsComponent`. Verified via `test_security_phase1_hardening.py`.

### SEC-002 (HIGH) - Missing Role Restriction & `token_version` Verification on Staff WebSocket Subscriptions - FIXED (VERIFIED)
- **Location:** `ws-bridge/main.py`, `back/app/auth_routes.py`, `back/app/main.py`
- **Observation:** `ws-bridge` previously verified JWT signature and `tenant_id` match against `/ws/tenant/{tenant_id}`, without checking live `token_version` revocation or excluding external/non-floor roles (`courier`, `provider`, `platform_operator`).
- **Remediation Applied:** Restricted `GET /ws-token` to internal restaurant tenant roles (`owner`, `admin`, `kitchen`, `bartender`, `waiter`, `receptionist`, `accountant`), added HMAC-authenticated `POST /internal/validate-ws-token` verifying active user `token_version` and role, and updated `ws-bridge` (`validate_jwt_token` + `validate_tenant_ws_with_backend`, closing `1008` on revocation/unauthorized role and `1013` on transient backend outage). Verified via `test_ws_auth.py` and `test_security_phase1_hardening.py`.

### SEC-003 (MEDIUM) - Public Customer Order Cancellation/Edit Missing Paid-Order Guard - FIXED (VERIFIED)
- **Location:** `back/app/main.py` (`remove_order_item`, `update_order_item_quantity`, `cancel_order`)
- **Observation:** Public routes verified `table_token` + `order.session_id` and blocked item statuses (`preparing`, `ready`, `delivered`), but did not reject mutations when `order.paid_at is not None`, `order.status == OrderStatus.paid`, or active payments existed.
- **Remediation Applied:** Added `_assert_public_order_mutable()` guarding all three public order mutation endpoints and verified via `test_security_phase1_hardening.py`.

### SEC-004 (MEDIUM) - Sensitive Payment Credentials Stored Plaintext in `Tenant` Columns & In-Memory Logging Hygiene
- **Locations:** `back/app/models.py` (`Tenant.stripe_secret_key`, `stripe_webhook_secret`, `revolut_merchant_secret`, `revolut_webhook_secret`, `fiscal_aeat_api_secret`, `tse_api_secret`)
- **Observation:** Delivery/WhatsApp/Social integrations encrypt provider tokens at rest using Fernet (`delivery_credentials.py`, `whatsapp_credentials.py`, `social_credentials.py`), whereas `Tenant.stripe_secret_key`, `revolut_*_secret`, `fiscal_aeat_api_secret`, and `tse_api_secret` are stored unencrypted as plain columns in Postgres (though properly redacted in `tenant_lifecycle.py` GDPR export and masked in `tenant_settings_routes.py`).
- **Remediation:** Preserve backward compatibility for existing plaintext rows while supporting encrypted-at-rest storage (same key-derivation pattern as `whatsapp_credentials.py`) for new writes/keys, including any new UPI/Razorpay gateway secrets, and ensure audit/backup docs warn that DB backups hold sensitive keys unless encrypted.

### SEC-005 (MEDIUM) - Multi-Tenant Verification Gap at Baseline Due to DB Schema Boot Crash
- **Observation:** Although existing isolation tests (`test_security_tenant_idor_orders.py`, `test_security_po_supplier_tenant_scope.py`, `test_session_isolation.py`, `test_payment_security.py`) exist in `back/tests/`, **none of them could pass at baseline** because `create_db_and_tables()` failed before migrations created schema tables. Moreover, no cross-tenant isolation tests exist yet for the planned Guest Assistance / Call Waiter entity, Table Transfer endpoint, or Inventory Order Deduction concurrency.
- **Remediation:** Fix virgin DB startup (`BUG-001`), run the entire `990`-test suite, and add dedicated cross-tenant IDOR, RBAC boundary (waiter vs admin), public token leakage, and WebSocket authorization tests for all new and existing routes.

### SEC-006 (LOW) - `Customer` Refresh/Rate-Limit & Public Endpoint Validation Consistency
- **Locations:** `back/app/customer_routes.py`, `back/app/public_menu_routes.py`, `back/app/reports_routes.py`
- **Observation:** Customer routes enforce email normalization and SlowAPI rate limits, and `public_menu_routes.py` validates `table_token`. When implementing Guest Assistance requests and UPI checkout intents, public routes must rate-limit by IP + table token, prevent mass enumeration of assistance requests across tables/sessions, and validate allowed URL/UPI VPA formats strictly.

---

## 3. Verified Security Controls (Working by Inspection)
- **SQL Injection:** Backend queries use SQLModel/SQLAlchemy parameterized `select().where(...)` builders; zero raw `f"SELECT ..."` string interpolation found in request handlers. Migration runner uses controlled internal SQL files.
- **SSRF:** `back/app/tenant_custom_domain.py` validates hostnames against reserved suffixes, resolves IPs via `socket.getaddrinfo`, rejects literal IPs, and blocks private/loopback/CGNAT (`100.64.0.0/10`) and cloud metadata (`169.254.0.0/16`) ranges via `is_public_ip()`.
- **Command Injection:** Zero `subprocess` shell=True, `eval()`, `exec()`, `pickle.loads()`, or `yaml.load()` calls in `back/app/` request paths.
- **Uploads:** `main.py` checks file byte magic/content-type for product/logo/header uploads, sanitizes SVGs via allowlist in `svg_sanitize.py`, restricts PDF magic bytes (`%PDF`) for contracts, and uses `resolve().is_relative_to(uploads_root)` path traversal guards in `staff_contract_routes.py` and `main.py`.
- **Secrets in Repo:** `.gitignore` ignores `.env`, `config.env`, `.secrets`, and `scripts/test-pre-commit-secrets.sh` / CI `.github/workflows/security-audit.yml` enforce secret hygiene.
