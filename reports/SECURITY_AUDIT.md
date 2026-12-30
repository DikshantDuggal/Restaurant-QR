# Satisfecho POS - Security Audit Report

**Audit Scope:** Static & runtime defensive verification of authentication, RBAC, multi-tenancy, WebSockets, uploads, payment webhooks, BYOD custom domain checks, OAuth callbacks, HTML rendering, per-table rate limiting, and secret encryption across `back/app/`, `ws-bridge/`, `front/src/`, and CI/Docker config.
**Responsible Disclosure Note:** This document describes defensive findings and verification outcomes without exploit payloads.

---

## 1. Executive Summary

Satisfecho POS enforces bcrypt password hashing (`security.py`), `token_version` invalidation on password change, refresh-token family rotation (`RefreshTokenFamily`), OTP + hashed recovery codes, WebAuthn passkeys, Fernet encryption across third-party integration credentials (`delivery_credentials`, `whatsapp_credentials`, `social_credentials`, and tenant payment/fiscal secrets), SVG allowlist sanitization (`svg_sanitize.py`), SSRF-hardened BYOD custom domain verification (`tenant_custom_domain.py`), strict production secret validation (`settings.py`, `ws-bridge/secret_key.py`), SlowAPI per-table/per-client throttling (`rate_limits.py`), and Stripe/Revolut/Razorpay webhook signature + replay verification.

All **two High-severity** and **four Medium/Low-severity** findings raised during the initial Phase 1 audit were remediated (`SEC-001` through `SEC-006`). Subsequent automated security and edge-case QA on commit `27dc6795b` (`security_20` `20/20 PASSED`, `REG-007..010` `4/4 PASSED`) confirmed tenant IDOR isolation, RBAC enforcement, `token_version` & JWT expiration closure (`1008`), refresh token reuse revocation, WebSocket console/server token redaction, SSRF CIDR blocking, path traversal rejection, SQLi safety, and encrypted gateway secrets (`enc:v1:`), while identifying **one new High-severity upload validation bypass (`SEC-007` / `BUG-021`, `OPEN`)**.

---

## 2. Security Findings Register

### SEC-001 (HIGH) - Stored HTML/Script Injection Risk in Staff Contract Templates - FIXED (VERIFIED)
- **Locations:** `back/app/staff_contract_template_routes.py`, `back/app/staff_contract_routes.py`, `back/app/html_sanitize.py`, `front/src/app/settings/contract-templates-settings.component.ts`
- **Remediation:** Enforced allowlist HTML sanitization (`sanitize_contract_template_html`) on template create, preset import, update, print, and Angular preview, alongside `Content-Security-Policy` and `X-Content-Type-Options: nosniff` headers on `/staff-contracts/{id}/print`. Verified via `test_security_phase1_hardening.py` and `SEC-014` (`27dc6795b`).

### SEC-002 (HIGH) - Staff WebSocket Role & `token_version` Revocation Validation - FIXED (VERIFIED)
- **Location:** `ws-bridge/main.py`, `back/app/auth_routes.py`, `back/app/main.py`
- **Remediation:** Restricted `GET /ws-token` to internal restaurant roles (`owner`, `admin`, `kitchen`, `bartender`, `waiter`, `receptionist`, `accountant`), added HMAC-authenticated `POST /internal/validate-ws-token` checking active user `token_version` and role, and configured `ws-bridge` to close `1008` on revocation/unauthorized role and `1013` on transient backend outage. Added query/header JWT redaction in `ws-bridge` logging (`27dc6795b`). Verified via `ws-bridge/test_ws_auth.py` (`7/7` tests OK), `SEC-010`, `SEC-011`, `REG-009`, and `REG-010`.

### SEC-003 (MEDIUM) - Public Customer Order Cancellation/Edit Paid-Order Guard - FIXED (VERIFIED)
- **Location:** `back/app/main.py` (`remove_order_item`, `update_order_item_quantity`, `cancel_order`)
- **Remediation:** Enforced `_assert_public_order_mutable()` across all public item removal, quantity update, and order cancellation paths so paid orders or orders with active payments reject modifications cleanly. Verified via `test_security_phase1_hardening.py` and `REG-013`.

### SEC-004 (MEDIUM) - Encryption at Rest for Legacy Payment & Fiscal Credentials - FIXED (VERIFIED)
- **Locations:** `back/migrations/20261226100000_tenant_secret_columns_text.sql`, `back/app/models.py`, `back/app/india_payments_service.py`, `back/app/tenant_settings_routes.py`, `back/app/public_tenant_helpers.py`, `back/app/onboarding_checklist.py`, `back/app/fiscal_providers.py`, `back/app/guest_payment_webhooks.py`, `back/app/public_tenant_routes.py`, `back/app/public_menu_routes.py`, `back/app/main.py`
- **Observation & Fix:** Newly added India Razorpay gateway credentials already encrypted secrets at rest via `:payment_creds_fernet_v1`, whereas legacy `Tenant.stripe_secret_key`, `stripe_webhook_secret`, `revolut_merchant_secret`, `revolut_webhook_secret`, `fiscal_aeat_api_secret`, and `tse_api_secret` stored raw plaintext strings. Migration `20261226100000` widened fixed-length fiscal columns (`TEXT`), and `encrypt_tenant_secret()` / backward-compatible `decrypt_tenant_secret()` (`enc:v1:` prefix) now encrypts all payment and fiscal credentials on write while decrypting/masking transparently on internal verification, webhook, and API settings paths (commit `57f7ab832`).
- **Verification:** Verified via `test_legacy_gateway_and_fiscal_secrets_encrypted_on_save_and_decrypted_on_use` and live `SEC-019` (`27dc6795b`). Note: legacy untouched DB rows created before `20261226100000` remain backward-compatible until re-saved or rotated; encrypted host disks and backup archives remain recommended defense-in-depth.

