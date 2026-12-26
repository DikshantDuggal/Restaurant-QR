# Satisfecho POS - Test Results Log

## Baseline Execution (Unmodified `origin/development` Baseline - 2026-12-25)

| Check / Suite | Command | Environment | Outcome | Observed Result |
|---|---|---|---|---|
| Docker Compose Config Validation | `docker compose -f docker-compose.yml -f docker-compose.dev.yml --env-file config.env config --quiet` | Windows 10 + Docker | **PASS** | Exit 0 |
| Docker Compose Virgin Startup | `docker compose -f docker-compose.yml -f docker-compose.dev.yml --env-file config.env up -d --build` | Empty `pos_pgdata` volume | **FAIL** | `pos-back` crashed on missing PostgreSQL native enum `staff_contract_kind`; `pos-front` crashed on CRLF entrypoint |
| Angular Karma Unit Tests (`ng test`) | `npx ng test --watch=false --browsers=ChromeHeadless` | Windows host | **FAIL** | `zone-testing.js` `Cannot assign to read only property 'describe'` (`jasmine-core@7.0.2`) |
| i18n Locale Parity Check | `python scripts/check-i18n-locale-parity.py --sample 40` | Windows host | **FAIL** | `ar.json` missing 31 leaves; `pa.json` missing |

---

## Final Engineering Verification Runs (2026-12-26)

### 1. Backend Full Test Suite (Commit `57f7ab832`)
- **Command:** `docker exec pos-back python3 -m pytest /app/tests -v --tb=short`
- **Schema State:** PostgreSQL 18, `185` applied migrations (`schema_version=20261226100000`), Redis 7.
- **Observed Result:** **`1009 passed, 4 skipped, 256 warnings in 387.49s (0:06:27)`**
- **Exact 4 Environment Skips (not removed/relaxed):**
  1. `tests/test_print_agent_escpos.py::TestRenderEscpos::test_title_gets_center_and_size_commands` (host `scripts/print-agent` not mounted in `pos-back`)
  2. `tests/test_print_agent_escpos.py::TestRenderEscpos::test_uses_crlf_not_bare_lf` (host `scripts/print-agent` not mounted in `pos-back`)
  3. `tests/test_print_jobs.py::TestPrintJobs::test_print_agent_version_constant_matches_script` (host `scripts/print-agent` not mounted in `pos-back`)
  4. `tests/test_sms_win_back.py::TestSmsMarketingConsentDb::test_upsert_and_unsubscribe` (optional Twilio SMS credentials unset)

### 2. Post-Fix Targeted Backend Cart Concurrency Verification (Commit `7ff23411a`)
- **Note:** Following full-suite run on `57f7ab832`, commit `7ff23411a` updated `back/app/table_cart.py` and `back/tests/test_table_cart.py` to serialize Redis shared-cart mutations under concurrent calls. Re-running the full 1,009-test suite after `7ff23411a` is queued as the remaining post-PDF verification step.
- **Command:** `docker exec pos-back python3 -m pytest /app/tests/test_table_cart.py /app/tests/test_table_cart_api.py -v`
- **Observed Result:** **`7 passed, 247 warnings in 11.45s`** (including 8-thread `test_concurrent_add_items_preserves_all_lines`).

### 3. WebSocket Bridge Auth & Secret Verification (Commit `57f7ab832`)
- **Command:** `docker exec pos-ws-bridge python -m unittest test_secret_key.py test_ws_auth.py -v`
- **Observed Result:** **`Ran 6 tests in 0.017s - OK`**.

### 4. Frontend Karma Suite, Build, i18n Parity & Pin Checks (Commit `332605891`)
| Check / Suite | Command | Environment | Outcome | Observed Result |
|---|---|---|---|---|
| Angular Karma Unit Suite | `npx ng test --watch=false --browsers=ChromeHeadless` (`CHROME_BIN=msedge.exe`, `4GB` heap) | Host Windows (`Edge 159.0.0.0`) | **PASS** | **`TOTAL: 62 SUCCESS`** (including new `MenuComponent` default light-bg dark-ink contrast spec) |
| Angular Production/SSR Build | `npx ng build` | Host Windows (`Edge` toolchain / `dist/front`) | **PASS (warnings)** | Exit `0` (`Initial total 542.64 kB` vs `500.00 kB` budget `+42.64 kB`; `menu.component.scss 48.88 kB` vs `40.00 kB` `+8.88 kB`; `dijkstrajs` CommonJS warning; unused `NG8113` directive warnings) |
| Locale Leaf Parity (`11` Locales) | `python scripts/check-i18n-locale-parity.py --sample 40` | Host Windows | **PASS** | `PASS` (`4,486` leaves in `en.json`, `0` missing/extra across all 11 non-English locales including `hi.json` and `pa.json`) |
| npm Exact Pins | `python scripts/check-npm-exact-pins.py` | Host Windows | **PASS** | `OK: 35 direct deps exact-pinned` |

