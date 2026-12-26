# Satisfecho POS - Test Results Log

## Baseline Execution (Unmodified `origin/development` Baseline - 2026-12-25)

| Check / Suite | Command | Environment | Outcome | Observed Result |
|---|---|---|---|---|
| Docker Compose Config Validation | `docker compose -f docker-compose.yml -f docker-compose.dev.yml --env-file config.env config --quiet` | Windows 10 + Docker 29.8.0 | **PASS** | Exit 0 |
| Docker Compose Virgin Startup | `docker compose -f docker-compose.yml -f docker-compose.dev.yml --env-file config.env up -d --build` | Empty `pos_pgdata` volume | **FAIL** | `pos-postgres` Healthy, `pos-redis` Healthy, `pos-ws-bridge` Up, `pos-haproxy` Up (`503` on `/api/*`); `pos-back` fails startup (`UndefinedObject: type "staff_contract_kind" does not exist`); `pos-front` restarts exit 255 (`exec /app/docker-entrypoint.sh: no such file or directory` due to CRLF) |
| Live Health Endpoints | `GET http://127.0.0.1:4202/api/health`, `/api/health/db` | Through `pos-haproxy` | **FAIL** | `HTTP 503 Server Unavailable` (backend down due to virgin DB enum crash) |
| Backend DB Migrate Check | `docker compose ... exec -T back python -m app.migrate --check` | Inside `pos-back` | **INFO** | `Database schema version (max applied): 0`, found `180` pending `.sql` migrations |
| `ws-bridge` Unit Tests | `python ws-bridge/test_secret_key.py` | Host Python 3.11.9 | **PASS** | `Ran 4 tests in 0.001s - OK` |
| Backend Pure Unit Subset (30 non-DB files) | `docker compose ... run --rm --no-deps back python3 -m pytest <30 non-DB files> -q --tb=short` | `pos-back` container | **PASS** | `158 passed, 2 skipped, 231 warnings in 116.70s` |
| Backend DB Security Smoke (`test_payment_security.py` + 3 unit files) | `docker compose ... run --rm --no-deps back python3 -m pytest ... -x -q --tb=short` | `pos-back` + uninitialized `pos-postgres` | **FAIL** | `20 passed, 1 failed` (`UndefinedTable: relation "tenant" does not exist`) |
| Backend Full Suite Collect + Run | `docker compose ... run --rm back python3 -m pytest /app/tests -q --tb=line` | `pos-back` + uninitialized `pos-postgres` | **FAIL / TERMINATED** | `990 tests collected`; terminated early after 47+ tests showed consecutive `F` failures caused by virgin DB schema crash (`tenant` table missing) |
| Angular Frontend Build | `docker compose ... run --rm --no-deps --entrypoint=/bin/sh front -c "npx ng build --configuration development-no-ssr"` | `satisfecho-pos-front` image (`node:26.15.1-alpine`) | **PASS** | `Output location: /app/dist/front` (built with pre-existing `NG8113` unused import warnings) |
| Angular Karma Unit Tests (`ng test`) | `npx ng test --watch=false --browsers=ChromeHeadless` (`CHROME_BIN=msedge.exe`) | Windows host `D:\Antigravity_Data\scratch\satisfecho-pos\front` (`node v24.20.0`, Edge 159) | **FAIL** | `TypeError: Cannot assign to read only property 'describe' of object '[object Object]'` at `node_modules/zone.js/fesm2015/zone-testing.js:94:34` (`jasmine-core@7.0.2` compatibility error) |
| npm Exact Pin Check | `python scripts/check-npm-exact-pins.py` | Windows host | **PASS** | `OK: 35 direct deps exact-pinned; lockfile root + integrity checks passed` |
| Markdown Long-Dash Check | `python scripts/check-markdown-no-long-dashes.py` | Windows host | **PASS** | Exit 0 |
| i18n Locale Parity Check | `python scripts/check-i18n-locale-parity.py --sample 40` | Windows host | **FAIL** | `en.json` has `4,350` leaves; `ar.json` missing `31` leaves; `pa.json` not present (`hi.json` has `1,081` leaves identical to English; `back/app/messages.py` misses 67-87 keys in non-English locales) |

