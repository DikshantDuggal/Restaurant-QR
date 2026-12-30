# Satisfecho POS - Test Results Log

## Baseline Execution (Unmodified `origin/development` Baseline - 2026-12-25)

| Check / Suite | Command | Environment | Outcome | Observed Result |
|---|---|---|---|---|
| Docker Compose Config Validation | `docker compose -f docker-compose.yml -f docker-compose.dev.yml --env-file config.env config --quiet` | Windows 10 + Docker | **PASS** | Exit 0 |
| Docker Compose Virgin Startup | `docker compose -f docker-compose.yml -f docker-compose.dev.yml --env-file config.env up -d --build` | Empty `pos_pgdata` volume | **FAIL** | `pos-back` crashed on missing PostgreSQL native enum `staff_contract_kind`; `pos-front` crashed on CRLF entrypoint |
| Angular Karma Unit Tests (`ng test`) | `npx ng test --watch=false --browsers=ChromeHeadless` | Windows host | **FAIL** | `zone-testing.js` `Cannot assign to read only property 'describe'` (`jasmine-core@7.0.2`) |
| i18n Locale Parity Check | `python scripts/check-i18n-locale-parity.py --sample 40` | Windows host | **FAIL** | `ar.json` missing 31 leaves; `pa.json` missing |

---

## Final Full-Stack Post-Edit Verification (2026-12-26, Code Commit `f0c9394cc`)

### 1. Backend Full Test Suite (`f0c9394cc`)
- **Command:** `docker exec pos-back python3 -m pytest /app/tests -v --tb=short`
- **Schema State:** PostgreSQL 18, `185` applied migrations (`schema_version=20261226100000`), Redis 7.
- **Observed Result:** **`1011 passed, 4 skipped, 256 warnings in 343.99s (0:05:43)`** (includes `test_list_orders_perf.py`, `test_table_cart.py` 8-thread concurrency test, and `test_security_phase1_hardening.py`).
- **Exact 4 Environment Skips (preserved honestly):**
  1. `tests/test_print_agent_escpos.py::TestRenderEscpos::test_title_gets_center_and_size_commands` (host `scripts/print-agent` not mounted in `pos-back`)
  2. `tests/test_print_agent_escpos.py::TestRenderEscpos::test_uses_crlf_not_bare_lf` (host `scripts/print-agent` not mounted in `pos-back`)
  3. `tests/test_print_jobs.py::TestPrintJobs::test_print_agent_version_constant_matches_script` (host `scripts/print-agent` not mounted in `pos-back`)
  4. `tests/test_sms_win_back.py::TestSmsMarketingConsentDb::test_upsert_and_unsubscribe` (optional Twilio SMS credentials unset)

### 2. WebSocket Bridge Auth & Secret Verification (`f0c9394cc`)
- **Command:** `docker exec pos-ws-bridge python -m unittest test_secret_key.py test_ws_auth.py -v`
- **Observed Result:** **`Ran 6 tests in 0.013s - OK`**.

### 3. Frontend Karma Suite, Build, i18n Parity & Pin Checks (`f0c9394cc`)
| Check / Suite | Command | Environment | Outcome | Observed Result |
|---|---|---|---|---|
| Angular Karma Unit Suite | `npx ng test --watch=false --browsers=ChromeHeadless` (`CHROME_BIN=msedge.exe`, `4GB` heap) | Host Windows (`Edge 159.0.0.0`) | **PASS** | **`TOTAL: 68 SUCCESS`** (includes `auth.guards.spec.ts` `authGuard`/`roleGuard`/`uiModuleGuard` and `auth-components.spec.ts` `LoginComponent`/`RegisterComponent`) |
| Angular Production/SSR Build | `npx ng build` | Host Windows (`dist/front`) | **PASS (warnings)** | Exit `0` (`Initial total 542.64 kB` vs `500.00 kB` budget `+42.64 kB`; `menu.component.scss 48.88 kB` vs `40.00 kB` `+8.88 kB`; `dijkstrajs` CommonJS warning; unused `NG8113` directive warnings) |
| Locale Leaf Parity (`11` Locales) | `python scripts/check-i18n-locale-parity.py --sample 40` | Host Windows | **PASS** | `PASS` (`4,486` leaves in `en.json`, `0` missing/extra across all 11 non-English locales including `hi.json` and `pa.json`) |
| npm Exact Pins | `python scripts/check-npm-exact-pins.py` | Host Windows | **PASS** | `OK: 35 direct deps exact-pinned` |

