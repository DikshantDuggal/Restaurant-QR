# Satisfecho POS (Restaurant-QR) - Performance & Concurrency Benchmark Report

- **Tested Git Commit SHA:** `27dc6795b0a03a5493829afb4b1e1652af451174`
- **Benchmark Timestamp:** `2026-12-29T20:00:50.573Z`
- **Execution Suite:** `qa/suites/performance_15.mjs` (`14 PASSED`, `1 FAILED` on `PERF-015` `/api/client-errors` HTTP 500)
- **Measured Stack Topology:** Docker Compose (`docker-compose.dev.yml`) running on Windows 10 host: `pos-haproxy` -> `pos-back` (FastAPI/Uvicorn 1 worker dev `--reload`) + `pos-postgres` (PG 18) + `pos-redis` (Redis 7) + `pos-ws-bridge` + `pos-front` (Angular Vite dev server).

## 1. Latency & Concurrency Summary

| Workload | Min | p50 (Median) | p95 | Max | Outcome / Atomicity Verification |
|---|---:|---:|---:|---:|---|
| `PERF-001` Health & DB Connectivity (`GET /api/health`, n=10) | 11.9 ms | 20.4 ms | 28.4 ms | 50.9 ms | 10/10 HTTP 200 |
| `PERF-002` Staff Bcrypt/JWT Login (`POST /api/token`, n=5) | 325.8 ms | 492.9 ms | 531.4 ms | 551.6 ms | 5/5 HTTP 200 (bcrypt intentional CPU cost) |
| `PERF-003` Guest Public Menu 250 Products (`GET /api/menu/{token}`, n=10) | 81.0 ms | 96.6 ms | 110.4 ms | 114.9 ms | 95,667 B payload across 250 items |
| `PERF-004a` Guest Menu 500 Products (`GET /api/menu/{token}`, n=8) | 56.6 ms | 69.6 ms | 88.9 ms | 101.8 ms | Public catalog scaling over 500 active items |
| `PERF-004b` Staff Catalog 500 Products (`GET /api/products`, n=8) | 804.4 ms | 887.5 ms | 1124.5 ms | 1145.8 ms | Authenticated catalog read over 500 items |
| `PERF-005` 12 Simultaneous Guest Orders (`POST /menu/{token}/order`, n=12) | 410.3 ms | 697.5 ms | 1056.8 ms | 1087.9 ms | 12/12 HTTP 200 persisted without lost writes |
| `PERF-006` 20 Simultaneous Guest Orders (`POST /menu/{token}/order`, n=20) | 586.8 ms | 1254.0 ms | 1892.5 ms | 1952.0 ms | 20/20 HTTP 200 persisted under parallel load |
| `PERF-007` 10 Concurrent Stock Deductions (`FOR UPDATE`, 1.5kg @ 0.25kg) | 570.6 ms | 726.7 ms | 790.2 ms | 804.1 ms | 6 ok / 4 rejected HTTP 400; final=0 kg (zero overdraft) |
| `PERF-008` 8 Concurrent Kitchen Workers (Same KDS Item, n=8) | 320.4 ms | 360.7 ms | 373.4 ms | 386.4 ms | wins=1, 409_conflicts=7 (optimistic lock) |
| `PERF-009` 10 Concurrent Shared Table Cart Updates (Redis lock, n=10) | 170.1 ms | 207.6 ms | 242.1 ms | 253.3 ms | cartCount=10/10 items preserved |
| `PERF-010` 12 Concurrent Waiter `GET /api/orders` Polls (dev 1 worker, n=12) | 1521.0 ms | 1626.7 ms | 1793.4 ms | 1808.7 ms | 32 returned active rows (95 historical + active seeded) |
| `PERF-011` Sales Analytics Aggregation (`/api/reports/sales`, n=6) | 156.6 ms | 188.9 ms | 212.5 ms | 281.2 ms | 6/6 HTTP 200 TZ-bucketed aggregation |
| `PERF-012` CSV Analytics Export (`/api/reports/export`, n=5) | 133.9 ms | 159.8 ms | 195.0 ms | 209.7 ms | 70 B RFC-4180 CSV response |
| `PERF-013` 8 Concurrent Razorpay Duplicate Webhooks (`event_id`, n=8) | 641.4 ms | 644.4 ms | 649.2 ms | 650.0 ms | http200=8/8, persistedLegs=1 |
| `PERF-014` 5 Concurrent Authenticated WebSocket Handshakes (`pos-ws-bridge`) | - | 467.8 ms total | - | - | 5/5 sockets opened cleanly (`/ws/tenant/{id}`) |

## 2. Key Architectural Findings

1. **Transaction & Concurrency Safety:** PostgreSQL row-level locking (`FOR UPDATE`) and Redis distributed locks (`_table_cart_lock`) enforced 100% deterministic consistency across all parallel races: zero negative inventory (`6 ok / 4 rejected`, final balance `0.0 kg`), strict single-winner KDS state transitions (`1 ok / 7 HTTP 409 conflicts`), zero lost shared cart writes (`10/10` items), and single-leg idempotency under 8 simultaneous webhook replays.
2. **Single-Worker Dev Saturation on Waiter Polling (`PERF-010`):** Under 12 parallel `GET /api/orders` requests hitting the single-worker `docker-compose.dev.yml` backend, latency serialized to `1626.7 ms` median / `1808.7 ms` max (and peaked at `4,430.1 ms` median in an earlier warm run), compared against `321.7 ms` median reported on multi-worker/lightweight load in commit `f0c9394cc`. Production deployments MUST use `docker-compose.prod.yml` (`UVICORN_WORKERS >= 2`, no `--reload`).
3. **Heavy `/staff/orders` SPA Telemetry Failure (`PERF-015`):** Loading `/staff/orders` in headless Chromium triggered repeated Angular dev-mode `NG0100` change-detection errors (`'35s ago' -> '36s ago'`) which fired `9x` `POST /api/client-errors` requests, each crashing backend SlowAPI response-header injection with `HTTP 500` (`BUG-020`).