---

## Phase 1 Verification Run (2026-12-25 - After Stabilization & Security Hardening)

| Check / Suite | Command | Environment | Outcome | Observed Result |
|---|---|---|---|---|
| Docker Compose Full Boot (`BUG-001`, `BUG-002`) | `docker restart pos-back` + health/migrate + `build front` | Live 6-container Compose stack | **PASS** | `pos-back` ran all 180 migrations (`schema_version=20261221213000`); `/api/health` & `/api/health/db` returned `ok`; `pos-front` HTTP `200` |
| `ws-bridge` Unit & Auth Suite (`SEC-002`) | `docker exec pos-ws-bridge python -m unittest test_secret_key.py test_ws_auth.py -v` | `pos-ws-bridge` container | **PASS** | `Ran 6 tests in 0.199s - OK` |
| Phase 1 Security & Payment Guard Suite | `docker exec pos-back python3 -m pytest /app/tests/test_security_phase1_hardening.py /app/tests/test_payment_security.py /app/tests/test_security_tenant_idor_orders.py /app/tests/test_security_po_supplier_tenant_scope.py /app/tests/test_session_isolation.py /app/tests/test_user_role_pg_enum.py /app/tests/test_virgin_bootstrap_tenant.py -v` | `pos-back` + PostgreSQL 18 | **PASS** | `36 passed in 165.59s` |
| Full Backend Suite (`pytest /app/tests`) | `docker exec pos-back python3 -m pytest /app/tests -q --tb=line` | `pos-back` + clean PostgreSQL 18 | **988/990 PASS** | `988 passed, 4 skipped, 2 failed` (only `test_customer_display_invoice_email.py` failed on empty-DB `Tenant` assumption) |
| Fixed Empty-DB Invoice Email Suite | `docker exec pos-back python3 -m pytest /app/tests/test_customer_display_invoice_email.py -v --tb=short` | `pos-back` + PostgreSQL 18 | **PASS** | `3 passed in 28.41s` after adding clean-DB `Tenant`/`Table` fallback |
| Angular Karma Unit Suite (`BUG-011`) | `npx ng test --watch=false --browsers=ChromeHeadless` (`jasmine-core@5.13.0`) | Host Windows (`Edge 159.0.0.0`) | **PASS** | `TOTAL: 49 SUCCESS` (all 9 spec files ran cleanly) |
| npm Exact Pin & Markdown Checks | `python scripts/check-npm-exact-pins.py` + `check-markdown-no-long-dashes.py` | Windows host | **PASS** | Exit 0 (`35` exact-pinned direct deps) |

---

## Phase 2 Verification Run (2026-12-25 - QR Search & Call Waiter)

| Check / Suite | Command | Environment | Outcome | Observed Result |
|---|---|---|---|---|
| Phase 2 Schema Migration (`20261225100000`) | `docker exec pos-back python -m app.migrate` | `pos-back` + PostgreSQL 18 | **PASS** | `schema_version=20261225100000` (181 migrations applied) |
| Guest Assistance API & Isolation Suite | `docker exec pos-back python3 -m pytest /app/tests/test_guest_assistance.py -v` | `pos-back` + PostgreSQL 18 | **PASS** | `2 passed in 21.22s` |
| Angular Production-style CSR Build | `npx ng build --configuration development-no-ssr` | Host Windows (`D:\...\front`) | **PASS** | Clean build (`Output location: .../dist/front`) |
| Angular Karma Unit Suite (incl. `MenuComponent`) | `npx ng test --watch=false --browsers=ChromeHeadless` | Host Windows (`Edge 159.0.0.0`) | **PASS** | `TOTAL: 51 SUCCESS` |

---

## Phase 3 Verification Run (2026-12-25 - Kitchen & Bar KDS Concurrency)

