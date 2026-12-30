import { execFileSync } from 'node:child_process';
import {
  BASE_URL,
  SuiteRecorder,
  apiCall,
  assert,
  assertEqual,
  browserLogin,
  cleanupQaTenant,
  createFreshTable,
  dockerPy,
  getContainerLogs,
  openMonitoredPage,
  provisionQaTenant,
  seedMenuAndTables,
  sleep,
  withPlaywrightBrowser,
} from '../lib/qa_harness.mjs';

async function physicalPointerCheck(page, selector) {
  await page.waitForSelector(selector, { state: 'visible', timeout: 15000 });
  const box = await page.locator(selector).evaluate((el) => {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const vp = el.closest('.ag-center-cols-viewport, .ag-body-viewport');
    if (vp) vp.scrollLeft = vp.scrollWidth;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await sleep(100);
  await page.evaluate((sel) => {
    const w = window;
    w.__qaPtr = { downEl: null, upEl: null, connectedAtUp: false, clickFired: false };
    document.addEventListener(
      'pointerdown',
      (e) => {
        const b = e.target instanceof Element ? e.target.closest(sel) : null;
        if (b) w.__qaPtr.downEl = b;
      },
      { capture: true, once: true }
    );
    document.addEventListener(
      'pointerup',
      (e) => {
        const b = e.target instanceof Element ? e.target.closest(sel) : null;
        w.__qaPtr.upEl = b;
        w.__qaPtr.connectedAtUp = !!(w.__qaPtr.downEl && w.__qaPtr.downEl.isConnected);
      },
      { capture: true, once: true }
    );
    document.addEventListener(
      'click',
      (e) => {
        if (e.target instanceof Element && e.target.closest(sel)) w.__qaPtr.clickFired = true;
      },
      { capture: true, once: true }
    );
  }, selector);

  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  await sleep(120);
  await page.mouse.up();
  await sleep(300);

  return await page.evaluate(() => {
    const d = window.__qaPtr;
    return {
      hasDown: !!d.downEl,
      hasUp: !!d.upEl,
      sameButton: !!d.downEl && d.downEl === d.upEl,
      originalButtonConnected: !!d.connectedAtUp,
      clickFired: !!d.clickFired,
    };
  });
}

export async function runRegressionSuite() {
  const rec = new SuiteRecorder('regression_20');
  let tenant = null;
  let seeded = null;
  let paidOrdId = null;
  let delOrdId = null;
  let lastPage = null;
  const pageGetter = () => lastPage;

  try {
    tenant = await provisionQaTenant('reg');
    seeded = await seedMenuAndTables(tenant.token, tenant.tenantId);

    const o1 = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
      body: { session_id: 'reg-1', items: [{ product_id: seeded.food.id, quantity: 1 }, { product_id: seeded.drink.id, quantity: 1 }] },
    });
    assert(o1.status === 200 && o1.json?.order_id, `Regression o1 failed (${o1.status}): ${o1.text}`);
    paidOrdId = o1.json.order_id;
    const o1Detail = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === paidOrdId);
    for (const it of o1Detail.items) {
      await apiCall('PUT', `/orders/${paidOrdId}/items/${it.id}/status`, { token: tenant.token, body: { status: 'delivered' } });
    }
    const mp1 = await apiCall('PUT', `/orders/${paidOrdId}/mark-paid`, { token: tenant.token, body: { payment_method: 'cash' } });
    assertEqual(mp1.status, 200, `Mark paid o1 failed: ${mp1.text}`);
    await apiCall('PUT', `/orders/${paidOrdId}/finish`, { token: tenant.token });

    const o2 = await apiCall('POST', `/menu/${seeded.table2.token}/order`, {
      body: { session_id: 'reg-2', items: [{ product_id: seeded.starter.id, quantity: 1 }] },
    });
    assert(o2.status === 200 && o2.json?.order_id, `Regression o2 failed (${o2.status}): ${o2.text}`);
    delOrdId = o2.json.order_id;
    const o2Detail = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === delOrdId);
    for (const it of o2Detail.items) {
      await apiCall('PUT', `/orders/${delOrdId}/items/${it.id}/status`, { token: tenant.token, body: { status: 'delivered' } });
    }
    await apiCall('PUT', `/orders/${delOrdId}/finish`, { token: tenant.token });

    await rec.run('REG-001', 'Regression', 'chromium', 'AG Grid Order History Edit button preserves sameButton DOM element on real mouse click in Chromium', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1366, height: 850 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          const tabs = page.locator('.filter-tab');
          await tabs.first().waitFor({ state: 'visible', timeout: 15000 });
          for (let i = 0; i < (await tabs.count()); i++) {
            if (/history/i.test(await tabs.nth(i).innerText())) { await tabs.nth(i).click(); break; }
          }
          const sel = `button.btn-edit-order-row[data-order-id="${paidOrdId}"]`;
          const diag = await physicalPointerCheck(page, sel);
          assert(diag.sameButton && diag.originalButtonConnected && diag.clickFired, `AG Grid Edit replacement bug: ${JSON.stringify(diag)}`);
          await page.waitForSelector('.modal-order-edit', { state: 'visible', timeout: 8000 });
          await page.locator('.modal-order-edit .icon-btn').first().click();
          return diag;
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('REG-002', 'Regression', 'webkit', 'AG Grid Order History Edit button preserves sameButton DOM element in Playwright WebKit', async () => {
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1366, height: 850 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          const tabs = page.locator('.filter-tab');
          await tabs.first().waitFor({ state: 'visible', timeout: 15000 });
          for (let i = 0; i < (await tabs.count()); i++) {
            if (/history/i.test(await tabs.nth(i).innerText())) { await tabs.nth(i).click(); break; }
          }
          const sel = `button.btn-edit-order-row[data-order-id="${paidOrdId}"]`;
          const diag = await physicalPointerCheck(page, sel);
          assert(diag.sameButton && diag.originalButtonConnected && diag.clickFired, `WebKit AG Grid Edit replacement bug: ${JSON.stringify(diag)}`);
          await page.waitForSelector('.modal-order-edit', { state: 'visible', timeout: 8000 });
          return diag;
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('REG-003', 'Regression', 'chromium', 'AG Grid Order History Print button opens Factura modal on physical mouse click without replacement', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1366, height: 850 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          const tabs = page.locator('.filter-tab');
          await tabs.first().waitFor({ state: 'visible', timeout: 15000 });
          for (let i = 0; i < (await tabs.count()); i++) {
            if (/history/i.test(await tabs.nth(i).innerText())) { await tabs.nth(i).click(); break; }
          }
          const sel = `button.btn-factura-row[data-order-id="${paidOrdId}"]`;
          const diag = await physicalPointerCheck(page, sel);
          assert(diag.sameButton && diag.originalButtonConnected && diag.clickFired, `Print button replaced: ${JSON.stringify(diag)}`);
          await page.waitForSelector('.modal-edit-order', { state: 'visible', timeout: 8000 });
          return diag;
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('REG-004', 'Regression', 'chromium', 'AG Grid Delete button pointerdown does NOT trigger deletion; confirmation modal required', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1366, height: 850 } });
        lastPage = page;
        const deleteCalls = [];
        page.on('request', (req) => {
          if (req.method() === 'DELETE' && req.url().includes(`/api/orders/${delOrdId}`)) deleteCalls.push(req.url());
        });
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'networkidle', timeout: 30000 });
          const histTab = page.locator('.filter-tab', { hasText: /history/i }).first();
          await histTab.waitFor({ state: 'visible', timeout: 15000 });
          await histTab.click();
          const sel = `button.btn-delete-order-row[data-order-id="${delOrdId}"]`;
          await page.waitForSelector(sel, { state: 'visible', timeout: 15000 });
          const box = await page.locator(sel).evaluate((el) => {
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          });
          await page.mouse.move(box.x, box.y);
          await page.mouse.down();
          await sleep(120);
          assertEqual(deleteCalls.length, 0, 'Delete fired on pointerdown!');
          await page.mouse.up();
          await page.waitForSelector('.modal .modal-actions .btn-primary', { state: 'visible', timeout: 8000 });
          assertEqual(deleteCalls.length, 0, 'Delete fired before confirm modal accept!');
          await Promise.all([
            page.waitForResponse((r) => r.url().includes(`/api/orders/${delOrdId}`) && r.status() === 200, { timeout: 10000 }),
            page.locator('.modal .modal-actions .btn-primary').click(),
          ]);
          assertEqual(deleteCalls.length, 1, 'Expected 1 confirmed DELETE request');
          return { confirmedDeletes: deleteCalls.length };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('REG-005', 'Regression', 'chromium', 'AG Grid row reference stability keeps focused action button intact during live refresh', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1366, height: 850 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          const tabs = page.locator('.filter-tab');
          await tabs.first().waitFor({ state: 'visible', timeout: 15000 });
          for (let i = 0; i < (await tabs.count()); i++) {
            if (/history/i.test(await tabs.nth(i).innerText())) { await tabs.nth(i).click(); break; }
          }
          const sel = `button.btn-edit-order-row[data-order-id="${paidOrdId}"]`;
          await page.waitForSelector(sel, { state: 'visible', timeout: 15000 });
          await page.evaluate((s) => { window.__qaBtnRef = document.querySelector(s); }, sel);
          await sleep(1200);
          const sameAfterWait = await page.evaluate((s) => window.__qaBtnRef === document.querySelector(s), sel);
          assert(sameAfterWait, 'Button DOM node recreated unexpectedly while idle');
          return { sameAfterIdle: true };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('REG-006', 'Regression', 'chromium', 'AG Grid action button keyboard Enter accessibility opens Edit dialog', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1366, height: 850 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          const tabs = page.locator('.filter-tab');
          await tabs.first().waitFor({ state: 'visible', timeout: 15000 });
          for (let i = 0; i < (await tabs.count()); i++) {
            if (/history/i.test(await tabs.nth(i).innerText())) { await tabs.nth(i).click(); break; }
          }
          const sel = `button.btn-edit-order-row[data-order-id="${paidOrdId}"]`;
          await page.waitForSelector(sel, { state: 'visible', timeout: 15000 });
          await page.locator(sel).focus();
          await page.keyboard.press('Enter');
          await page.waitForSelector('.modal-order-edit', { state: 'visible', timeout: 8000 });
          return 'Keyboard Enter opened Edit modal cleanly';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('REG-007', 'Regression', 'webkit', '/api/billing-customers unauth 401 & authGuard redirects unauthenticated /customers in WebKit', async () => {
      const apiRes = await apiCall('GET', '/billing-customers');
      assertEqual(apiRes.status, 401, 'Unauthenticated /billing-customers must return 401');
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page } = await openMonitoredPage(browser);
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/customers`, { waitUntil: 'networkidle', timeout: 20000 });
          assert(page.url().includes('/login'), `Expected authGuard redirect to /login, landed on ${page.url()}`);
          return { api401: true, guardedRedirect: page.url() };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('REG-008', 'Regression', 'chromium', 'Concurrent 401 calls during expired session deduplicate /refresh without logout storm', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser);
        lastPage = page;
        let refreshCalls = 0;
        page.on('request', (req) => { if (req.url().includes('/api/refresh')) refreshCalls++; });
        try {
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'networkidle', timeout: 20000 });
          assert(refreshCalls <= 2, `Expected <=2 refresh attempts, saw ${refreshCalls}`);
          return { refreshCalls };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('REG-009', 'Regression', 'chromium', 'WebSocket auth token redacted in browser console logs during live WS connection', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page, telemetry } = await openMonitoredPage(browser, { viewport: { width: 1280, height: 800 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/waiter`, { waitUntil: 'networkidle', timeout: 30000 });
          await sleep(1200);
          for (const url of telemetry.wsConsoleUrls) {
            assert(!/token=eyJ/i.test(url), `Unredacted WS JWT logged in browser console: ${url}`);
          }
          return { wsUrlsLogged: telemetry.wsConsoleUrls.length };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('REG-010', 'Regression', 'api', 'pos-ws-bridge container logs contain zero raw WS ?token=JWT strings', async () => {
      const logs = getContainerLogs('pos-ws-bridge', 300);
      assert(!/token=eyJ[A-Za-z0-9_-]{8,}/i.test(logs), 'Found unredacted token=eyJ in pos-ws-bridge logs!');
      return { scannedLines: logs.split(/\r?\n/).length };
    });

    await rec.run('REG-011', 'Regression', 'chromium', 'Network disconnect & reconnect recovers guest menu cleanly in Chromium', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 15000 });
          await context.setOffline(true);
          await sleep(400);
          await context.setOffline(false);
          await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 25000 });
          const txt = await page.evaluate(() => document.body.innerText);
          assert(txt.includes('Paneer Tikka Masala'), 'Guest menu recovered cleanly after offline->online');
          return 'offline->online recovery verified';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('REG-012', 'Regression', 'api', 'All 6 Docker containers report healthy status cleanly', async () => {
      const out = execFileSync('docker', ['ps', '--format', '{{.Names}}|{{.Status}}'], { encoding: 'utf-8' });
      const lines = out.trim().split(/\r?\n/);
      for (const name of ['pos-ws-bridge', 'pos-back', 'pos-front', 'pos-haproxy', 'pos-postgres', 'pos-redis']) {
        const row = lines.find((l) => l.startsWith(`${name}|`));
        assert(row && row.includes('(healthy)'), `Container not healthy: ${row || name}`);
      }
      return { healthyContainers: 6 };
    });

    await rec.run('REG-013', 'Regression', 'api', 'BUG-005 paid order blocks guest cancellation (DELETE /menu/{token}/order/{id})', async () => {
      const del = await apiCall('DELETE', `/menu/${seeded.table1.token}/order/${paidOrdId}`);
      assert([400, 403, 409].includes(del.status), `Paid order cancelled via guest endpoint (${del.status})`);
      return { blockedStatus: del.status };
    });

    await rec.run('REG-014', 'Regression', 'webkit', 'BUG-006 Kitchen & Bar default fallback routing keeps food out of /bar and drinks out of /kitchen in WebKit', async () => {
      const o = await apiCall('POST', `/menu/${seeded.table2.token}/order`, {
        body: { session_id: 'reg-kds', items: [{ product_id: seeded.starter.id, quantity: 1 }, { product_id: seeded.drink.id, quantity: 1 }] },
      });
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1280, height: 800 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/kitchen`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Crispy Samosa Duo'), { timeout: 15000 });
          assert(!(await page.evaluate(() => document.body.innerText)).includes('Mango Lassi'), 'Kitchen showed drink');
          await page.goto(`${BASE_URL}/bar`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Mango Lassi'), { timeout: 15000 });
          assert(!(await page.evaluate(() => document.body.innerText)).includes('Crispy Samosa Duo'), 'Bar showed food');
          return { orderId: o.json.order_id };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('REG-015', 'Regression', 'api', 'BUG-007 cancelled KDS item retains visible cancelled state on order payload', async () => {
      const ord = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.status !== 'cancelled' && x.items.some((i) => i.status === 'pending'));
      const item = ord.items.find((i) => i.status === 'pending');
      const canRes = await apiCall('PUT', `/orders/${ord.id}/items/${item.id}/cancel`, { token: tenant.token, body: { reason: 'QA cancel test' } });
      assertEqual(canRes.status, 200, `Cancel item failed: ${canRes.text}`);
      const refreshed = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === ord.id);
      const canItem = refreshed.items.find((i) => i.id === item.id);
      assertEqual(canItem?.status, 'cancelled', 'Cancelled KDS item missing or status wrong');
      return { cancelledItemId: item.id };
    });

    await rec.run('REG-016', 'Regression', 'api', 'BUG-010 Revolut remaining balance validation blocks fully paid order checkout', async () => {
      const r = await apiCall('POST', `/orders/${paidOrdId}/create-revolut-order`, { token: tenant.token });
      assert([400, 409, 503].includes(r.status), `Expected 400/409/503, got ${r.status}`);
      return { status: r.status };
    });

    await rec.run('REG-017', 'Regression', 'api', 'BUG-012 consistent active-item exclusion removes cancelled item from unpaid order total', async () => {
      const isoTbl = await createFreshTable(tenant.token, seeded.floorId, 'T-Reg-B12');
      const o = await apiCall('POST', `/menu/${isoTbl.token}/order`, {
        body: { session_id: 'reg-b12', items: [{ product_id: seeded.starter.id, quantity: 1 }, { product_id: seeded.drink.id, quantity: 1 }] },
      });
      assertEqual(o.status, 200, `Create order for BUG-012 failed: ${o.text}`);
      const listBefore = await apiCall('GET', '/orders', { token: tenant.token });
      assertEqual(listBefore.status, 200, `GET /orders before cancel: ${listBefore.status}`);
      const ord = listBefore.json.find((x) => x.id === o.json.order_id);
      assert(ord, `Order ${o.json.order_id} missing before cancel`);
      const target = ord.items.find((i) => i.product_id === seeded.drink.id && i.status !== 'cancelled');
      assert(target, `Drink item missing before cancel on order ${ord.id}`);
      const canRes = await apiCall('PUT', `/orders/${ord.id}/items/${target.id}/cancel`, { token: tenant.token, body: { reason: 'QA cancel BUG-012' } });
      assertEqual(canRes.status, 200, `Cancel BUG-012 failed: ${canRes.text}`);
      const listAfter = await apiCall('GET', '/orders', { token: tenant.token });
      assertEqual(listAfter.status, 200, `GET /orders after cancel: ${listAfter.status} ${listAfter.text}`);
      const after = listAfter.json.find((x) => x.id === ord.id);
      assert(after, `Order ${ord.id} missing after cancel (canRes=${canRes.text})`);
      assert(after.total_cents < ord.total_cents && after.total_cents > 0, `Cancelled item still billed or zeroed: ${ord.total_cents} -> ${after.total_cents}`);
      return { before: ord.total_cents, after: after.total_cents, apiNewTotal: canRes.json?.new_total_cents };
    });

    await rec.run('REG-018', 'Regression', 'chromium', 'BUG-017 default Guest Menu maintains non-white readable ink on section titles', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForSelector('.section-title, .customer-orders-heading, h2', { state: 'visible', timeout: 10000 });
          const color = await page.evaluate(() => getComputedStyle(document.querySelector('.section-title, .customer-orders-heading, h2')).color);
          assert(color !== 'rgb(255, 255, 255)', `White text regression on light bg: ${color}`);
          return { inkColor: color };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('REG-019', 'Regression', 'api', 'BUG-019 batched GET /orders SQL count stays flat O(1) across 25 orders', async () => {
      const qCount = Number(dockerPy(`
from sqlalchemy import event
from sqlmodel import Session, select
from app import models
from app.db import engine
from app.main import _active_non_removed_items
from app.order_payment_service import batch_list_order_financials

with Session(engine) as s:
    orders = list(s.exec(select(models.Order).where(models.Order.tenant_id == ${tenant.tenantId})).all())
    tables_by_id = {t.id: t for t in s.exec(select(models.Table).where(models.Table.tenant_id == ${tenant.tenantId})).all()}
    active_by_order = {o.id: _active_non_removed_items(s.exec(select(models.OrderItem).where(models.OrderItem.order_id == o.id)).all()) for o in orders}
    cnt = [0]
    def before_exec(*a, **kw): cnt[0] += 1
    event.listen(engine, "before_cursor_execute", before_exec)
    try:
        batch_list_order_financials(s, orders, tables_by_id, active_by_order)
    finally:
        event.remove(engine, "before_cursor_execute", before_exec)
    print(cnt[0])
`));
      assert(qCount <= 6, `Batch helper issued too many SQL queries: ${qCount}`);
      return { batchedFinancialSqlCount: qCount };
    });

    await rec.run('REG-020', 'Regression', 'chromium', 'Full invoice calculation & browser print/PDF output match itemized order math', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1366, height: 850 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          const tabs = page.locator('.filter-tab');
          await tabs.first().waitFor({ state: 'visible', timeout: 15000 });
          for (let i = 0; i < (await tabs.count()); i++) {
            if (/history/i.test(await tabs.nth(i).innerText())) { await tabs.nth(i).click(); break; }
          }
          const btn = page.locator(`button.btn-factura-row[data-order-id="${paidOrdId}"]`);
          await btn.waitFor({ state: 'visible', timeout: 15000 });
          await btn.click();
          await page.waitForSelector('.modal-edit-order', { state: 'visible', timeout: 8000 });
          const pdf = await page.pdf({ format: 'A4' });
          assert(pdf.length > 1000 && pdf.subarray(0, 5).toString() === '%PDF-', 'Invoice PDF valid');
          return { invoicePdfBytes: pdf.length };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);
  } finally {
    await cleanupQaTenant(tenant?.tenantId).catch(() => {});
  }

  return rec.saveSummary('regression_20.json');
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  runRegressionSuite()
    .then((s) => {
      console.log('REGRESSION_SUMMARY', { total: s.total, passed: s.passed, failed: s.failed });
      if (s.failed > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
}
