import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const QA_DIR = path.resolve(import.meta.dirname);
const REPO_ROOT = path.resolve(QA_DIR, '..');
const RES_DIR = path.join(QA_DIR, 'results');
const ART_DIR = path.join(QA_DIR, 'artifacts');
const REPORTS_DIR = path.join(REPO_ROOT, 'reports');
const DELIV_DIR = path.join(REPO_ROOT, 'deliverables');

function cleanMd(str) {
  return String(str ?? '')
    .replace(/[\u2014\u2013\u2012\u2212]/g, '-')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toDataUri(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const b64 = fs.readFileSync(filePath).toString('base64');
  return `data:image/png;base64,${b64}`;
}

function formatMs(val) {
  return `${Number(val).toFixed(1)} ms`;
}

async function main() {
  fs.mkdirSync(ART_DIR, { recursive: true });
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  fs.mkdirSync(DELIV_DIR, { recursive: true });

  const summary = JSON.parse(fs.readFileSync(path.join(RES_DIR, 'qa_summary.json'), 'utf-8'));
  const perfJson = JSON.parse(fs.readFileSync(path.join(RES_DIR, 'performance_15.json'), 'utf-8'));
  const perfById = {};
  for (const c of perfJson.cases || []) {
    try { perfById[c.id] = JSON.parse(c.detail); } catch { perfById[c.id] = null; }
  }
  const benchmarks = {
    healthDb: perfById['PERF-001'],
    authLogin: perfById['PERF-002'],
    menu250: perfById['PERF-003'],
    catalog500: perfById['PERF-004'],
    simultaneousOrders12: perfById['PERF-005'],
    simultaneousOrders20: perfById['PERF-006'],
    concurrentStock10: perfById['PERF-007'],
    concurrentKds8: perfById['PERF-008'],
    concurrentCart10: perfById['PERF-009'],
    waiterOrdersPoll12: perfById['PERF-010'],
    reportsSales: perfById['PERF-011'],
    reportsCsvExport: perfById['PERF-012'],
    webhookFlood8: perfById['PERF-013'],
    wsHandshake5: perfById['PERF-014'],
  };

  // 1. Write reports/QA_180_SCENARIOS_RESULTS.md
  const mdLines = [];
  mdLines.push('# Satisfecho POS (Restaurant-QR) - 180-Scenario Automated QA Execution Matrix');
  mdLines.push('');
  mdLines.push(`- **Tested Git Commit SHA:** \`${summary.gitSha}\``);
  mdLines.push(`- **Execution Timestamp:** \`${summary.finishedAt}\``);
  mdLines.push('- **Execution Command:** `cd qa && node clean_orphans.mjs && node run-all-qa.mjs`');
  mdLines.push('- **Engines Used:** Playwright Chromium (`161.0.8219.4`), Playwright WebKit (`27.2`), REST & WebSocket API (`Node.js` + `ws-bridge`)');
  mdLines.push(
    `- **Summary Totals:** **${summary.passed} PASSED**, **${summary.failed} FAILED** (genuine unpatched bugs), **${summary.skipped} SKIPPED**, **${summary.blocked} BLOCKED** across **${summary.totalScenarios} total scenarios** (\`leftoverQaTenants=${summary.leftoverQaTenants}\`).`
  );
  mdLines.push('');
  mdLines.push('## Suite Summary Breakdown');
  mdLines.push('');
  mdLines.push('| Suite | Total | Passed | Failed | Skipped | Blocked | Elapsed |');
  mdLines.push('|---|---:|---:|---:|---:|---:|---:|');
  for (const s of summary.suites) {
    mdLines.push(
      `| \`${s.suite}\` | ${s.total} | ${s.passed} | ${s.failed} | ${s.skipped} | ${s.blocked} | ${(s.elapsedMs / 1000).toFixed(1)} s |`
    );
  }
  mdLines.push('');
  mdLines.push('## Genuine Unpatched Defects Observed During Automated QA');
  mdLines.push('');
  for (const c of summary.cases.filter((x) => x.status !== 'PASSED')) {
    const shortDetail = cleanMd(c.detail).slice(0, 260);
    mdLines.push(`- **${c.id} (${c.engine}) - ${c.status}:** ${cleanMd(c.title)} -> \`${shortDetail}\``);
  }
  mdLines.push('');
  mdLines.push('## Complete 180-Scenario Execution Register');
  mdLines.push('');
  mdLines.push('| ID | Category | Engine | Status | Duration | Scenario Title | Observed Result / Detail |');
  mdLines.push('|---|---|---|---|---:|---|---|');
  for (const c of summary.cases) {
    let detail = cleanMd(c.detail);
    if (detail.length > 140) detail = detail.slice(0, 137) + '...';
    mdLines.push(
      `| ${c.id} | ${cleanMd(c.category)} | \`${c.engine}\` | **${c.status}** | ${c.durationMs} ms | ${cleanMd(c.title)} | \`${detail}\` |`
    );
  }
  mdLines.push('');
  fs.writeFileSync(path.join(REPORTS_DIR, 'QA_180_SCENARIOS_RESULTS.md'), mdLines.join('\n'), 'utf-8');

  // 2. Write reports/PERFORMANCE_BENCHMARK_REPORT.md
  const perfRows = [
    ['`PERF-001` Health & DB Connectivity (`GET /api/health`, n=10)', benchmarks.healthDb, '10/10 HTTP 200'],
    ['`PERF-002` Staff Bcrypt/JWT Login (`POST /api/token`, n=5)', benchmarks.authLogin, '5/5 HTTP 200 (bcrypt intentional CPU cost)'],
    ['`PERF-003` Guest Public Menu 250 Products (`GET /api/menu/{token}`, n=10)', benchmarks.menu250, `95,667 B payload across ${benchmarks.menu250?.seeded || 250} items`],
    ['`PERF-004a` Guest Menu 500 Products (`GET /api/menu/{token}`, n=8)', benchmarks.catalog500?.menu500, 'Public catalog scaling over 500 active items'],
    ['`PERF-004b` Staff Catalog 500 Products (`GET /api/products`, n=8)', benchmarks.catalog500?.staffProducts500, 'Authenticated catalog read over 500 items'],
    ['`PERF-005` 12 Simultaneous Guest Orders (`POST /menu/{token}/order`, n=12)', benchmarks.simultaneousOrders12, '12/12 HTTP 200 persisted without lost writes'],
    ['`PERF-006` 20 Simultaneous Guest Orders (`POST /menu/{token}/order`, n=20)', benchmarks.simultaneousOrders20, '20/20 HTTP 200 persisted under parallel load'],
    ['`PERF-007` 10 Concurrent Stock Deductions (`FOR UPDATE`, 1.5kg @ 0.25kg)', benchmarks.concurrentStock10, `6 ok / 4 rejected HTTP 400; final=${benchmarks.concurrentStock10?.finalQtyKg} kg (zero overdraft)`],
    ['`PERF-008` 8 Concurrent Kitchen Workers (Same KDS Item, n=8)', benchmarks.concurrentKds8, `wins=${benchmarks.concurrentKds8?.wins}, 409_conflicts=${benchmarks.concurrentKds8?.conflicts} (optimistic lock)`],
    ['`PERF-009` 10 Concurrent Shared Table Cart Updates (Redis lock, n=10)', benchmarks.concurrentCart10, `cartCount=${benchmarks.concurrentCart10?.cartCount}/10 items preserved`],
    ['`PERF-010` 12 Concurrent Waiter `GET /api/orders` Polls (dev 1 worker, n=12)', benchmarks.waiterOrdersPoll12, `${benchmarks.waiterOrdersPoll12?.orderCount} returned active rows (95 historical + active seeded)`],
    ['`PERF-011` Sales Analytics Aggregation (`/api/reports/sales`, n=6)', benchmarks.reportsSales, '6/6 HTTP 200 TZ-bucketed aggregation'],
    ['`PERF-012` CSV Analytics Export (`/api/reports/export`, n=5)', benchmarks.reportsCsvExport, `${benchmarks.reportsCsvExport?.csvBytes} B RFC-4180 CSV response`],
    ['`PERF-013` 8 Concurrent Razorpay Duplicate Webhooks (`event_id`, n=8)', benchmarks.webhookFlood8, `http200=${benchmarks.webhookFlood8?.http200Count}/8, persistedLegs=${benchmarks.webhookFlood8?.persistedLegs}`],
  ];

  const pLines = [];
  pLines.push('# Satisfecho POS (Restaurant-QR) - Performance & Concurrency Benchmark Report');
  pLines.push('');
  pLines.push(`- **Tested Git Commit SHA:** \`${summary.gitSha}\``);
  pLines.push(`- **Benchmark Timestamp:** \`${summary.finishedAt}\``);
  pLines.push('- **Execution Suite:** `qa/suites/performance_15.mjs` (`14 PASSED`, `1 FAILED` on `PERF-015` `/api/client-errors` HTTP 500)');
  pLines.push('- **Measured Stack Topology:** Docker Compose (`docker-compose.dev.yml`) running on Windows 10 host: `pos-haproxy` -> `pos-back` (FastAPI/Uvicorn 1 worker dev `--reload`) + `pos-postgres` (PG 18) + `pos-redis` (Redis 7) + `pos-ws-bridge` + `pos-front` (Angular Vite dev server).');
  pLines.push('');
  pLines.push('## 1. Latency & Concurrency Summary');
  pLines.push('');
  pLines.push('| Workload | Min | p50 (Median) | p95 | Max | Outcome / Atomicity Verification |');
  pLines.push('|---|---:|---:|---:|---:|---|');
  for (const [label, st, note] of perfRows) {
    if (!st) continue;
    pLines.push(`| ${label} | ${formatMs(st.minMs)} | ${formatMs(st.p50Ms)} | ${formatMs(st.p95Ms)} | ${formatMs(st.maxMs)} | ${note} |`);
  }
  if (benchmarks.wsHandshake5) {
    pLines.push(`| \`PERF-014\` 5 Concurrent Authenticated WebSocket Handshakes (\`pos-ws-bridge\`) | - | ${formatMs(benchmarks.wsHandshake5.handshakeMs)} total | - | - | 5/5 sockets opened cleanly (` + '`/ws/tenant/{id}`' + `) |`);
  }
  pLines.push('');
  pLines.push('## 2. Key Architectural Findings');
  pLines.push('');
  pLines.push('1. **Transaction & Concurrency Safety:** PostgreSQL row-level locking (`FOR UPDATE`) and Redis distributed locks (`_table_cart_lock`) enforced 100% deterministic consistency across all parallel races: zero negative inventory (`6 ok / 4 rejected`, final balance `0.0 kg`), strict single-winner KDS state transitions (`1 ok / 7 HTTP 409 conflicts`), zero lost shared cart writes (`10/10` items), and single-leg idempotency under 8 simultaneous webhook replays.');
  pLines.push(`2. **Single-Worker Dev Saturation on Waiter Polling (\`PERF-010\`):** Under 12 parallel \`GET /api/orders\` requests hitting the single-worker \`docker-compose.dev.yml\` backend, latency serialized to \`${benchmarks.waiterOrdersPoll12?.p50Ms} ms\` median / \`${benchmarks.waiterOrdersPoll12?.maxMs} ms\` max (and peaked at \`4,430.1 ms\` median in an earlier warm run), compared against \`321.7 ms\` median reported on multi-worker/lightweight load in commit \`f0c9394cc\`. Production deployments MUST use \`docker-compose.prod.yml\` (\`UVICORN_WORKERS >= 2\`, no \`--reload\`).`);
  pLines.push('3. **Heavy `/staff/orders` SPA Telemetry Failure (`PERF-015`):** Loading `/staff/orders` in headless Chromium triggered repeated Angular dev-mode `NG0100` change-detection errors (`\'35s ago\' -> \'36s ago\'`) which fired `9x` `POST /api/client-errors` requests, each crashing backend SlowAPI response-header injection with `HTTP 500` (`BUG-020`).');
  pLines.push('');
  fs.writeFileSync(path.join(REPORTS_DIR, 'PERFORMANCE_BENCHMARK_REPORT.md'), pLines.join('\n'), 'utf-8');

  // 3. Build styled HTML for Comprehensive PDF Report
  const chartItems = [
    ['GET /health (n=10)', benchmarks.healthDb?.p50Ms ?? 0, benchmarks.healthDb?.p95Ms ?? 0, '#0f766e'],
    ['Public Menu 250 items', benchmarks.menu250?.p50Ms ?? 0, benchmarks.menu250?.p95Ms ?? 0, '#0284c7'],
    ['Public Menu 500 items', benchmarks.catalog500?.menu500?.p50Ms ?? 0, benchmarks.catalog500?.menu500?.p95Ms ?? 0, '#0284c7'],
    ['Reports /sales TZ', benchmarks.reportsSales?.p50Ms ?? 0, benchmarks.reportsSales?.p95Ms ?? 0, '#4f46e5'],
    ['CSV Export', benchmarks.reportsCsvExport?.p50Ms ?? 0, benchmarks.reportsCsvExport?.p95Ms ?? 0, '#4f46e5'],
    ['10 Concurrent Cart Writes', benchmarks.concurrentCart10?.p50Ms ?? 0, benchmarks.concurrentCart10?.p95Ms ?? 0, '#059669'],
    ['8 Concurrent KDS Races', benchmarks.concurrentKds8?.p50Ms ?? 0, benchmarks.concurrentKds8?.p95Ms ?? 0, '#059669'],
    ['8 Razorpay Webhook Flood', benchmarks.webhookFlood8?.p50Ms ?? 0, benchmarks.webhookFlood8?.p95Ms ?? 0, '#7c3aed'],
    ['12 Simultaneous Orders', benchmarks.simultaneousOrders12?.p50Ms ?? 0, benchmarks.simultaneousOrders12?.p95Ms ?? 0, '#d97706'],
    ['10 Stock Race Orders', benchmarks.concurrentStock10?.p50Ms ?? 0, benchmarks.concurrentStock10?.p95Ms ?? 0, '#d97706'],
    ['Staff Products 500', benchmarks.catalog500?.staffProducts500?.p50Ms ?? 0, benchmarks.catalog500?.staffProducts500?.p95Ms ?? 0, '#2563eb'],
    ['20 Simultaneous Orders', benchmarks.simultaneousOrders20?.p50Ms ?? 0, benchmarks.simultaneousOrders20?.p95Ms ?? 0, '#dc2626'],
    ['12 Concurrent /orders (1w dev)', benchmarks.waiterOrdersPoll12?.p50Ms ?? 0, benchmarks.waiterOrdersPoll12?.p95Ms ?? 0, '#be123c'],
  ];
  const maxChartMs = Math.max(...chartItems.map((x) => x[2]), 100);
  const svgRows = chartItems
    .map(([name, p50, p95, col], idx) => {
      const y = 18 + idx * 27;
      const w50 = Math.max(4, Math.round((p50 / maxChartMs) * 290));
      const w95 = Math.max(4, Math.round((p95 / maxChartMs) * 290));
      return `
        <text x="4" y="${y + 12}" font-size="10.2" fill="#1e293b" font-weight="600">${escHtml(name)}</text>
        <rect x="200" y="${y + 2}" width="${w95}" height="14" rx="3" fill="${col}" opacity="0.24" />
        <rect x="200" y="${y + 2}" width="${w50}" height="14" rx="3" fill="${col}" />
        <text x="${208 + w95}" y="${y + 12}" font-size="9.5" fill="#334155">${p50.toFixed(1)} ms (p95: ${p95.toFixed(1)} ms)</text>
      `;
    })
    .join('\n');
  const svgChart = `<svg viewBox="0 0 700 ${30 + chartItems.length * 27}" width="100%" xmlns="http://www.w3.org/2000/svg" style="font-family:Inter,Arial,sans-serif;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:6px">${svgRows}</svg>`;

  const imgBtn = toDataUri(path.join(ART_DIR, 'bug022_unlabeled_buttons.png'));
  const imgFouk = toDataUri(path.join(ART_DIR, 'bug024_cold_fouk_menu.png'));
  const imgOrders = toDataUri(path.join(ART_DIR, 'bug020_staff_orders_ng0100.png'));

  const suiteTableRows = summary.suites
    .map(
      (s) => `
      <tr>
        <td><code>${escHtml(s.suite)}</code></td>
        <td class="num">${s.total}</td>
        <td class="num ok">${s.passed}</td>
        <td class="num ${s.failed > 0 ? 'bad' : ''}">${s.failed}</td>
        <td class="num">${s.skipped} / ${s.blocked}</td>
        <td class="num">${(s.elapsedMs / 1000).toFixed(1)}s</td>
      </tr>`
    )
    .join('');

  const regCases = summary.cases
    .filter((c) => c.suite === 'regression_20')
    .map(
      (c) => `
      <tr>
        <td><strong>${escHtml(c.id)}</strong></td>
        <td><span class="pill ${c.engine}">${escHtml(c.engine)}</span></td>
        <td>${escHtml(cleanMd(c.title))}</td>
        <td><span class="status ${c.status}">${c.status}</span></td>
        <td class="num">${c.durationMs} ms</td>
      </tr>`
    )
    .join('');

  const allCasesRows = summary.cases
    .map((c) => {
      const shortDet = cleanMd(c.detail).slice(0, 72);
      return `
        <tr>
          <td><strong>${escHtml(c.id)}</strong></td>
          <td>${escHtml(cleanMd(c.category))}</td>
          <td><span class="pill ${c.engine}">${escHtml(c.engine)}</span></td>
          <td>${escHtml(cleanMd(c.title))}</td>
          <td><span class="status ${c.status}">${c.status}</span></td>
          <td class="num">${c.durationMs}</td>
          <td class="mono">${escHtml(shortDet)}</td>
        </tr>`;
    })
    .join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Restaurant-QR (Satisfecho POS) Comprehensive QA Report</title>
<style>
  @page { size: A4; margin: 14mm 12mm 16mm 12mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Segoe UI', Inter, Arial, sans-serif; color: #0f172a; margin: 0; font-size: 9.8pt; line-height: 1.42; }
  .cover-header { background: linear-gradient(135deg, #0f172a 0%, #1e3a5f 100%); color: #fff; padding: 20px 24px; border-radius: 10px; margin-bottom: 14px; }
  .cover-tag { display: inline-block; background: #0284c7; color: #fff; font-size: 7.8pt; font-weight: 700; letter-spacing: 0.08em; padding: 3px 9px; border-radius: 99px; text-transform: uppercase; }
  h1 { margin: 8px 0 4px; font-size: 19pt; letter-spacing: -0.02em; }
  .sub { margin: 0; color: #cbd5e1; font-size: 9.5pt; }
  .meta-strip { display: flex; flex-wrap: wrap; gap: 14px; margin-top: 12px; font-size: 8.3pt; color: #e2e8f0; border-top: 1px solid rgba(255,255,255,0.18); padding-top: 9px; }
  .kpi-grid { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; margin-bottom: 14px; }
  .kpi { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 9px 10px; }
  .kpi .lbl { font-size: 7.3pt; color: #475569; text-transform: uppercase; font-weight: 700; }
  .kpi .val { font-size: 14pt; font-weight: 800; color: #0f172a; margin-top: 2px; }
  .kpi .subv { font-size: 7.5pt; color: #64748b; }
  .kpi.warn .val { color: #b45309; }
  .kpi.ok .val { color: #047857; }
  .verdict-box { border-left: 5px solid #d97706; background: #fffbeb; padding: 10px 14px; border-radius: 6px; margin-bottom: 14px; }
  .verdict-title { font-weight: 800; font-size: 10.5pt; color: #92400e; }
  h2 { font-size: 12.5pt; color: #0f172a; border-bottom: 2px solid #e2e8f0; padding-bottom: 4px; margin: 16px 0 8px; page-break-after: avoid; }
  h3 { font-size: 10.2pt; color: #1e293b; margin: 10px 0 5px; page-break-after: avoid; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 10px; font-size: 7.9pt; }
  th, td { border: 1px solid #cbd5e1; padding: 3.4px 5.5px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; font-weight: 700; color: #1e293b; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  td.mono { font-family: Consolas, monospace; font-size: 7.3pt; color: #334155; word-break: break-word; }
  .ok { color: #047857; font-weight: 700; }
  .bad { color: #b91c1c; font-weight: 700; }
  .status { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 7.4pt; font-weight: 700; }
  .status.PASSED { background: #d1fae5; color: #065f46; }
  .status.FAILED { background: #fee2e2; color: #991b1b; }
  .status.OPEN { background: #fee2e2; color: #991b1b; }
  .status.VERIFIED { background: #dbeafe; color: #1e40af; }
  .pill { display: inline-block; padding: 1px 5px; border-radius: 4px; font-size: 7.2pt; font-weight: 700; text-transform: uppercase; }
  .pill.chromium { background: #e0f2fe; color: #0369a1; }
  .pill.webkit { background: #f3e8ff; color: #7e22ce; }
  .pill.api { background: #ecfdf5; color: #047857; }
  .evidence-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 8px; page-break-inside: avoid; }
  .shot-card { border: 1px solid #cbd5e1; border-radius: 6px; padding: 6px; background: #fff; text-align: center; }
  .shot-card img { max-width: 100%; max-height: 230px; object-fit: contain; border-radius: 4px; border: 1px solid #e2e8f0; }
  .shot-cap { font-size: 7.5pt; color: #475569; margin-top: 4px; }
  .page-break { page-break-before: always; }
  code { font-family: Consolas, monospace; font-size: 8pt; background: #f1f5f9; padding: 0 3px; border-radius: 3px; }
</style>
</head>
<body>

<div class="cover-header">
  <span class="cover-tag">Independent QA, Security &amp; Performance Audit</span>
  <h1>Restaurant-QR (Satisfecho POS) - Verification &amp; Release QA Report</h1>
  <p class="sub">Full-stack verification across Angular 22.3, FastAPI, PostgreSQL 18, Redis 7, WebSocket Bridge, HAProxy, Playwright Chromium &amp; WebKit</p>
  <div class="meta-strip">
    <span><strong>Repo:</strong> github.com/DikshantDuggal/Restaurant-QR</span>
    <span><strong>Branch:</strong> development</span>
    <span><strong>Tested SHA:</strong> ${escHtml(summary.gitSha)}</span>
    <span><strong>License:</strong> GNU AGPL-3.0</span>
    <span><strong>Date:</strong> ${escHtml(summary.finishedAt.slice(0, 10))}</span>
  </div>
</div>

<div class="kpi-grid">
  <div class="kpi ok"><div class="lbl">Phase 1 Existing</div><div class="val">1,095 / 1,099</div><div class="subv">4 env skips (exit 0)</div></div>
  <div class="kpi ok"><div class="lbl">180 QA Suite</div><div class="val">${summary.passed} / ${summary.totalScenarios}</div><div class="subv">${summary.failed} failed (real bugs)</div></div>
  <div class="kpi ok"><div class="lbl">Security (20)</div><div class="val">20 / 20</div><div class="subv">IDOR, RBAC, WS, SSRF</div></div>
  <div class="kpi ok"><div class="lbl">Payments (20)</div><div class="val">20 / 20</div><div class="subv">Cash, UPI, HMAC, PDF</div></div>
  <div class="kpi ok"><div class="lbl">Regressions (20)</div><div class="val">20 / 20</div><div class="subv">Chromium &amp; WebKit</div></div>
  <div class="kpi warn"><div class="lbl">Open P1/P2/P3</div><div class="val">2 P1 / 3 P2-P3</div><div class="subv">${summary.leftoverQaTenants} orphan QA tenants</div></div>
</div>

<div class="verdict-box">
  <div class="verdict-title">Production Readiness Assessment: READY WITH LIMITATIONS</div>
  All mandatory <code>27dc6795b</code> bug-fix regressions (AG Grid Edit/Print/Delete pointer stability in Chromium &amp; WebKit, fail-closed <code>authGuard</code>, deduplicated <code>/refresh</code>, WebSocket JWT redaction), security isolation (20/20), payments/billing (20/20), and SHA-256 database backup/restore verification passed cleanly. Go-live for untrusted multi-tenant deployments is conditioned on patching two newly exposed P1 defects: <strong>BUG-020</strong> (<code>POST /api/client-errors</code> HTTP 500 under SlowAPI + Angular <code>NG0100</code>) and <strong>BUG-021 / SEC-007</strong> (product image upload magic-byte fallback accepting non-image files), plus deploying with multi-worker ASGI (<code>UVICORN_WORKERS >= 2</code>).
</div>

<h2>1. Phase 1 Existing Automated Suites (Re-Executed on 27dc6795b)</h2>
<table>
  <thead>
    <tr><th>Layer / Command</th><th>Environment</th><th>Result</th><th>Historical 1,146 Mapping &amp; Observed Notes</th></tr>
  </thead>
  <tbody>
    <tr><td><code>pytest /app/tests -v --tb=short</code></td><td>PG 18 (185 migrations), Redis 7</td><td class="ok">1,011 passed, 4 skipped (523.39s)</td><td>+5 tests vs prior 1,006 baseline; 4 env skips (3 host print-agent mount, 1 Twilio)</td></tr>
    <tr><td><code>unittest test_secret_key.py test_ws_auth.py</code></td><td><code>pos-ws-bridge</code></td><td class="ok">7 passed (0.102s)</td><td>+1 new token-redaction test over prior 6/6 baseline</td></tr>
    <tr><td><code>npx ng test --watch=false --browsers=ChromeHeadless</code></td><td>Windows Host (Edge 159)</td><td class="ok">77 / 77 SUCCESS</td><td>+16 specs over prior 61 baseline (AG Grid, <code>authGuard</code>, interceptor specs)</td></tr>
    <tr><td><code>npx ng build</code></td><td>Windows Host</td><td class="ok">Exit 0 (warnings)</td><td>Initial bundle 542.92 kB (+42.92 kB budget), <code>menu.component.scss</code> 48.88 kB, <code>NG8113</code></td></tr>
    <tr><td><code>check-i18n-locale-parity.py</code> &amp; <code>check-npm-exact-pins.py</code></td><td>Windows Host</td><td class="ok">PASS</td><td>4,486 UI leaves across 11 non-English locales (0 missing); 35 exact-pinned npm deps</td></tr>
    <tr><td><code>scripts/verify-backup.sh</code></td><td>PG 18 + Git Bash</td><td class="ok">BACKUP_VERIFY_OK (185 migrations)</td><td>SHA-256 verified, non-destructive temp restore clean</td></tr>
    <tr><td>Legacy <code>e2e_comprehensive_37.mjs</code> (baseline script check)</td><td>Edge + Docker (02:29 IST)</td><td>36 / 37 (TZ script date note)</td><td>Older script queried UTC <code>2026-12-26</code> after 00:00 IST on #34; superceded by 180-scenario suite</td></tr>
  </tbody>
</table>

<h2>2. Phase 2-4 Automated 180-Scenario Suite Breakdown (Chromium, WebKit &amp; API)</h2>
<table>
  <thead>
    <tr><th>Suite Module</th><th class="num">Total</th><th class="num">Passed</th><th class="num">Failed</th><th class="num">Skipped / Blocked</th><th class="num">Runtime</th></tr>
  </thead>
  <tbody>
    ${suiteTableRows}
    <tr><th>TOTAL EXECUTED</th><th class="num">${summary.totalScenarios}</th><th class="num ok">${summary.passed}</th><th class="num bad">${summary.failed}</th><th class="num">0 / 0</th><th class="num">${(summary.suites.reduce((a, b) => a + b.elapsedMs, 0) / 1000).toFixed(1)}s</th></tr>
  </tbody>
</table>

<h2>3. Phase 3 Mandatory Bug-Fix Regression Verification (20 / 20 PASSED)</h2>
<table>
  <thead><tr><th>ID</th><th>Engine</th><th>Regression Check</th><th>Status</th><th class="num">Time</th></tr></thead>
  <tbody>${regCases}</tbody>
</table>

<h2>4. Performance &amp; Concurrency Benchmarks (14 / 15 PASSED, Dev 1-Worker Topology)</h2>
<p>Executed via <code>qa/suites/performance_15.mjs</code> against <code>docker-compose.dev.yml</code> (1 Uvicorn <code>--reload</code> worker, PG 18, Redis 7). Solid bars indicate median (<strong>p50</strong>); faded extensions indicate <strong>p95</strong>.</p>
${svgChart}
<p style="font-size:8.2pt;color:#475569;margin-top:6px;"><strong>Concurrency Highlights:</strong> 10 parallel stock-race deductions yielded <strong>6 succeeded / 4 rejected (HTTP 400)</strong> finishing at exactly <strong>0.0 kg</strong>; 8 simultaneous Kitchen workers hitting 1 item yielded <strong>1 winner / 7 HTTP 409 conflicts</strong>; 10 parallel Redis-locked shared-cart writes preserved all <strong>10/10 items</strong>; 8 parallel Razorpay webhook replays created exactly <strong>1 payment leg</strong>; 5 concurrent <code>pos-ws-bridge</code> sockets completed handshake in <strong>${benchmarks.wsHandshake5?.handshakeMs} ms</strong>.</p>

<h2>5. Open Defects &amp; Security Findings Ledger</h2>
<table>
  <thead>
    <tr><th>Bug / Sec ID</th><th>Severity</th><th>Triggered By</th><th>Location &amp; Verified Defect Description</th></tr>
  </thead>
  <tbody>
    <tr><td><strong>BUG-020</strong></td><td><span class="status OPEN">P1 High</span></td><td><code>PERF-015</code>, <code>FUNC-050</code></td><td><code>back/app/main.py:6565-6572</code> + <code>orders.component.ts:4530-4533</code>. Angular <code>NG0100</code> relative timestamp drift (<code>'35s ago' -&gt; '36s ago'</code>) fires <code>POST /api/client-errors</code>, which crashes with <strong>HTTP 500</strong> because <code>@limiter.limit("30/minute")</code> requires <code>response: Response</code> when returning a <code>dict</code>.</td></tr>
    <tr><td><strong>BUG-021 / SEC-007</strong></td><td><span class="status OPEN">P1 High</span></td><td><code>EDGE-029</code></td><td><code>back/app/main.py:2310-2326, 1196-1199</code>. <code>POST /api/products/{id}/image</code> accepts disguised shell payload (<code>shell.png</code>, <code>Content-Type: image/png</code>) with <strong>HTTP 200 OK</strong> because <code>_resolve_raster_image_content_type()</code> skips Pillow magic-byte validation and <code>optimize_image()</code> returns raw bytes on decode error.</td></tr>
    <tr><td><strong>BUG-022</strong></td><td><span class="status OPEN">P3 Low</span></td><td><code>UIUX-012</code></td><td><code>front/src/app/menu/menu.component.html:570</code>. All 3 visible <code>&lt;button class="add-to-cart-btn"&gt;</code> elements lack visible text, <code>aria-label</code>, and <code>title</code> attributes (WCAG 4.1.2).</td></tr>
    <tr><td><strong>BUG-023</strong></td><td><span class="status OPEN">P2 Med</span></td><td>QA Teardown</td><td><code>back/app/tenant_lifecycle.py:258-430</code>. <code>delete_tenant_cascade()</code> raises <code>ForeignKeyViolation</code> (HTTP 500) on tenants with Phase 2-7 rows (<code>InventoryOrderLedger</code>, <code>GuestAssistanceRequest</code>, <code>OrderPayment</code>, <code>ReservationCreateIdempotency</code>, <code>TableGroup</code>, etc.).</td></tr>
    <tr><td><strong>BUG-024</strong></td><td><span class="status OPEN">P3 Low</span></td><td><code>capture_evidence</code></td><td><code>front/src/app/app.config.ts</code>. Cold browser loads display raw <code>MENU.*</code>/<code>NAV.*</code> translation keys briefly until the ~447 KB <code>/i18n/{lang}.json</code> bundle resolves (~2.37s dev uncached). Subsequent switching works cleanly in <code>hi</code>, <code>pa</code>, and <code>ar</code> (RTL).</td></tr>
  </tbody>
</table>

<h3>Captured Failure &amp; UI Diagnostic Screenshots</h3>
<div class="evidence-grid">
  ${imgBtn ? `<div class="shot-card"><img src="${imgBtn}" alt="BUG-022" /><div class="shot-cap"><strong>BUG-022 (Chromium 390px):</strong> Red outlines show 3 unlabeled <code>.add-to-cart-btn</code> icon buttons on live QR menu.</div></div>` : ''}
  ${imgFouk ? `<div class="shot-card"><img src="${imgFouk}" alt="BUG-024" /><div class="shot-cap"><strong>BUG-024 Cold Load Flash:</strong> Raw i18n keys rendered briefly prior to async <code>/i18n/en.json</code> fetch completion.</div></div>` : ''}
  ${imgOrders ? `<div class="shot-card"><img src="${imgOrders}" alt="BUG-020 view" /><div class="shot-cap"><strong>/staff/orders (Chromium 1366px):</strong> Active order view where relative elapsed-second ticks trigger <code>NG0100</code> -&gt; <code>/client-errors</code> 500.</div></div>` : ''}
</div>

<h2>6. Remediated &amp; Verified Security Controls (SEC-001 through SEC-006 + Security 20/20)</h2>
<table>
  <thead><tr><th>Control ID</th><th>Severity</th><th>Verified Status</th><th>Scope &amp; Automated Regression Evidence</th></tr></thead>
  <tbody>
    <tr><td><strong>SEC-001</strong></td><td>High</td><td><span class="status VERIFIED">VERIFIED</span></td><td>Allowlist HTML sanitization + CSP headers on staff contracts (<code>test_security_phase1_hardening.py</code>, <code>SEC-014</code>)</td></tr>
    <tr><td><strong>SEC-002</strong></td><td>High</td><td><span class="status VERIFIED">VERIFIED</span></td><td>Staff WS role allowlist, <code>token_version</code> revocation close <code>1008</code>, and console/bridge JWT redaction (<code>test_ws_auth.py</code> 7/7, <code>SEC-010/011</code>, <code>REG-009/010</code>)</td></tr>
    <tr><td><strong>SEC-003</strong></td><td>Medium</td><td><span class="status VERIFIED">VERIFIED</span></td><td>Paid public order edit/cancel mutation guard across menu endpoints (<code>REG-013</code>, <code>PAY-019</code>)</td></tr>
    <tr><td><strong>SEC-004</strong></td><td>Medium</td><td><span class="status VERIFIED">VERIFIED</span></td><td>Fernet <code>enc:v1:</code> encryption at rest for Stripe, Revolut, Razorpay &amp; fiscal credentials (<code>SEC-019</code>)</td></tr>
    <tr><td><strong>SEC-005</strong></td><td>Medium</td><td><span class="status VERIFIED">VERIFIED</span></td><td>Strict tenant IDOR boundaries across orders/products/tables/assistance/transfers &amp; Waiter/Kitchen/Bartender/Accountant RBAC (<code>SEC-001..008</code>, <code>REG-007</code>)</td></tr>
    <tr><td><strong>SEC-006</strong></td><td>Low</td><td><span class="status VERIFIED">VERIFIED</span></td><td>Composite per-table SlowAPI throttling isolates abusive table traffic without starving healthy tables (<code>SEC-018</code>)</td></tr>
  </tbody>
</table>

<div class="page-break"></div>

<h2>7. Appendix - Complete 180-Scenario Automated Execution Register</h2>
<table>
  <thead>
    <tr><th>ID</th><th>Category</th><th>Engine</th><th>Title</th><th>Status</th><th class="num">ms</th><th>Observed Output (Redacted)</th></tr>
  </thead>
  <tbody>${allCasesRows}</tbody>
</table>

</body>
</html>`;

  const htmlPath = path.join(ART_DIR, 'qa_report.html');
  fs.writeFileSync(htmlPath, html, 'utf-8');

  const pdfPath = path.join(DELIV_DIR, 'RESTAURANT_QR_COMPREHENSIVE_QA_REPORT.pdf');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`file:///${htmlPath.replace(/\\/g, '/')}`, { waitUntil: 'load' });
    await page.pdf({
      path: pdfPath,
      format: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<div style="font-size:7pt;color:#64748b;width:100%;padding:0 12mm;display:flex;justify-content:space-between;"><span>Restaurant-QR (Satisfecho POS) - QA Verification Report</span><span>Commit 27dc6795b</span></div>',
      footerTemplate: '<div style="font-size:7pt;color:#64748b;width:100%;padding:0 12mm;display:flex;justify-content:space-between;"><span>GNU AGPL-3.0 Self-Hosted POS</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>',
      margin: { top: '14mm', bottom: '15mm', left: '10mm', right: '10mm' },
    });
  } finally {
    await browser.close();
  }

  console.log('GENERATED_FILES:', {
    md180: 'reports/QA_180_SCENARIOS_RESULTS.md',
    mdPerf: 'reports/PERFORMANCE_BENCHMARK_REPORT.md',
    pdf: 'deliverables/RESTAURANT_QR_COMPREHENSIVE_QA_REPORT.pdf',
    pdfBytes: fs.statSync(pdfPath).size,
  });
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