| Check / Suite | Command | Environment | Outcome | Observed Result |
|---|---|---|---|---|
| Phase 3 Schema Migration (`20261225101500`) | `docker exec pos-back python -m app.migrate` | `pos-back` + PostgreSQL 18 | **PASS** | `schema_version=20261225101500` (182 migrations applied) |
| Phase 3 KDS Concurrency, Station & SLA Suites | `docker exec pos-back python3 -m pytest /app/tests/test_kds_phase3_concurrency.py /app/tests/test_kitchen_stations.py /app/tests/test_kitchen_sla.py -v` | `pos-back` + PostgreSQL 18 | **PASS** | `18 passed, 239 warnings in 57.79s` (including multi-threaded `Barrier(2)` `[200, 409]` contention check) |
| Angular Production-style CSR Build | `npx ng build --configuration development-no-ssr` | Host Windows (`D:\...\front`) | **PASS** | Clean build (`Output location: .../dist/front`) |
| Angular Karma Unit Suite (incl. `KitchenDisplayComponent`) | `npx ng test --watch=false --browsers=ChromeHeadless` | Host Windows (`Edge 159.0.0.0`) | **PASS** | `TOTAL: 52 SUCCESS` |

---

## Phase 4 Verification Run (2026-12-25 - Waiter Floor Queue & Table Transfers)

| Check / Suite | Command | Environment | Outcome | Observed Result |
|---|---|---|---|---|
| Phase 4 Table Transfer, RBAC & Guest Assistance Suites | `docker exec pos-back python3 -m pytest /app/tests/test_waiter_floor_phase4.py /app/tests/test_guest_assistance.py -v` | `pos-back` + PostgreSQL 18 | **PASS** | `4 passed, 240 warnings in 28.33s` (atomic table moves, `409` occupied conflict, cross-tenant `404`, strict waiter `403` boundaries, assistance lifecycle) |
| Angular Karma Unit Suite (incl. `WaiterFloorComponent`) | `npx ng test --watch=false --browsers=ChromeHeadless` | Host Windows (`Edge 159.0.0.0`) | **PASS** | `TOTAL: 55 SUCCESS` |

---

## Phase 5 Verification Run (2026-12-26 - Transactional Inventory, Recipes & Wastage)

| Check / Suite | Command | Environment | Outcome | Observed Result |
|---|---|---|---|---|
| Phase 5 Schema Migration (`20261225103000`) | `docker exec pos-back python -m app.migrate` | `pos-back` + PostgreSQL 18 | **PASS** | `schema_version=20261225103000` (183 migrations applied) |
| Phase 5 Inventory, Unit Conversion, Warehouse & Transfer Suites | `docker exec pos-back python3 -m pytest /app/tests/test_inventory_phase5.py /app/tests/test_inventory_unit_conversion.py /app/tests/test_inventory_warehouses.py /app/tests/test_inventory_transfers.py -v` | `pos-back` + PostgreSQL 18 | **PASS** | `19 passed, 241 warnings in 19.24s` (idempotency, cancel/unmark reversals, `on_paid`, wastage, concurrent race guard, cross-tenant `404`) |
| Angular Karma Unit Suite (incl. `RecipesComponent`) | `npx ng test --watch=false --browsers=ChromeHeadless` | Host Windows (`Edge 159.0.0.0`) | **PASS** | `TOTAL: 56 SUCCESS` |
| Phase 6 Reports, India UPI & Payment Security (`test_reports_phase6.py`, `test_india_payments_phase6.py`, `test_payment_security.py`) | `docker exec pos-back python3 -m pytest /app/tests/test_reports_phase6.py /app/tests/test_india_payments_phase6.py /app/tests/test_payment_security.py -v` | Live Docker (`pos-back` + PG 18) | **PASS** | `23 passed, 244 warnings in 12.09s` |
| Phase 6 Frontend Karma Unit Suite (`ReportsComponent`, `MenuComponent` UPI QR + existing) | `npx ng test --watch=false --browsers=ChromeHeadless` | Host Windows (`Edge 159.0.0.0`) | **PASS** | `TOTAL: 59 SUCCESS` (all 59 specs passed) |
| Phase 6 Frontend Development Build | `npx ng build --configuration development-no-ssr` | Host Windows (`dist/front`) | **PASS** | Exit code `0` (application bundle generated) |

---

## Phase 7 Verification Run (2026-12-26 - Localization & Verified DB Backups)

