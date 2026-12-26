# Deployment Verification Report - Satisfecho POS

## Environment & Stack Separation
- **Development Compose:** `docker compose -f docker-compose.yml -f docker-compose.dev.yml --env-file config.env`
  - HAProxy exposes `0.0.0.0:4202` (`127.0.0.1:80->4202`) routing `/`, `/api`, and `/ws`.
  - `db` (PostgreSQL 18) and `redis` (Redis 7) bind exclusively to `127.0.0.1` (`127.0.0.1:5433:5432` and `127.0.0.1:6379:6379`) on localhost and are never exposed on `0.0.0.0`.
- **Production Compose:** `docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file config.env`
  - Enforces `PRODUCTION=true` on both `back` and `ws-bridge`, refusing boot on placeholder `SECRET_KEY` (`PROD_BAD_KEY_EXIT: 1`) or wildcard `CORS_ORIGINS=*` (`PROD_WILDCARD_CORS_EXIT: 1`).
  - HAProxy terminates TLS on `80`/`443` (`haproxy/haproxy.prod.cfg`); `back`, `front`, and `ws-bridge` expose zero direct host ports; `db` and `redis` remain strictly internal/`127.0.0.1`.
  - All 6 services define `restart: unless-stopped`. `pos-postgres` and `pos-redis` include Docker `healthcheck` directives (`healthy` in `docker ps`); `back`, `ws-bridge`, `front`, and `haproxy` rely on HAProxy/application probes (`health=none` in compose).

## Security & Secret Hygiene Checks
- `config.env`, `.secrets`, and `deliverables/` are excluded by `.gitignore` (`git check-ignore -v`).
- Both India Razorpay gateway credentials and legacy Stripe/Revolut/fiscal columns encrypt secrets at rest using tenant-derived Fernet keys (`enc:v1:` via `encrypt_tenant_secret()`), return masked `*_set` flags in API settings responses, and redact credentials in GDPR exports (`tenant_lifecycle.py`).
- Self-hosted core operates with zero paid third-party subscriptions (Angular, FastAPI, PostgreSQL, Redis, HAProxy, open-source Python/npm libraries). Optional gateways (Stripe, Revolut, Razorpay) or Twilio SMS/WhatsApp incur provider transaction fees only if configured. Manual UPI QR (`upi://pay`) runs at zero license cost with mandatory manual staff settlement (`auto_confirmed=false`).

## Compose, Clean DB Init & Health Verification (2026-12-26)
- `docker compose -f docker-compose.yml -f docker-compose.dev.yml config --quiet`: exit `0`
- `docker compose -f docker-compose.yml -f docker-compose.prod.yml config --quiet`: exit `0`
- **Isolated Clean Database Init:** Temporary DB `pos_virgin_check` initialized from scratch with `create_db_and_tables()` + `python -m app.migrate` yielded `185|20261226100000` (`VIRGIN_TABLES_OK`), then dropped cleanly.
- **Live Health Probes:** `pos-redis PING -> PONG`; `GET /en/` HTTP `200`; `GET /api/health` HTTP `200`; `GET /api/health/db` returned `200 {"status":"ok","database":"connected","schema_version":20261226100000}`.
- **Live Broker Restart:** `docker restart pos-ws-bridge` during active E2E checkout re-established guest `/menu/:token` and Kitchen display live event delivery automatically within the backoff window without page reload.

## Backup, Restore & Non-Destructive Verification Scripts
- [scripts/backup-db.sh](../scripts/backup-db.sh): creates compressed PostgreSQL custom archive (`.dump`), computes `.sha256` checksum, checks TOC via `pg_restore --list`, and optionally triggers full restore verification.
- [scripts/restore-db.sh](../scripts/restore-db.sh): validates `.sha256` and archive TOC before restoring with `--clean --if-exists --no-owner --no-privileges`, guarded behind `--yes`.
- [scripts/verify-backup.sh](../scripts/verify-backup.sh): non-destructively creates an isolated temporary database inside `pos-postgres`, restores the archive, validates `schema_version` (`>= 180`) and core POS tables, and drops the temporary DB via `EXIT` trap.
- **Verified Live Output (2026-12-26, 185 migrations):** `BACKUP_VERIFY_OK migrations=185 tenants=34 users=35 products=12 tables=32 orders=18 assistance=4 ledger=0` (SHA-256 `OK`).

## AGPL-3.0 Compliance
- Existing `LICENSE` (GNU Affero General Public License v3.0), copyright notices, and contributor notices remain intact across backend, frontend, and documentation.
- All new features preserve corresponding source availability and introduce zero incompatible proprietary runtime dependencies into the core POS.