### 4. Clean Database Initialization, Docker Health & Backup Verification (`f0c9394cc`)
| Check | Command | Observed Result |
|---|---|---|
| Docker Compose Health & Config | `docker compose ... config --quiet` (dev & prod) + `docker ps` | All 6 containers running & **`(healthy)`**: `pos-front`, `pos-haproxy`, `pos-ws-bridge`, `pos-back`, `pos-postgres`, `pos-redis` |
| Virgin Clean DB Init | Created `pos_virgin_check`, invoked `create_db_and_tables()` + `run_migrations()`, dropped DB | **`VIRGIN_DB_OK 185\|20261226100000`**, zero migration failures |
| Prod Startup Guard Checks (`57f7ab832`) | `PRODUCTION=true` invalid `SECRET_KEY` / wildcard `CORS_ORIGINS=*` boot checks | `PROD_BAD_KEY_EXIT: 1`, `PROD_WILDCARD_CORS_EXIT: 1` |
| Non-Destructive DB Backup & Restore | `"C:\Program Files\Git\bin\bash.exe" scripts/verify-backup.sh` | **`BACKUP_VERIFY_OK migrations=185 tenants=46 users=37 products=16 tables=32 orders=18 assistance=4 ledger=0`** (SHA-256 checksum `OK`) |

### 5. Post-Optimization Concurrency, Load & Scale Benchmark (`f0c9394cc`)
| Scenario | Workload | Observed Metrics (`f0c9394cc`) |
|---|---|---|
| Simultaneous Guest Orders (`12`) | `12` concurrent HTTP guest checkouts | `12/12` `200 OK`; `min 748.4 ms`, `p50 814.0 ms`, `p95 832.9 ms`, `max 839.5 ms` |
| Concurrent Stock Deduction (`10`) | `10` parallel workers (`1.5 kg` stock @ `0.25 kg`/order) | **`succeeded_200=6`, `rejected_insufficient_400=4`, `final_qty=0.0`**; `min 508.8`, `p50 671.8`, `p95 711.8`, `max 717.0 ms` |
| Concurrent Kitchen Workers (`4`) | `4` simultaneous item-status updates (`pending -> preparing`) | **`winner_200=1`, `conflict_409=3`**; `min 132.4`, `p50 142.7`, `p95 146.0`, `max 148.8 ms` |
| Concurrent Webhook Flood (`8`) | `8` parallel Razorpay duplicate `event_id` POSTs | **`8/8` `200 OK`, `payment_legs_created=1`**; `min 253.7`, `p50 298.0`, `p95 300.5`, `max 301.4 ms` |
| Concurrent Waiter Sessions (`12`) | `12` concurrent requests hitting `/orders` | `12/12` `200 OK`; **`min 160.8`, `p50 321.7`, `p95 659.8`, `max 661.8 ms`** (improved from `6,295.7 ms` tail prior to `BUG-019` batching) |
| Large Product Catalog (`250`) | `GET /menu/{token}` over `250` active products | `payload_bytes=96,327`, `min 29.2`, `p50 32.6`, `p95 49.1`, `max 82.4 ms` |
| Large Analytics Reports (`120` orders) | `/reports/sales` + CSV product export | Reports: `min 65.7`, `p50 78.4`, `max 120.0 ms`; CSV export: `76.5 ms` (`272 bytes`) (`BENCH_CLEANUP_OK`) |

### 6. Live End-to-End Browser Verification (`f0c9394cc`, `e2e_comprehensive_37.mjs` on Edge + Docker)
- **Command:** `node e2e_comprehensive_37.mjs`
- **Observed Result:** **`WORKFLOWS_PASSED: 37 / 37`**, **`HTTP_5XX: 0`**, **`OVERFLOW_ROUTES: []`**, **`ALL_37_WORKFLOWS_E2E_PASSED`**, **`CLEANUP_OK`** (1 expected `409 Conflict` console entry logged during intentional `#25` occupied-table conflict verification; zero application errors).
- **Verified Responsive Layout Matrix (`20/20` Checks at `0px` Horizontal Overflow):**
  - Viewports tested: `360px` mobile, `390px` mobile, `768px` tablet, `1024px` tablet, `1440px` desktop.
  - Routes tested at each viewport: `/waiter`, `/kitchen`, `/reports`, `/menu/:token` (all `scrollWidth === innerWidth`, `overflowPx = 0`).
## Latest Independent Comprehensive QA Verification (2026-12-30, Commit `27dc6795b0a03a5493829afb4b1e1652af451174`)