| Check / Suite | Command | Environment | Outcome | Observed Result |
|---|---|---|---|---|
| Locale Leaf Parity (`11` Non-English Locales incl. `pa.json` & `hi.json`) | `python scripts/check-i18n-locale-parity.py --sample 40` | Host Windows | **PASS** | `PASS: all locales have every en.json leaf key` (`en.json`: `4,486` leaves; `0` missing keys across `ar`, `bg`, `ca`, `de`, `es`, `fr`, `hi`, `ja`, `pa`, `ur`, `zh-CN`) |
| Backend i18n, Password Reset & Signup Congratulation Suites | `docker exec pos-back python3 -m pytest /app/tests/test_i18n_phase7.py /app/tests/test_password_reset.py /app/tests/test_signup_congrats.py -v` | `pos-back` + PostgreSQL 18 | **PASS** | `22 passed` (`3` in `test_i18n_phase7.py`, `19` in password/signup suites; Punjabi + Hindi parity verified) |
| Non-Destructive Backup & Restore Verification | `"C:\Program Files\Git\bin\bash.exe" scripts/verify-backup.sh` | Live `pos-postgres` (PG 18) | **PASS** | `BACKUP_VERIFY_OK migrations=184 tenants=22 users=33 products=8 tables=32 orders=18 assistance=4 ledger=0` |

---

## Final Step 8 Full-Stack Release Audit (2026-12-26, Code Commit `f19cc49b7`)

| Check / Suite | Command | Environment | Outcome | Observed Result |
|---|---|---|---|---|
| Full Backend Pytest Suite (`pytest /app/tests`) | `docker exec pos-back python3 -m pytest /app/tests -v --tb=short` | Live `pos-back` + PG 18 (`184` migrations) + Redis 7 | **PASS (4 env skips)** | `1006 passed, 4 skipped, 253 warnings in 367.05s (0:06:07)`. Skipped (unchanged from baseline): `test_print_agent_escpos.py::test_title_gets_center_and_size_commands` & `test_uses_crlf_not_bare_lf` and `test_print_jobs.py::test_print_agent_version_constant_matches_script` (host `scripts/print-agent` not mounted in `pos-back`), `test_sms_win_back.py::test_upsert_and_unsubscribe` (Twilio SMS credentials unset) |
| WebSocket Bridge Auth & Secret Suite | `docker exec pos-ws-bridge python -m unittest test_secret_key.py test_ws_auth.py -v` | Live `pos-ws-bridge` container | **PASS** | `Ran 6 tests in 0.032s - OK` |
| Full Angular Karma Spec Suite | `npx ng test --watch=false --browsers=ChromeHeadless` | Host Windows (`Edge 159`, `4GB` heap) | **PASS** | `TOTAL: 61 SUCCESS` |
| Angular Development Bundle Build | `npx ng build --configuration development-no-ssr` | Host Windows (`dist/front`) | **PASS** | Exit `0` |
| Docker Compose Config Validation (Dev & Prod) | `docker compose -f docker-compose.yml -f docker-compose.dev.yml config --quiet` & `...prod.yml config --quiet` | Host Windows | **PASS** | Both exit `0`; `git check-ignore -v config.env .secrets` matched `.gitignore` |
| Live Browser E2E Suite (Edge via Puppeteer against `http://127.0.0.1:4202`) | `node e2e_live_verification.mjs` | Live 6-container stack (`pos-front`, `pos-back`, `pos-ws-bridge`, `pos-haproxy`, `pos-postgres`, `pos-redis`) | **PASS** | Verified staff cookie login, live Punjabi (`pa`) & Hindi (`hi`) menu switching, search filter, table PIN order submission, Call Waiter water request lifecycle (`NEW -> ACKNOWLEDGED -> RESOLVED`), Manual UPI QR pending confirmation (`upi://pay?pa=spicee2e@okicici`), Kitchen food-only & Bar beverage-only routing, atomic table transfer, single `0.25 kg` recipe inventory deduction (`5.00 -> 4.75`), `Asia/Kolkata` Reports UI, and clean tenant cascade cleanup (`ALL_LIVE_E2E_CHECKS_PASSED`, `CLEANUP_OK`, `LEFTOVER_E2E_TENANTS: 0`) |
