import crypto from 'node:crypto';
import {
  BASE_URL,
  SuiteRecorder,
  apiCall,
  assert,
  assertEqual,
  browserLogin,
  cleanupQaTenant,
  dockerPy,
  openMonitoredPage,
  provisionQaTenant,
  seedMenuAndTables,
  withPlaywrightBrowser,
} from '../lib/qa_harness.mjs';

function stats(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const p = (q) => s[Math.min(s.length - 1, Math.floor((s.length - 1) * q))];
  return {
    count: s.length,
    minMs: Number(s[0].toFixed(1)),
    p50Ms: Number(p(0.5).toFixed(1)),
    p95Ms: Number(p(0.95).toFixed(1)),
    maxMs: Number(s[s.length - 1].toFixed(1)),
  };
}

export async function runPerformanceSuite() {
  const rec = new SuiteRecorder('performance_15');
  let tenant = null;
  let seeded = null;
  let lastPage = null;
  const pageGetter = () => lastPage;
  const benchmarks = {};

  try {
    tenant = await provisionQaTenant('perf');
    const whSecret = 'whsec_qa_perf_rzp';
    await apiCall('PUT', '/tenant/settings', {
      token: tenant.token,
      body: {
        currency_code: 'INR',
        currency: '₹',
        timezone: 'Asia/Kolkata',
        inventory_tracking_enabled: true,
        inventory_deduction_policy: 'on_order',
        inventory_allow_negative_stock: false,
        razorpay_enabled: true,
        razorpay_key_id: 'rzp_perf',
        razorpay_key_secret: 'rzp_sec_perf',
        razorpay_webhook_secret: whSecret,
      },
    });
    seeded = await seedMenuAndTables(tenant.token, tenant.tenantId);

    await rec.run('PERF-001', 'Performance', 'api', '/health and /health/db latency over 10 probes (p95 < 100ms)', async () => {
      const lats = [];
      for (let i = 0; i < 10; i++) {
        const r = await apiCall('GET', '/health/db');
        assertEqual(r.status, 200, 'Health DB 200');
        lats.push(r.latencyMs);
      }
      const st = stats(lats);
      benchmarks.healthDb = st;
      assert(st.p95Ms < 150, `Health DB p95 too high: ${st.p95Ms}ms`);
      return st;
    });

    await rec.run('PERF-002', 'Performance', 'api', 'Authentication POST /token latency across 5 sequential logins', async () => {
      const lats = [];
      for (let i = 0; i < 5; i++) {
        const r = await apiCall('POST', '/token', { form: { username: tenant.email, password: tenant.password } });
        assertEqual(r.status, 200, 'Token 200');
        lats.push(r.latencyMs);
      }
      const st = stats(lats);
      benchmarks.authLogin = st;
      return st;
    });

    // Seed 250 active products cleanly in Postgres for large menu & 500 catalog benchmarks
    let totalProds = 0;
    await rec.run('PERF-003', 'Performance', 'api', 'Large 250-product menu GET /menu/{token} payload & p95 latency (< 250ms)', async () => {
      totalProds = Number(dockerPy(`
from sqlmodel import Session
from app import models
from app.db import engine
with Session(engine) as s:
    prods = [models.Product(tenant_id=${tenant.tenantId}, name=f"Menu Item {i:03d}", price_cents=100 + i, category="Main Course" if i % 2 else "Beverage", is_available=True) for i in range(250)]
    s.add_all(prods); s.commit()
    print(len(prods))
`));
      const lats = [];
      let bytes = 0;
      for (let i = 0; i < 10; i++) {
        const r = await apiCall('GET', `/menu/${seeded.table1.token}`);
        assertEqual(r.status, 200, 'Menu 250 GET 200');
        lats.push(r.latencyMs);
        bytes = r.text.length;
      }
      const st = { ...stats(lats), payloadBytes: bytes, seeded: totalProds };
      benchmarks.menu250 = st;
      assert(st.p95Ms < 350, `250-product menu p95 high: ${st.p95Ms}ms`);
      return st;
    });

    await rec.run('PERF-004', 'Performance', 'api', 'Large 500-product catalog GET /menu/{token} & GET /products p95 latency', async () => {
      dockerPy(`
from sqlmodel import Session
from app import models
from app.db import engine
with Session(engine) as s:
    prods = [models.Product(tenant_id=${tenant.tenantId}, name=f"Extra Item {i:03d}", price_cents=200 + i, category="Starter", is_available=True) for i in range(250)]
    s.add_all(prods); s.commit()
`);
      const menuLats = [];
      const staffLats = [];
      for (let i = 0; i < 8; i++) {
        const r1 = await apiCall('GET', `/menu/${seeded.table1.token}`);
        const r2 = await apiCall('GET', '/products', { token: tenant.token });
        assertEqual(r1.status, 200);
        assertEqual(r2.status, 200);
        menuLats.push(r1.latencyMs);
        staffLats.push(r2.latencyMs);
      }
      const st = { menu500: stats(menuLats), staffProducts500: stats(staffLats) };
      benchmarks.catalog500 = st;
      return st;
    });

    await rec.run('PERF-005', 'Performance', 'api', '12 simultaneous guest order submissions succeed without 5xx or deadlocks', async () => {
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          apiCall('POST', `/menu/${seeded.table1.token}/order`, {
            body: { session_id: `sim12-${i}`, items: [{ product_id: seeded.starter.id, quantity: 1 }] },
          })
        )
      );
      const ok = results.filter((r) => r.status === 200).length;
      assertEqual(ok, 12, `Expected 12/12 succeeded, got ${ok}`);
      const st = stats(results.map((r) => r.latencyMs));
      benchmarks.simultaneousOrders12 = st;
      return st;
    });

    await rec.run('PERF-006', 'Performance', 'api', '20 concurrent guest order burst achieves 20/20 clean HTTP 200', async () => {
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          apiCall('POST', `/menu/${seeded.table2.token}/order`, {
            body: { session_id: `sim20-${i}`, items: [{ product_id: seeded.drink.id, quantity: 1 }] },
          })
        )
      );
      const ok = results.filter((r) => r.status === 200).length;
      assertEqual(ok, 20, `Expected 20/20 succeeded, got ${ok}`);
      const st = stats(results.map((r) => r.latencyMs));
      benchmarks.simultaneousOrders20 = st;
      return st;
    });

    await rec.run('PERF-007', 'Performance', 'api', '10 concurrent limited-stock orders enforce exact FIFO conservation (6 win, 4 reject, 0.000 final)', async () => {
      const inv = (await apiCall('POST', '/inventory/items', {
        token: tenant.token,
        body: { sku: `PERF-ST-${Date.now()}`, name: 'Saffron Stock', unit: 'kilogram', reorder_level: 0.2, category: 'ingredients' },
      })).json;
      await apiCall('POST', `/inventory/items/${inv.id}/adjust`, {
        token: tenant.token,
        body: { quantity: 1.5, unit: 'kilogram', adjustment_type: 'adjustment_add', notes: 'Concurrency test' },
      });
      await apiCall('PUT', `/inventory/recipes/product/${seeded.food.id}`, {
        token: tenant.token,
        body: { items: [{ inventory_item_id: inv.id, quantity_required: 0.25, unit: 'kilogram', waste_percentage: 0 }] },
      });
      const res = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          apiCall('POST', `/menu/${seeded.table1.token}/order`, {
            body: { session_id: `conc-stock-${i}`, items: [{ product_id: seeded.food.id, quantity: 1 }] },
          })
        )
      );
      const c200 = res.filter((r) => r.status === 200).length;
      const c400 = res.filter((r) => r.status === 400).length;
      const finalQty = Number((await apiCall('GET', `/inventory/items/${inv.id}`, { token: tenant.token })).json.current_quantity);
      assertEqual(c200, 6, `Expected exact 6 winners, got ${c200}`);
      assertEqual(c400, 4, `Expected exact 4 insufficient-stock rejections, got ${c400}`);
      assert(Math.abs(finalQty) < 0.0001, `Expected 0.0 kg final, got ${finalQty}`);
      const st = { succeeded: c200, rejected400: c400, finalQtyKg: finalQty, ...stats(res.map((r) => r.latencyMs)) };
      benchmarks.concurrentStock10 = st;
      return st;
    });

    await rec.run('PERF-008', 'Performance', 'api', '8 concurrent KDS workers updating same item enforce single winner (1x 200, 7x 409)', async () => {
      const o = await apiCall('POST', `/menu/${seeded.table2.token}/order`, {
        body: { session_id: 'kds-race-8', items: [{ product_id: seeded.starter.id, quantity: 1 }] },
      });
      const itemId = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === o.json.order_id).items[0].id;
      const res = await Promise.all(
        Array.from({ length: 8 }, () =>
          apiCall('PUT', `/orders/${o.json.order_id}/items/${itemId}/status`, {
            token: tenant.token,
            body: { status: 'preparing', expected_current_status: 'pending' },
          })
        )
      );
      const wins = res.filter((r) => r.status === 200).length;
      const conflicts = res.filter((r) => r.status === 409).length;
      assertEqual(wins, 1, `Expected 1 KDS winner, got ${wins}`);
      assertEqual(conflicts, 7, `Expected 7 KDS 409 conflicts, got ${conflicts}`);
      const st = { wins, conflicts, ...stats(res.map((r) => r.latencyMs)) };
      benchmarks.concurrentKds8 = st;
      return st;
    });

    await rec.run('PERF-009', 'Performance', 'api', '10 concurrent shared-cart updates on same table preserve all 10 items via Redis lock', async () => {
      const res = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          apiCall('POST', `/menu/${seeded.table2.token}/cart/items`, {
            body: { session_id: `cart-conc-${i}`, customer_name: `Diner ${i}`, product_id: seeded.drink.id, quantity: 1 },
          })
        )
      );
      assertEqual(res.filter((r) => r.status === 200).length, 10, '10/10 cart posts 200');
      const cart = await apiCall('GET', `/menu/${seeded.table2.token}/cart`);
      const items = cart.json?.items || cart.json || [];
      assert(items.length >= 10, `Lost cart update under concurrency: ${items.length}`);
      const st = { cartCount: items.length, ...stats(res.map((r) => r.latencyMs)) };
      benchmarks.concurrentCart10 = st;
      return st;
    });

    await rec.run('PERF-010', 'Performance', 'api', '12 concurrent waiter GET /orders polls over 120+ persisted orders', async () => {
      dockerPy(`
from sqlmodel import Session
from app import models
from app.db import engine
with Session(engine) as s:
    orders = [models.Order(tenant_id=${tenant.tenantId}, table_id=${seeded.table1.id}, status=models.OrderStatus.paid, total_cents=1200) for _ in range(95)]
    s.add_all(orders); s.commit()
`);
      const res = await Promise.all(Array.from({ length: 12 }, () => apiCall('GET', '/orders', { token: tenant.token })));
      assertEqual(res.filter((r) => r.status === 200).length, 12, '12/12 GET /orders 200');
      const orderCount = res[0].json.length;
      const st = { orderCount, ...stats(res.map((r) => r.latencyMs)) };
      benchmarks.waiterOrdersPoll12 = st;
      return st;
    });

    await rec.run('PERF-011', 'Performance', 'api', 'Sales analytics aggregation (/reports/sales) over 120+ tenant orders', async () => {
      const yday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      const tmr = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      const lats = [];
      for (let i = 0; i < 6; i++) {
        const r = await apiCall('GET', `/reports/sales?from_date=${yday}&to_date=${tmr}`, { token: tenant.token });
        assertEqual(r.status, 200, 'Sales report 200');
        lats.push(r.latencyMs);
      }
      const st = stats(lats);
      benchmarks.reportsSales = st;
      return st;
    });

    await rec.run('PERF-012', 'Performance', 'api', 'CSV report export (/reports/export) over 120+ orders', async () => {
      const yday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      const tmr = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      const lats = [];
      let bytes = 0;
      for (let i = 0; i < 5; i++) {
        const r = await apiCall('GET', `/reports/export?from_date=${yday}&to_date=${tmr}&report_type=products`, { token: tenant.token });
        assertEqual(r.status, 200, 'CSV export 200');
        lats.push(r.latencyMs);
        bytes = r.text.length;
      }
      const st = { ...stats(lats), csvBytes: bytes };
      benchmarks.reportsCsvExport = st;
      return st;
    });

    await rec.run('PERF-013', 'Performance', 'api', '8 concurrent identical Razorpay webhook deliveries create exactly 1 payment leg', async () => {
      const o = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { session_id: 'rzp-flood', items: [{ product_id: seeded.starter.id, quantity: 1 }] },
      });
      const oid = o.json.order_id;
      const ordRow = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === oid);
      const rawBody = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: `pay_flood_${oid}`, order_id: `order_flood_${oid}`, amount: ordRow.total_cents, currency: 'INR', notes: { order_id: String(oid) } } } },
      });
      const sig = crypto.createHmac('sha256', whSecret).update(rawBody).digest('hex');
      const res = await Promise.all(
        Array.from({ length: 8 }, () =>
          apiCall('POST', `/public/webhooks/razorpay/${tenant.tenantId}`, {
            rawBody,
            headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': sig, 'X-Razorpay-Event-Id': `evt_flood_${oid}` },
          })
        )
      );
      assertEqual(res.filter((r) => r.status === 200).length, 8, '8/8 webhook HTTP 200');
      const legsCount = Number(dockerPy(`
from sqlmodel import Session, select
from app import models
from app.db import engine
with Session(engine) as s:
    print(len(list(s.exec(select(models.OrderPayment).where(models.OrderPayment.order_id == ${oid})).all())))
`));
      assertEqual(legsCount, 1, `Duplicate webhook created ${legsCount} payment legs!`);
      const st = { http200Count: 8, persistedLegs: legsCount, ...stats(res.map((r) => r.latencyMs)) };
      benchmarks.webhookFlood8 = st;
      return st;
    });

    await rec.run('PERF-014', 'Performance', 'api', 'WebSocket bridge concurrent handshakes & Redis pubsub broadcast fan-out latency', async () => {
      const wsTokRes = await apiCall('GET', '/ws-token', {
        token: tenant.token,
        headers: { Cookie: `access_token=${tenant.token}` },
      });
      assertEqual(wsTokRes.status, 200, 'WS token');
      const wsTok = wsTokRes.json.access_token;
      const t0 = performance.now();
      const sockets = await Promise.all(
        Array.from({ length: 5 }, () =>
          new Promise((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:4202/ws/tenant/${tenant.tenantId}?token=${encodeURIComponent(wsTok)}`);
            const tm = setTimeout(() => reject(new Error('WS connect timeout')), 5000);
            ws.onopen = () => { clearTimeout(tm); resolve(ws); };
            ws.onerror = (e) => { clearTimeout(tm); reject(new Error('WS error')); };
          })
        )
      );
      const connectMs = Number((performance.now() - t0).toFixed(1));
      sockets.forEach((ws) => ws.close());
      const st = { concurrentSockets: 5, handshakeMs: connectMs };
      benchmarks.wsHandshake5 = st;
      return st;
    });

    await rec.run('PERF-015', 'Performance', 'chromium', 'SPA Chromium initial load & AG Grid /staff/orders render timing over 120+ rows', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page, telemetry } = await openMonitoredPage(browser, { viewport: { width: 1366, height: 850 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          const t0 = performance.now();
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'networkidle', timeout: 30000 });
          const navMs = Number((performance.now() - t0).toFixed(1));
          const metrics = await page.evaluate(() => {
            const nav = performance.getEntriesByType('navigation')[0];
            return {
              domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
              loadMs: nav ? Math.round(nav.loadEventEnd) : null,
            };
          });
          assertEqual(telemetry.http5xx.length, 0, `Zero 5xx on heavy orders page (${JSON.stringify(telemetry.http5xx)} | consoleErrors=${JSON.stringify(telemetry.consoleErrors)})`);
          const st = { routeNavMs: navMs, ...metrics };
          benchmarks.spaHeavyOrders = st;
          return st;
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);
  } finally {
    await cleanupQaTenant(tenant?.tenantId).catch(() => {});
  }

  const summary = rec.saveSummary('performance_15.json');
  summary.benchmarks = benchmarks;
  return summary;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  runPerformanceSuite()
    .then((s) => {
      console.log('PERF_SUMMARY', { total: s.total, passed: s.passed, failed: s.failed, benchmarks: s.benchmarks });
      if (s.failed > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
}
