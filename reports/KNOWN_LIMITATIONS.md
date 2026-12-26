# Satisfecho POS - Known Limitations & Non-Blocking Disclosures

Last Updated: 2026-12-26 (`f0c9394cc`)

This document records remaining non-blocking warnings, design policies, and operator prerequisites after resolving `LIM-001` through `LIM-005` (`BUG-018` full rerun, `#36` Punjabi/responsive sweep, frontend auth specs, `GET /orders` batching, and Docker healthchecks/prod workers).

| ID | Category | Disclosed Limitation / Observation | Impact & Operator Mitigation |
|---|---|---|---|
| LIM-006 | Angular Bundle Budget & Compiler Warnings | `ng build` exits `0` cleanly, but reports initial bundle size `542.64 kB` (`+42.64 kB` over `500 kB` budget), `menu.component.scss` `48.88 kB` (`+8.88 kB` over `40 kB`), `dijkstrajs` CommonJS bailout warning (`qrcode`), and pre-existing `NG8113` unused `TranslateDirective` warnings. | Non-blocking build warnings; lazy-splitting QR/chart modules and pruning unused directive imports restores sub-500 kB initial budget. |
| LIM-007 | Manual UPI Verification Policy | Manual UPI QR (`upi://pay`) generates zero-cost amount-encoded VPA deep-links and explicitly sets `status="pending_verification"` (`auto_confirmed=false`). It does NOT auto-confirm UPI payments without webhook-backed Razorpay or manual cashier verification. | Intended fraud-prevention design; configure optional Razorpay webhook keys per tenant when automated UPI confirmation is desired. |
| LIM-008 | Legacy Pre-Migration Secret Rows | Migration `20261226100000` encrypts Stripe/Revolut/fiscal secrets on save (`enc:v1:`); untouched historical tenant rows created prior to upgrade stay backward-compatible plaintext until re-saved or rotated. | Re-save legacy gateway settings or rotate keys; keep disk and backup encryption enabled on production hosts. |
| LIM-009 | Environment-Skipped Backend Tests (`4/1015`) | Inside `pos-back`, 3 print-agent tests skip because host `scripts/print-agent` is outside the container mount, and 1 SMS win-back test skips when Twilio credentials are unset. | Normal containerized environment boundaries; print-agent tests run directly on the repo host if needed. |
| LIM-010 | Operator-Supplied Production Inputs | Public deployment requires site-specific operator secrets/infra outside Git (`config.env` generated `SECRET_KEY` / `REFRESH_SECRET_KEY`, `CORS_ORIGINS`, TLS certificates, SMTP credentials, optional Stripe/Revolut/Razorpay keys, off-site backup target). | See `PRODUCTION_READINESS.md` Section 3 checklist before cutover. |