### 5. Clean Database Initialization, Deployment & Backup Verification (Commit `57f7ab832`)
| Check | Command | Observed Result |
|---|---|---|
| Virgin Clean DB Init | Created `pos_virgin_check`, invoked `create_db_and_tables()` + `python -m app.migrate`, dropped DB | `185\|20261226100000` (`VIRGIN_TABLES_OK`), zero migration failures |
| Prod Startup Guard Checks | `PRODUCTION=true` invalid `SECRET_KEY` / wildcard `CORS_ORIGINS=*` boot checks | `PROD_BAD_KEY_EXIT: 1`, `PROD_WILDCARD_CORS_EXIT: 1` |
| Redis & Edge Health Checks | `docker exec pos-redis redis-cli ping`, `/en/`, `/api/health`, `/api/health/db` | `PONG`; HTTP `200`; `/api/health/db` returned `{"status":"ok","database":"connected","schema_version":20261226100000}` |
| Non-Destructive DB Backup & Restore | `"C:\Program Files\Git\bin\bash.exe" scripts/verify-backup.sh` | **`BACKUP_VERIFY_OK migrations=185 tenants=34 users=35 products=12 tables=32 orders=18 assistance=4 ledger=0`** (SHA-256 checksum `OK`) |

### 6. Concurrency, Load & Scale Benchmark (`scratch/perf_concurrency_bench.py`, Commit `57f7ab832`)
| Scenario | Workload | Observed Metrics |
|---|---|---|
| Simultaneous Guest Orders (`12`) | `12` concurrent HTTP guest checkouts | `12/12` `200 OK`; latency `min 939.8 ms`, `p50 985.5 ms`, `p95 989.2 ms`, `max 991.5 ms` |
| Concurrent Stock Deduction (`10`) | `10` parallel workers (`1.5 kg` stock @ `0.25 kg`/order) | **`succeeded_200=6`, `rejected_insufficient_400=4`, `final_qty=0.0`**; `p50 659.9 ms`, `p95 710.1 ms`, `max 717.0 ms` |
| Concurrent Kitchen Workers (`4`) | `4` simultaneous item-status updates (`pending -> preparing`) | **`winner_200=1`, `conflict_409=3`**; `p50 268.2 ms`, `p95 272.5 ms`, `max 279.4 ms` |
| Concurrent Webhook Flood (`8`) | `8` parallel Razorpay duplicate `event_id` POSTs | **`8/8` `200 OK`, `payment_legs_created=1`**; `p50 475.4 ms`, `p95 476.6 ms`, `max 485.3 ms` |
| Concurrent Waiter Sessions (`12`) | `12` concurrent requests hitting `/orders` (`138` total orders in DB) | `12/12` `200 OK`; `min 111.1 ms`, `p50 567.7 ms`, **`p95 6249.7 ms`, `max 6295.7 ms`** (single-worker dev Uvicorn tail latency under 138 historical orders) |
| Large Product Catalog (`250`) | `GET /menu/{token}` over `250` active products | `payload_bytes=96,327`, `min 41.8 ms`, `p50 46.4 ms`, `max 135.1 ms` |
| Large Analytics Reports (`120` orders) | `/reports/sales` + CSV product export | Reports: `min 82.3 ms`, `p50 87.1 ms`, `max 142.7 ms`; CSV export: `105.2 ms` (`274 bytes`) |
| Container Memory Telemetry | Post-benchmark `docker stats --no-stream` | `pos-front 1.706 GiB` (Vite dev SSR), `pos-back 201.1 MiB`, `pos-postgres 134.7 MiB`, `pos-ws-bridge 72.54 MiB`, `pos-haproxy 18.68 MiB`, `pos-redis 11.17 MiB` (`BENCH_CLEANUP_OK`) |

### 7. Live Browser End-to-End Verification (`e2e_comprehensive_37.mjs` on Edge + Docker)
- **Prior Baseline E2E (`f19cc49b7`):** Passed `14/14` core workflows (`ALL_LIVE_E2E_CHECKS_PASSED`, `CLEANUP_OK`, `0` leftover E2E tenants), including live `pa -> hi -> en` menu switching.
- **Expanded 37-Workflow E2E (`task-2961` on commit `7ff23411a`):**
  - **Observed Passing Live Workflows (`#1` through `#35`):** Tenant creation & onboarding (`1-2`), explicit cookie `/login` (`3`), category & product creation for `Paneer Masala` and `Mango Shake` (`4-6`), floor & 3-table creation with QR generation (`7-8`), public QR menu open (`9`), search filter (`10`), dietary & availability filters (`11`), concurrent food + drink add-to-cart (`12`), PIN order submission (`13`), Kitchen food-only (`14`) and Bar beverage-only (`15`) routing, KDS status update after **live `docker restart pos-ws-bridge` WebSocket broker recovery** (`16-17`), Call Waiter (`18`), Request Water (`19`), Request Bill (`20`), Waiter Floor Acknowledge & Resolve (`21-22`), new-tab staff order creation (`23`), occupied-table transfer conflict + valid transfer `T-V1 -> T-V3` (`24-25`), Manual UPI QR pending banner & staff settlement (`26-28`), single `0.25 kg` recipe deduction `5.00 -> 4.75` (`29`), duplicate sync guard `4.75` (`30`), order cancellation stock restoration `4.75 -> 4.50 -> 4.75` (`31`), UI inventory wastage `4.75 -> 4.50` (`32`), `Asia/Kolkata` Reports UI + CSV export (`33-34, 37`), and live Hindi switch (`35`).
  - **Aborted Before Completion (`#36` Punjabi selector & `5`-viewport responsive sweep):** Stopped at line 812 (`Missing language menu item: ਪੰਜਾਬੀ` inside `selectUiLanguage` helper on `/reports` after switching to `hi`). Cleanup executed cleanly (`CLEANUP_OK`). Completing `#36` + responsive sweep is tracked alongside final post-`7ff23411a` test run.