### 1. Phase 1 Existing Automated Suites Re-Run (`27dc6795b`)
| Check / Suite | Command | Environment | Outcome | Observed Result |
|---|---|---|---|---|
| Backend Pytest Full Suite | `docker exec pos-back python3 -m pytest /app/tests -v --tb=short --durations=15` | PG 18 (`185` migrations), Redis 7 | **PASS** | **`1,011 passed, 4 skipped, 256 warnings in 523.39s`** (same 4 env skips: 3 print-agent, 1 Twilio) |
| WebSocket Bridge Auth Unit Tests | `docker exec pos-ws-bridge python -m unittest test_secret_key.py test_ws_auth.py -v` | `pos-ws-bridge` container | **PASS** | **`Ran 7 tests in 0.102s - OK`** (`+1` new token-redaction logging test from `27dc6795b`) |
| Angular Karma Unit Suite | `npx ng test --watch=false --browsers=ChromeHeadless` | Windows host (`Edge 159`) | **PASS** | **`Executed 77 of 77 SUCCESS`** (`+9` new specs in `27dc6795b` for AG Grid stability, `authGuard`, `authInterceptor`) |
| Angular Build | `npx ng build` | Windows host | **PASS (warnings)** | Exit `0`, initial bundle `542.92 kB` (`+42.92 kB` over budget), `menu.component.scss 48.88 kB`, `dijkstrajs` CommonJS, `NG8113` |
| Locale Parity & npm Exact Pins | `check-i18n-locale-parity.py --sample 40` & `check-npm-exact-pins.py` | Windows host | **PASS** | `4,486` leaves across all 11 locales (`0` missing); `35` direct npm deps exact-pinned |
| Backup & Non-Destructive Restore | `scripts/verify-backup.sh` | Windows Git Bash + PG 18 | **PASS** | **`BACKUP_VERIFY_OK migrations=185 tenants=52 users=38 products=18 tables=32 orders=18 assistance=4 ledger=0`**, SHA-256 `OK` |
| Legacy E2E Script Comparison | `node e2e_comprehensive_37.mjs` (02:29 IST run) | Edge + Docker | **36/37 (script TZ note)** | Script `#34` passed UTC `2026-12-26` to `/reports/export` after `00:00 IST` (`2026-12-27`), causing date-bucket mismatch; timezone-aware API/UI reporting verified in `FUNC-046` & `FUNC-047` |

**Historical `1,146` Execution Count Mapping:**
- Prior baseline (`f19cc49b7`): `1,006 + 4` backend + `61` Karma + `6` ws-bridge + `37` E2E + `20` responsive + static/backup checks (`~1,146` total reported executions).
- Current post-fix Phase 1 (`27dc6795b`): **`1,095 passed + 4 skipped` (`1,099`)** automated unit/integration tests + build/i18n/pins/backup gates, extended by **180 new automated scenarios** in `qa/`.

### 2. Phase 2-4 Automated 180-Scenario Playwright (Chromium + WebKit) & API Suite (`qa/`, Commit `27dc6795b`)
- **Command:** `cd qa && node clean_orphans.mjs && node run-all-qa.mjs` (source of truth: `qa/results/qa_summary.json`)
- **Overall Result:** **`176 Passed / 4 Failed / 0 Skipped / 0 Blocked`** across `180` scenarios (`leftoverQaTenants: 0`).
- **Full Scenario Ledger:** See [QA_180_SCENARIOS_RESULTS.md](QA_180_SCENARIOS_RESULTS.md) and [PERFORMANCE_BENCHMARK_REPORT.md](PERFORMANCE_BENCHMARK_REPORT.md).

| Suite | Total | Passed | Failed | Skipped / Blocked | Observed Failures & Root Cause |
|---|---|---|---|---|---|
| `functional_50` | 50 | **49** | **1** | 0 / 0 | `FUNC-050` (WebKit `/staff/orders`): `1x` HTTP 500 on `POST /api/client-errors` from Angular `NG0100` (`BUG-020`) |
| `ui_ux_25` | 25 | **24** | **1** | 0 / 0 | `UIUX-012` (Chromium `/menu/:token`): 3 visible `<button class="add-to-cart-btn">` lack text/`aria-label`/`title` (`BUG-022`) |
| `security_20` | 20 | **20** | **0** | 0 / 0 | All IDOR, RBAC, JWT expiry/revocation (`1008`), refresh reuse, Table PIN, XSS, SQLi, SSRF, traversal, rate-limit & secret encryption checks passed |
| `payments_billing_20` | 20 | **20** | **0** | 0 / 0 | All split-bill legs, tips, voiding, Manual UPI pending, Razorpay/Stripe/Revolut HMAC & replay, billing sync & invoice PDF checks passed |
| `edge_cases_30` | 30 | **29** | **1** | 0 / 0 | `EDGE-029` (API upload): disguised shell script (`shell.png`, `image/png`) accepted HTTP `200 OK` without magic-byte verification (`BUG-021`/`SEC-007`) |
| `performance_15` | 15 | **14** | **1** | 0 / 0 | `PERF-015` (Chromium `/staff/orders`): `9x` HTTP 500 on `POST /api/client-errors` triggered by Angular `NG0100` (`'35s ago' -> '36s ago'`) (`BUG-020`) |
| `regression_20` | 20 | **20** | **0** | 0 / 0 | All AG Grid real-pointer Chromium & WebKit checks (`sameButton: true`, `originalButtonConnected: true`), keyboard `Enter`, `/billing-customers` `401`, WS token redaction, offline/online recovery, KDS routing, `BUG-012`, `BUG-019` SQL batching & Print PDF passed |

- **Screenshots Captured (`10` PNGs):** `01_register_admin.png` through `10_reports_punjabi_tz.png` inside `deliverables/screenshots/`.
- **Additional `27dc6795b` Evidence (`qa/artifacts/`):** `bug022_unlabeled_buttons.png`, `bug024_cold_fouk_menu.png`, `bug020_staff_orders_ng0100.png`, `bug021_upload_bypass.json`, `bug022_and_i18n_check.json`.
