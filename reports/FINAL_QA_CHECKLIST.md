# Satisfecho POS - Final QA Verification Checklist

Last Updated: 2026-12-26 (`7ff23411a` / Release Handover Verification)

Status Legend: `PASS`, `PASS (WITH NOTES)`, `PARTIAL`, `PENDING_RERUN`

## 1. Git, Repository & AGPL-3.0 Compliance
| Check Item | Status | Evidence |
|---|---|---|
| Branch `development` & clean commit history preserved (no force-push/reset) | PASS | Commits `fe60905a5`..`7ff23411a` cleanly layered |
| AGPL-3.0 `LICENSE` & contributor notices intact | PASS | `LICENSE` preserved; zero incompatible closed SDKs added |
| `.gitignore` excludes `config.env`, `.secrets`, `deliverables/` | PASS | Verified via `git check-ignore -v` |
| Markdown long-dash & exact npm dependency gates | PASS | `check-markdown-no-long-dashes.py` exit `0`; `35` direct npm deps exact-pinned |

## 2. Backend, Security & Concurrency Checks
| Check Item | Status | Evidence |
|---|---|---|
| Full backend Pytest suite (`1009 passed, 4 skipped`) | PASS (ON `57f7ab832`) | Executed `pytest /app/tests`; full re-run after `7ff23411a` queued |
| Shared-table cart Redis concurrency fix (`BUG-018`) | PASS | `7/7` `test_table_cart*.py` passed on `7ff23411a` |
| WebSocket bridge auth, role restriction & `token_version` revocation | PASS | `6/6` `ws-bridge` unittest passed + live `docker restart pos-ws-bridge` E2E `#17` |
| Active-item filter consistency (`BUG-012`), encrypted legacy secrets (`SEC-004`), per-table assistance throttling (`SEC-006`) | PASS | Regression specs in `test_security_phase1_hardening.py` & `test_guest_assistance.py` passed (`57f7ab832`) |
| Concurrency benchmarks (`12` orders, `10` stock deductions, `4` KDS workers, `8` duplicate webhooks) | PASS | Verified zero stock overdraft (`0.0`), strict KDS `409` conflict, `1` payment leg across 8 webhooks |

## 3. Frontend & Localization Checks
| Check Item | Status | Evidence |
|---|---|---|
| Angular Karma unit suite (`ng test`) | PASS | `TOTAL: 62 SUCCESS` (after `332605891` contrast fix) |
| Angular production/SSR build (`ng build`) | PASS (WITH NOTES) | Exit `0` (bundle budget `542.64 kB` vs `500 kB` & `NG8113` warnings disclosed) |
| 11-locale i18n parity incl. Hindi (`hi`) & Punjabi (`pa`) | PASS | `4,486` leaves in `en.json`, `0` missing across all locales |
| Dedicated unit specs for `/login`, `/register`, and routing guards | PARTIAL | Covered indirectly via backend auth tests & live E2E; standalone Karma `.spec.ts` files absent |

## 4. Live E2E, Responsive & Operations Checks
| Check Item | Status | Evidence |
|---|---|---|
| Workflows `#1`..`#35` (onboarding, QR menu, Kitchen/Bar, WS restart, Call Waiter, transfers, UPI/cash, inventory/cancel/wastage, Reports TZ/CSV, Hindi) | PASS | Executed live against Docker stack in `task-2961` with screenshots `01`..`09` (`CLEANUP_OK`) |
| Workflow `#36` Punjabi UI switch on `/reports` + 5-viewport Puppeteer sweep (`360..1440`) | PARTIAL / PENDING_RERUN | Aborted in `task-2961` on language menu label lookup after Hindi switch; previously verified `pa -> hi -> en` on `f19cc49b7` |
| Virgin empty DB migration bootstrap (`185` migrations) & prod config guards | PASS | `pos_virgin_check`: `185\|20261226100000`; bad secret/CORS exit `1` |
| Non-destructive PostgreSQL backup, SHA-256 & restore verification | PASS | `BACKUP_VERIFY_OK migrations=185` |
| All 6 PDF deliverables generated and visually verified | PASS | Built into `deliverables/` & visually inspected |
