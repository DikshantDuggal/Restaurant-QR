# Deployment Verification Report - Satisfecho POS

## Environment & Stack Separation
- **Development Compose:** `docker compose -f docker-compose.yml -f docker-compose.dev.yml --env-file config.env`
  - HAProxy exposes `0.0.0.0:4202` (single entry point routing `/`, `/api`, `/ws`).
  - `db` (PostgreSQL 18) and `redis` (Redis 7) bind exclusively to `127.0.0.1` (`127.0.0.1:5433:5432` and `127.0.0.1:6379:6379`) on localhost and are never exposed on `0.0.0.0`.
- **Production Compose:** `docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file config.env`
  - Enforces `PRODUCTION=true` on both `back` and `ws-bridge`, refusing boot if `SECRET_KEY` or `REFRESH_SECRET_KEY` retain `CHANGE_THIS...` placeholders or if `CORS_ORIGINS=*`.
  - HAProxy terminates TLS on `80`/`443` via `haproxy/haproxy.prod.cfg` and certbot volumes; `front` uses `front/Dockerfile.prod` without publishing standalone host ports.

## Security & Secret Hygiene Checks
- `config.env` and `.secrets` are excluded by `.gitignore` (`git check-ignore -v config.env .secrets`).
- Tenant-level India Razorpay secrets (`razorpay_key_secret_encrypted`, `razorpay_webhook_secret_encrypted`) are stored encrypted with tenant-derived Fernet keys (`:payment_creds_fernet_v1`); legacy Stripe/Revolut/fiscal columns remain plaintext in DB for backward compatibility and are returned masked (`*_set` booleans) on settings endpoints and redacted in GDPR exports (operators should encrypt host volumes and off-site DB backups).
- Self-hosted core operates with zero paid third-party subscriptions (Angular, FastAPI, PostgreSQL, Redis, HAProxy, open-source Python/npm libraries). Optional payment gateways (Stripe, Revolut, Razorpay) or SMS/WhatsApp providers charge merchant transaction fees only if an operator chooses to configure them. Manual UPI QR (`upi://pay`) works at zero cost and strictly marks transactions pending until verified by staff in the POS.

## Compose, Migration & Health Verification
- `docker compose -f docker-compose.yml -f docker-compose.dev.yml config --quiet`: exit `0`
- `docker compose -f docker-compose.yml -f docker-compose.prod.yml config --quiet`: exit `0`
- Live containers (`pos-postgres`, `pos-redis`, `pos-back`, `pos-ws-bridge`, `pos-haproxy`, `pos-front`): healthy.
- Migrations (`python -m app.migrate`): all 184 SQL migrations through `20261225104500_india_upi_razorpay.sql` applied cleanly.

## Backup, Restore & Non-Destructive Verification Scripts
- Added [scripts/backup-db.sh](../scripts/backup-db.sh): creates compressed PostgreSQL custom archive (`.dump`), computes `.sha256` checksum, checks TOC via `pg_restore --list`, and optionally triggers full restore verification.
- Added [scripts/restore-db.sh](../scripts/restore-db.sh): validates `.sha256` and archive TOC before restoring with `--clean --if-exists --no-owner --no-privileges`, guarded behind `--yes`.
- Added [scripts/verify-backup.sh](../scripts/verify-backup.sh): non-destructively creates an isolated temporary database inside `pos-postgres`, restores the archive, validates `schema_version` (`>= 180`) and core POS tables (`tenant`, `user`, `product`, `table`, `order`, `guest_assistance_request`, `inventory_order_ledger`), and drops the temporary database cleanly via `EXIT` trap.
- **Verified live execution** against running `pos-postgres`: see latest recorded output in [TEST_RESULTS.md](TEST_RESULTS.md).

## AGPL-3.0 Compliance
- Existing `LICENSE` (GNU Affero General Public License v3.0), copyright notices, and contributor notices remain intact across backend, frontend, and documentation.
- All new features preserve corresponding source availability and avoid incompatible proprietary runtime SDK requirements in the core POS.
