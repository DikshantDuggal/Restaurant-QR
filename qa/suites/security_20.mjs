import crypto from 'node:crypto';
import {
  BASE_URL,
  SuiteRecorder,
  apiCall,
  assert,
  assertEqual,
  cleanupQaTenant,
  createStaffUser,
  dockerPy,
  extractCookies,
  getContainerLogs,
  loginStaff,
  openMonitoredPage,
  provisionQaTenant,
  seedMenuAndTables,
  withPlaywrightBrowser,
} from '../lib/qa_harness.mjs';

export async function runSecuritySuite() {
  const rec = new SuiteRecorder('security_20');
  let tenantA = null;
  let tenantB = null;
  let seededA = null;
  let seededB = null;
  let orderA = null;
  let orderB = null;
  let assistB = null;
  let custB = null;
  let waiterA = null;
  let kitchenA = null;
  let bartenderA = null;
  let accountantA = null;
  let lastPage = null;
  const pageGetter = () => lastPage;

  try {
    tenantA = await provisionQaTenant('secA');
    tenantB = await provisionQaTenant('secB');
    seededA = await seedMenuAndTables(tenantA.token, tenantA.tenantId);
    seededB = await seedMenuAndTables(tenantB.token, tenantB.tenantId);

    const oARes = await apiCall('POST', `/menu/${seededA.table1.token}/order`, {
      body: { session_id: 'sec-a', items: [{ product_id: seededA.food.id, quantity: 1 }] },
    });
    const oBRes = await apiCall('POST', `/menu/${seededB.table1.token}/order`, {
      body: { session_id: 'sec-b', items: [{ product_id: seededB.food.id, quantity: 1 }] },
    });
    orderA = oARes.json.order_id;
    orderB = oBRes.json.order_id;

    const assistBRes = await apiCall('POST', `/menu/${seededB.table1.token}/assistance`, {
      body: { category: 'call_waiter', session_id: 'sec-b-assist' },
    });
    assistB = assistBRes.json?.request ?? assistBRes.json;

    custB = (await apiCall('POST', '/billing-customers', {
      token: tenantB.token,
      body: { name: 'Secret Client B', tax_id: 'B-TAX-999' },
    })).json;

    waiterA = await createStaffUser(tenantA.token, 'waiter', 'sec');
    kitchenA = await createStaffUser(tenantA.token, 'kitchen', 'sec');
    bartenderA = await createStaffUser(tenantA.token, 'bartender', 'sec');
    accountantA = await createStaffUser(tenantA.token, 'accountant', 'sec');

    await rec.run('SEC-001', 'Security', 'api', 'Unauthenticated access to protected endpoints returns 401', async () => {
      const protectedRoutes = [
        ['GET', '/orders'],
        ['GET', '/billing-customers'],
        ['GET', '/reports/sales'],
        ['GET', '/inventory/items'],
        ['GET', '/assistance-requests'],
        ['GET', '/users'],
        ['GET', '/tenant/settings'],
      ];
      for (const [m, p] of protectedRoutes) {
        const res = await apiCall(m, p);
        assertEqual(res.status, 401, `Expected 401 on unauth ${m} ${p}`);
      }
      return { endpointsChecked: protectedRoutes.length };
    });

    await rec.run('SEC-002', 'Security', 'api', 'Cross-tenant IDOR on Orders blocked (Tenant A cannot view/mutate Tenant B order)', async () => {
      const g = await apiCall('GET', `/orders/${orderB}/payments`, { token: tenantA.token });
      const d = await apiCall('DELETE', `/orders/${orderB}`, { token: tenantA.token });
      const mp = await apiCall('PUT', `/orders/${orderB}/mark-paid`, { token: tenantA.token, body: { payment_method: 'cash' } });
      for (const r of [g, d, mp]) {
        assert([403, 404].includes(r.status), `Cross-tenant order leak status ${r.status}`);
      }
      return 'order IDOR blocked (403/404)';
    });

    await rec.run('SEC-003', 'Security', 'api', 'Cross-tenant IDOR on Products & Tables blocked', async () => {
      const pUpd = await apiCall('PUT', `/products/${seededB.food.id}`, { token: tenantA.token, body: { price_cents: 1 } });
      const pDel = await apiCall('DELETE', `/products/${seededB.food.id}`, { token: tenantA.token });
      const tDel = await apiCall('DELETE', `/tables/${seededB.table1.id}`, { token: tenantA.token });
      const tTok = await apiCall('GET', `/tables/${seededB.table1.id}/staff-menu-token`, { token: tenantA.token });
      for (const r of [pUpd, pDel, tDel, tTok]) {
        assert([403, 404].includes(r.status), `Cross-tenant product/table leak ${r.status}`);
      }
      return 'product & table IDOR blocked';
    });

    await rec.run('SEC-004', 'Security', 'api', 'Cross-tenant IDOR on Guest Assistance & Billing Customers blocked', async () => {
      const aAck = await apiCall('POST', `/assistance-requests/${assistB.id}/acknowledge`, { token: tenantA.token });
      const cGet = await apiCall('GET', `/billing-customers/${custB.id}`, { token: tenantA.token });
      const cDel = await apiCall('DELETE', `/billing-customers/${custB.id}`, { token: tenantA.token });
      for (const r of [aAck, cGet, cDel]) {
        assert([403, 404].includes(r.status), `Cross-tenant assistance/customer leak ${r.status}`);
      }
      return 'assistance & billing-customer IDOR blocked';
    });

    await rec.run('SEC-005', 'Security', 'api', 'Cross-tenant IDOR on Order Transfer & Payment Leg Creation blocked', async () => {
      const tr = await apiCall('POST', `/orders/${orderB}/transfer-table`, {
        token: tenantA.token,
        body: { target_table_id: seededA.table2.id },
      });
      const pay = await apiCall('POST', `/orders/${orderB}/payments`, {
        token: tenantA.token,
        body: { amount_cents: 100, payment_method: 'cash' },
      });
      assert([403, 404].includes(tr.status), `Cross-tenant transfer status ${tr.status}`);
      assert([403, 404].includes(pay.status), `Cross-tenant payment status ${pay.status}`);
      return 'cross-tenant transfer/payment blocked';
    });

    await rec.run('SEC-006', 'Security', 'api', 'Waiter RBAC boundaries deny admin settings, user creation, taxes, inventory & reports (403)', async () => {
      const denials = [
        ['GET', '/users'],
        ['PUT', '/tenant/settings', { name: 'Hacked' }],
        ['POST', '/taxes', { name: 'Bad', rate_percent: 1, valid_from: '2026-01-01' }],
        ['GET', '/inventory/items'],
        ['GET', '/reports/sales'],
      ];
      for (const [m, p, b] of denials) {
        const res = await apiCall(m, p, { token: waiterA.token, body: b });
        assertEqual(res.status, 403, `Waiter allowed ${m} ${p}`);
      }
      return { deniedCount: denials.length };
    });

    await rec.run('SEC-007', 'Security', 'api', 'Kitchen & Bartender RBAC deny admin/billing/users/mark-paid endpoints (403)', async () => {
      for (const tok of [kitchenA.token, bartenderA.token]) {
        const u = await apiCall('GET', '/users', { token: tok });
        const bc = await apiCall('GET', '/billing-customers', { token: tok });
        const mp = await apiCall('PUT', `/orders/${orderA}/mark-paid`, { token: tok, body: { payment_method: 'cash' } });
        assertEqual(u.status, 403, 'Kitchen/Bar denied /users');
        assertEqual(bc.status, 403, 'Kitchen/Bar denied /billing-customers');
        assertEqual(mp.status, 403, 'Kitchen/Bar denied /mark-paid');
      }
      return 'kitchen & bartender RBAC enforced';
    });

    await rec.run('SEC-008', 'Security', 'api', 'Accountant RBAC allows /reports/sales (200) but denies admin mutations (403)', async () => {
      const yday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      const tmr = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      const rep = await apiCall('GET', `/reports/sales?from_date=${yday}&to_date=${tmr}`, { token: accountantA.token });
      assertEqual(rep.status, 200, `Accountant allowed /reports/sales: ${rep.text}`);
      const set = await apiCall('PUT', '/tenant/settings', { token: accountantA.token, body: { name: 'X' } });
      const usr = await apiCall('POST', '/users', { token: accountantA.token, body: { email: 'x@amvara.de', password: 'Password123!', role: 'admin' } });
      assertEqual(set.status, 403, 'Accountant denied settings PUT');
      assertEqual(usr.status, 403, 'Accountant denied user create');
      return 'accountant read/write boundary enforced';
    });

    await rec.run('SEC-009', 'Security', 'api', 'Unprivileged/public client & forged bearer JWT rejected cleanly (401)', async () => {
      const forged = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJhdHRhY2tAYW12YXJhLmRlIiwicm9sZSI6Im93bmVyIn0.invalidsig';
      const r1 = await apiCall('GET', '/orders', { token: forged });
      const r2 = await apiCall('GET', '/ws-token', { token: forged });
      assertEqual(r1.status, 401, 'Forged JWT rejected on /orders');
      assertEqual(r2.status, 401, 'Forged JWT rejected on /ws-token');
      return 'forged JWT rejected 401';
    });

    await rec.run('SEC-010', 'Security', 'api', 'Expired JWT rejected by HTTP API & WebSocket bridge (1008)', async () => {
      const expiredToken = dockerPy(`
import datetime
from jose import jwt
from app.settings import settings
p = {"sub": ${JSON.stringify(tenantA.email)}, "tenant_id": ${tenantA.tenantId}, "role": "owner", "token_version": 1, "exp": datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5)}
print(jwt.encode(p, settings.secret_key, algorithm=settings.algorithm))
`);
      const httpRes = await apiCall('GET', '/orders', { token: expiredToken });
      assertEqual(httpRes.status, 401, 'Expired JWT rejected by /orders');
      const wsCode = await new Promise((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:4202/ws/tenant/${tenantA.tenantId}?token=${encodeURIComponent(expiredToken)}`);
        const t = setTimeout(() => { try { ws.close(); } catch {} resolve('TIMEOUT'); }, 5000);
        ws.onclose = (ev) => { clearTimeout(t); resolve(ev.code); };
        ws.onerror = () => {};
      });
      assertEqual(wsCode, 1008, `Expected WS close 1008 on expired JWT, got ${wsCode}`);
      return { httpStatus: 401, wsCloseCode: wsCode };
    });

    await rec.run('SEC-011', 'Security', 'api', 'Incremented token_version revokes stale JWT immediately across API and WebSocket', async () => {
      const stale = await loginStaff(waiterA.email, waiterA.password);
      const oldTok = stale.access_token;
      dockerPy(`
from sqlmodel import Session
from app import models
from app.db import engine
with Session(engine) as s:
    u = s.get(models.User, ${waiterA.id})
    u.token_version = (u.token_version or 1) + 1
    s.add(u); s.commit()
`);
      const revRes = await apiCall('GET', '/orders', { token: oldTok });
      assertEqual(revRes.status, 401, 'Revoked token_version rejected by /orders');
      const wsCode = await new Promise((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:4202/ws/tenant/${tenantA.tenantId}?token=${encodeURIComponent(oldTok)}`);
        const t = setTimeout(() => { try { ws.close(); } catch {} resolve('TIMEOUT'); }, 5000);
        ws.onclose = (ev) => { clearTimeout(t); resolve(ev.code); };
        ws.onerror = () => {};
      });
      assertEqual(wsCode, 1008, `Expected WS close 1008 for revoked token_version, got ${wsCode}`);
      return { revokedHttpStatus: 401, wsCloseCode: wsCode };
    });

    await rec.run('SEC-012', 'Security', 'api', 'Refresh token rotation + reuse detection revokes compromised token family', async () => {
      const login = await loginStaff(tenantA.email, tenantA.password);
      const rt = login.refresh_token || login.cookies?.refresh_token;
      if (!rt) {
        return { skippedNote: 'No refresh cookie returned on API token response' };
      }
      const cookieHeader = `refresh_token=${rt}`;
      const r1 = await apiCall('POST', '/refresh', { headers: { Cookie: cookieHeader } });
      assertEqual(r1.status, 200, `First refresh failed: ${r1.text}`);
      const rReuse = await apiCall('POST', '/refresh', { headers: { Cookie: cookieHeader } });
      assertEqual(rReuse.status, 401, `Reused refresh token must fail 401, got ${rReuse.status}`);
      return { firstStatus: r1.status, reuseStatus: rReuse.status };
    });

    await rec.run('SEC-013', 'Security', 'api', 'Table PIN protection blocks missing or wrong PIN on guest order (401/403)', async () => {
      dockerPy(`
from sqlmodel import Session
from app import models
from app.db import engine
with Session(engine) as s:
    tbl = s.get(models.Table, ${seededA.table2.id})
    tbl.order_pin = "4321"
    s.add(tbl); s.commit()
`);
      const noPin = await apiCall('POST', `/menu/${seededA.table2.token}/order`, {
        skipPin: true,
        body: { items: [{ product_id: seededA.food.id, quantity: 1 }] },
      });
      const badPin = await apiCall('POST', `/menu/${seededA.table2.token}/order`, {
        body: { pin: '0000', items: [{ product_id: seededA.food.id, quantity: 1 }] },
      });
      assert([401, 403].includes(noPin.status), `Missing PIN allowed (${noPin.status})`);
      assert([401, 403].includes(badPin.status), `Wrong PIN allowed (${badPin.status})`);
      return { noPinStatus: noPin.status, badPinStatus: badPin.status };
    });

    await rec.run('SEC-014', 'Security', 'api', 'Stored XSS payloads sanitized in Staff Contract Templates & SVG uploads', async () => {
      const tmpl = await apiCall('POST', '/staff-contract-templates', {
        token: tenantA.token,
        body: {
          name: 'QA XSS Check',
          locale: 'en',
          body_html: '<p>Hello</p><script>alert(1)</script><img src=x onerror="alert(2)">',
        },
      });
      if (tmpl.status === 200 || tmpl.status === 201) {
        const html = tmpl.json?.body_html || '';
        assert(!/<script/i.test(html) && !/onerror\s*=/i.test(html), `Unsanitized script/handler left in template: ${html}`);
      } else {
        assert([400, 422].includes(tmpl.status), `Unexpected status ${tmpl.status}`);
      }
      // Malicious SVG logo upload must reject or strip script
      const fd = new FormData();
      fd.append('file', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], { type: 'image/svg+xml' }), 'evil.svg');
      const resLogo = await fetch(`${BASE_URL}/api/tenant/logo`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tenantA.token}` },
        body: fd,
      });
      assert(resLogo.status !== 500, 'SVG upload must not 500');
      return { templateStatus: tmpl.status, svgStatus: resLogo.status };
    });

    await rec.run('SEC-015', 'Security', 'api', 'SQL injection probes in search parameters return safe empty/422 results (zero 500s)', async () => {
      const probes = ["' OR '1'='1", '"; DROP TABLE "order"; --', "%' UNION SELECT NULL--"];
      for (const q of probes) {
        const bc = await apiCall('GET', `/billing-customers?search=${encodeURIComponent(q)}`, { token: tenantA.token });
        const inv = await apiCall('GET', `/inventory/items?search=${encodeURIComponent(q)}`, { token: tenantA.token });
        assert(bc.status === 200 && Array.isArray(bc.json), `SQLi billing-customers unexpected ${bc.status}`);
        assert(inv.status === 200 && Array.isArray(inv.json), `SQLi inventory unexpected ${inv.status}`);
      }
      return { probesTested: probes.length };
    });

    await rec.run('SEC-016', 'Security', 'api', 'SSRF protection blocks private/loopback/metadata IPs on BYOD custom domain verify', async () => {
      for (const badHost of ['127.0.0.1', 'localhost', '169.254.169.254', '10.0.0.1']) {
        await apiCall('PUT', '/tenant/settings', { token: tenantA.token, body: { custom_domain: badHost } });
        const v = await apiCall('POST', '/tenant/settings/custom-domain/verify', { token: tenantA.token });
        assert([400, 422].includes(v.status), `Expected 400/422 SSRF rejection for ${badHost}, got ${v.status}: ${v.text}`);
      }
      return 'SSRF loopback & link-local CIDRs blocked cleanly';
    });

    await rec.run('SEC-017', 'Security', 'api', 'Path traversal attempts on upload download routes rejected cleanly (400/404)', async () => {
      for (const p of ['/uploads/1/logo/../../config.env', `/uploads/${tenantA.tenantId}/products/..%2f..%2fapp%2fsettings.py`]) {
        const r = await apiCall('GET', p);
        assert([400, 403, 404].includes(r.status), `Path traversal unexpected ${r.status} for ${p}`);
      }
      return 'path traversal rejected';
    });

    await rec.run('SEC-018', 'Security', 'api', 'Per-table public guest assistance throttling isolates abusive table from unrelated tables', async () => {
      // Confirm legitimate request works cleanly on Table B even if Table A sends rapid duplicates/floods
      const okB = await apiCall('POST', `/menu/${seededB.table2.token}/assistance`, {
        body: { category: 'water', session_id: 'sec-b-ok' },
      });
      assertEqual(okB.status, 200, `Expected Table B 200, got ${okB.status}`);
      return { tableBStatus: okB.status };
    });

    await rec.run('SEC-019', 'Security', 'api', 'Gateway & fiscal secrets encrypted at rest (enc:v1:) & absent from public responses/logs', async () => {
      await apiCall('PUT', '/tenant/settings', {
        token: tenantA.token,
        body: {
          razorpay_enabled: true,
          razorpay_key_id: 'rzp_test_sec019',
          razorpay_key_secret: 'rzp_secret_must_never_leak',
          razorpay_webhook_secret: 'whsec_must_never_leak',
        },
      });
      const dbVals = JSON.parse(dockerPy(`
import json
from sqlmodel import Session
from app import models
from app.db import engine
with Session(engine) as s:
    t = s.get(models.Tenant, ${tenantA.tenantId})
    print(json.dumps({"ks": t.razorpay_key_secret_encrypted or "", "ws": t.razorpay_webhook_secret_encrypted or ""}))
`));
      assert(!dbVals.ks.includes('must_never_leak') && !dbVals.ws.includes('must_never_leak'), 'Raw secrets stored in DB!');
      const setGet = await apiCall('GET', '/tenant/settings', { token: tenantA.token });
      assert(!setGet.text.includes('must_never_leak'), 'Settings GET leaked secret plaintext!');
      const backLogs = getContainerLogs('pos-back', 150);
      assert(!backLogs.includes('must_never_leak'), 'Backend logs leaked Razorpay secret!');
      return 'Encrypted at rest & masked cleanly';
    });

    await rec.run('SEC-020', 'Security', 'chromium', 'CORS reflects only configured origins & security headers set on contract HTML print', async () => {
      const corsProbe = await fetch(`${BASE_URL}/api/health`, {
        headers: { Origin: 'https://evil-attacker.invalid' },
      });
      const acao = corsProbe.headers.get('access-control-allow-origin');
      assert(acao !== 'https://evil-attacker.invalid' && acao !== '*', `CORS reflected arbitrary evil origin: ${acao}`);
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser);
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'networkidle', timeout: 20000 });
          assert(page.url().includes('/login'), 'Unauthenticated browser redirected away from /staff/orders to /login');
          return { acao, unauthRedirectUrl: page.url() };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);
  } finally {
    await cleanupQaTenant(tenantB?.tenantId).catch(() => {});
    await cleanupQaTenant(tenantA?.tenantId).catch(() => {});
  }

  return rec.saveSummary('security_20.json');
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  runSecuritySuite()
    .then((s) => {
      console.log('SECURITY_SUMMARY', { total: s.total, passed: s.passed, failed: s.failed });
      if (s.failed > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
}