### SEC-005 (MEDIUM) - Multi-Tenant Isolation Regression Coverage - FIXED (VERIFIED)
- **Locations:** `test_security_tenant_idor_orders.py`, `test_security_po_supplier_tenant_scope.py`, `test_session_isolation.py`, `test_payment_security.py`, `test_uploads_security.py`, `test_security_phase1_hardening.py`, `qa/suites/security_20.mjs`, `ws-bridge/test_ws_auth.py`
- **Verification:** Cross-tenant IDOR checks (`SEC-002..005`), Waiter/Kitchen/Bartender/Accountant RBAC boundaries (`SEC-006..008`), forged/expired/revoked JWTs (`SEC-009..011`), refresh reuse revocation (`SEC-012`), table PIN lockouts (`SEC-013`), unauthenticated `/api/billing-customers` `401` + WebKit `authGuard` redirect (`REG-007`) verified `100%` passing on `27dc6795b`.

### SEC-006 (LOW) - Per-Table Public Guest Assistance Throttling & Input Validation - FIXED (VERIFIED)
- **Locations:** `back/app/rate_limits.py`, `back/app/settings.py`, `back/app/assistance_routes.py`, `back/app/public_menu_routes.py`, `back/app/india_payments_service.py`
- **Remediation:** Added composite SlowAPI key extractors `rate_limit_key_table_client` (`tblc:{token}:{ip}`) and `rate_limit_key_table_token` (`tblt:{token}`) plus stacked dynamic callable limits on `/assistance`, `/assistance/{id}/cancel`, and `/call-waiter` alongside strict `validate_upi_vpa()` checks and `409` duplicate category protection (`57f7ab832`).
- **Verification:** Verified via `test_per_table_assistance_rate_limiting_isolates_tables` and live `SEC-018` on `27dc6795b`.

### SEC-007 (HIGH) - Product Image Upload Accepts Disguised Non-Image Payloads Without Magic-Byte Enforcement - OPEN (`BUG-021`)
- **Locations:** `back/app/main.py:2310-2326` (`_resolve_raster_image_content_type`), `back/app/main.py:1196-1199` (`optimize_image`)
- **Observation (`EDGE-029`, `27dc6795b`):** Uploading a non-image text/script payload (`21 bytes`) with `filename=shell.png` and `Content-Type: image/png` to `POST /api/products/{product_id}/image` returns `HTTP 200 OK` and writes the unverified bytes onto `/app/uploads/{tenant_id}/products/{uuid}.png`. `pos-back` logs `WARNING - Error optimizing image: cannot identify image file...` and falls back to returning `image_data` unchanged rather than rejecting with `HTTP 400`/`415`.
- **Recommended Remediation:** Require Pillow `Image.open()` + `img.verify()` (and allowed decoded format `PNG`/`JPEG`/`WEBP`/`GIF`) strictly before returning from `_resolve_raster_image_content_type()`, fail closed (`400 Bad Request`) on decode error inside image upload endpoints, and re-encode raster uploads instead of storing raw `except Exception` fallback bytes.

---

## 3. Verified Security Controls Checklist
- **SQL Injection:** Parameterized SQLModel/SQLAlchemy queries across request handlers; `SEC-015` confirmed zero HTTP 500s across SQLi search probes.
- **SSRF:** `tenant_custom_domain.py` enforces DNS resolution validation against private/loopback/CGNAT/link-local (`169.254.0.0/16`) CIDR ranges (`SEC-016` passed).
- **Secret Exposure & Dev/Prod Hardening:** Production checks exit non-zero when `SECRET_KEY` is placeholder (`PROD_BAD_KEY_EXIT: 1`) or `CORS_ORIGINS=*` (`PROD_WILDCARD_CORS_EXIT: 1`); WS bridge and Angular console telemetry expose zero raw JWT `?token=` secrets (`REG-009`, `REG-010`).
- **Webhook Idempotency & Signatures:** Stripe, Revolut, and Razorpay verify HMAC signatures with constant-time compare and deduplicate `PaymentWebhookEvent` rows (`PERF-013`: `8/8` concurrent duplicate webhook deliveries resulted in `1` persisted leg; `PAY-016`..`PAY-018` passed).
- **File Uploads:** SVG uploads sanitize scripts via `svg_sanitize.py` (`SEC-014`) and download routes block path traversal (`SEC-017`), whereas raster product image upload bypass remains `OPEN` under `SEC-007` (`BUG-021`).
