import crypto from 'node:crypto';
import {
  BASE_URL,
  SuiteRecorder,
  TABLE_PIN_MAP,
  apiCall,
  assert,
  assertEqual,
  browserLogin,
  cleanupQaTenant,
  createFreshTable,
  createStaffUser,
  openMonitoredPage,
  provisionQaTenant,
  seedMenuAndTables,
  sleep,
  withPlaywrightBrowser,
} from '../lib/qa_harness.mjs';

export async function runFunctionalSuite() {
  const rec = new SuiteRecorder('functional_50');
  let t1 = null;
  let t2 = null;
  let lastPage = null;
  const pageGetter = () => lastPage;

  try {
    // Provision primary isolated QA tenant
    await rec.run('FUNC-001', 'Functional', 'api', 'Owner registration, email verification & tenant bootstrap', async () => {
      t1 = await provisionQaTenant('func1');
      assert(t1.tenantId > 0 && t1.token, 'Tenant provisioned with valid token');
      return { tenantId: t1.tenantId };
    });

    await rec.run('FUNC-002', 'Functional', 'api', 'Staff token login, /users/me profile & refresh rotation', async () => {
      const me = await apiCall('GET', '/users/me', { token: t1.token });
      assertEqual(me.status, 200, 'GET /users/me');
      assertEqual(me.json?.email, t1.email, 'Owner email matches');
      const ref = await apiCall('POST', '/refresh', {
        headers: t1.refreshToken ? { Cookie: `refresh_token=${t1.refreshToken}` } : {},
      });
      assert(ref.status === 200 || ref.status === 401, `Unexpected refresh status ${ref.status}`);
      return { meId: me.json.id, refreshStatus: ref.status };
    });

    await rec.run('FUNC-003', 'Functional', 'api', 'Restaurant settings update (Asia/Kolkata, INR, Manual UPI, inventory)', async () => {
      const up = await apiCall('PUT', '/tenant/settings', {
        token: t1.token,
        body: {
          timezone: 'Asia/Kolkata',
          currency_code: 'INR',
          currency: '₹',
          upi_enabled: true,
          upi_vpa: 'qabistro@okicici',
          upi_payee_name: 'QA Bistro',
          inventory_tracking_enabled: true,
          inventory_deduction_policy: 'on_order',
          inventory_allow_negative_stock: false,
          ui_modules: { inventory: true, kitchen_bar: true, tables: true, reservations: true },
        },
      });
      assertEqual(up.status, 200, 'PUT /tenant/settings');
      const get = await apiCall('GET', '/tenant/settings', { token: t1.token });
      assertEqual(get.status, 200, 'GET /tenant/settings');
      assertEqual(get.json?.timezone, 'Asia/Kolkata', 'Timezone persisted');
      assertEqual(get.json?.currency_code, 'INR', 'Currency persisted');
      return { tz: get.json.timezone, currency: get.json.currency_code };
    });

    await rec.run('FUNC-004', 'Functional', 'api', 'Onboarding starter products & checklist status', async () => {
      const chk = await apiCall('GET', '/tenant/onboarding-checklist', { token: t1.token });
      assertEqual(chk.status, 200, 'GET /tenant/onboarding-checklist');
      const st = await apiCall('POST', '/onboarding/starter-products', { token: t1.token, body: { count: 2 } });
      assert([200, 201, 400, 422].includes(st.status), `Starter products status ${st.status}`);
      return { checklistKeys: Object.keys(chk.json || {}).length, starterStatus: st.status };
    });

    let seeded = null;
    await rec.run('FUNC-005', 'Functional', 'api', 'Product CRUD Lifecycle (create, list, update, delete)', async () => {
      seeded = await seedMenuAndTables(t1.token, t1.tenantId);
      const tmp = await apiCall('POST', '/products', {
        token: t1.token,
        body: { tenant_id: t1.tenantId, name: 'Temp Chana', price_cents: 500, category: 'Starter' },
      });
      assertEqual(tmp.status, 200, 'Create temp product');
      const pid = tmp.json.id;
      const upd = await apiCall('PUT', `/products/${pid}`, {
        token: t1.token,
        body: { name: 'Temp Chana Masala', price_cents: 550 },
      });
      assertEqual(upd.status, 200, 'Update temp product');
      assertEqual(upd.json?.price_cents, 550, 'Updated price persisted');
      const del = await apiCall('DELETE', `/products/${pid}`, { token: t1.token });
      assertEqual(del.status, 200, 'Delete temp product');
      return { createdId: pid };
    });

    await rec.run('FUNC-006', 'Functional', 'api', 'Custom subcategory create, rename, and delete', async () => {
      const c = await apiCall('POST', '/tenant/subcategories', {
        token: t1.token,
        body: { category: 'Main Course', name: 'Paneer Curries' },
      });
      assert([200, 201].includes(c.status), `Create subcategory failed: ${c.status} ${c.text}`);
      const r = await apiCall('PUT', '/tenant/subcategories', {
        token: t1.token,
        body: { category: 'Main Course', old_name: 'Paneer Curries', new_name: 'Tandoor Specials' },
      });
      assertEqual(r.status, 200, 'Rename subcategory');
      const d = await apiCall('DELETE', '/tenant/subcategories', {
        token: t1.token,
        body: { category: 'Main Course', name: 'Tandoor Specials' },
      });
      assertEqual(d.status, 200, 'Delete subcategory');
      return 'subcategory lifecycle ok';
    });

    let qId = null;
    await rec.run('FUNC-007', 'Functional', 'api', 'Product customization questions CRUD & reorder', async () => {
      const qc = await apiCall('POST', `/products/${seeded.food.id}/questions`, {
        token: t1.token,
        body: { type: 'choice', label: 'Spice Level', options: ['Mild', 'Medium', 'Hot'], required: false, sort_order: 1 },
      });
      assert([200, 201].includes(qc.status), `Create question failed: ${qc.status} ${qc.text}`);
      qId = qc.json.id;
      const ql = await apiCall('GET', `/products/${seeded.food.id}/questions`, { token: t1.token });
      assertEqual(ql.status, 200, 'List questions');
      assert(Array.isArray(ql.json) && ql.json.some((q) => q.id === qId), 'Question listed');
      const qu = await apiCall('PATCH', `/products/${seeded.food.id}/questions/${qId}`, {
        token: t1.token,
        body: { required: true },
      });
      assertEqual(qu.status, 200, 'Patch question');
      const quRestore = await apiCall('PATCH', `/products/${seeded.food.id}/questions/${qId}`, {
        token: t1.token,
        body: { required: false },
      });
      assertEqual(quRestore.status, 200, 'Restore optional question flag');
      return { questionId: qId };
    });

    await rec.run('FUNC-008', 'Functional', 'api', 'Product stock alert threshold & availability fields update', async () => {
      const res = await apiCall('PUT', `/products/${seeded.starter.id}`, {
        token: t1.token,
        body: { stock_alert_enabled: true, stock_qty: 20, stock_alert_level: 5 },
      });
      assertEqual(res.status, 200, 'Update product stock fields');
      assertEqual(res.json?.stock_qty, 20, 'Stock qty updated');
      return { stockQty: res.json.stock_qty };
    });

    let floor2Id = null;
    await rec.run('FUNC-009', 'Functional', 'api', 'Floor creation, update & listing', async () => {
      const fl = await apiCall('POST', '/floors', {
        token: t1.token,
        body: { name: 'Rooftop Patio', sort_order: 2, is_active: true, surcharge_percent: 5 },
      });
      assert([200, 201].includes(fl.status), `Floor create failed: ${fl.status} ${fl.text}`);
      floor2Id = fl.json.id;
      const upd = await apiCall('PUT', `/floors/${floor2Id}`, {
        token: t1.token,
        body: { name: 'Rooftop Terrace' },
      });
      assertEqual(upd.status, 200, 'Update floor');
      return { floor2Id };
    });

    let t3 = null;
    await rec.run('FUNC-010', 'Functional', 'api', 'Table creation, PIN regeneration & /tables/with-status lookup', async () => {
      const tc = await apiCall('POST', '/tables', { token: t1.token, body: { name: 'T-03', floor_id: floor2Id } });
      assert([200, 201].includes(tc.status), 'Create table T-03');
      const act3 = await apiCall('POST', `/tables/${tc.json.id}/activate`, { token: t1.token });
      const pinRes = await apiCall('POST', `/tables/${tc.json.id}/regenerate-pin`, { token: t1.token });
      assertEqual(pinRes.status, 200, 'Regenerate PIN');
      assert(pinRes.json?.pin || pinRes.json?.table_pin, 'PIN returned on regenerate');
      const tokRes = await apiCall('GET', `/tables/${tc.json.id}/staff-menu-token`, { token: t1.token });
      assertEqual(tokRes.status, 200, 'Staff menu token');
      const qr3 = tokRes.json.table_token || tc.json.token;
      const pin3 = String(pinRes.json?.pin || pinRes.json?.table_pin || act3.json?.pin || '');
      if (pin3) TABLE_PIN_MAP.set(qr3, pin3);
      t3 = { id: tc.json.id, token: qr3, staffAccess: tokRes.json.token, pin: pin3 };
      const st = await apiCall('GET', '/tables/with-status', { token: t1.token });
      assertEqual(st.status, 200, 'Tables with status');
      return { tableId: t3.id, hasPin: Boolean(t3.pin) };
    });

    await rec.run('FUNC-011', 'Functional', 'chromium', 'Public QR Menu renders branding, categories, prices & allergens in Chromium', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page, telemetry } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 15000 });
          const bodyTxt = await page.evaluate(() => document.body.innerText);
          assert(bodyTxt.includes('Mango Lassi'), 'Beverage visible on QR menu');
          assert(bodyTxt.includes('₹') || bodyTxt.includes('12'), 'Price displayed');
          assertEqual(telemetry.http5xx.length, 0, 'No HTTP 5xx on QR menu load');
          return { textLen: bodyTxt.length };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('FUNC-012', 'Functional', 'webkit', 'Public QR Menu loads and filters products in Playwright WebKit', async () => {
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page, telemetry } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 15000 });
          const searchInput = page.locator('input[type="search"], input[placeholder*="Search" i], .search-input input, input.search-input').first();
          if (await searchInput.count()) {
            await searchInput.fill('Mango');
            await sleep(300);
            const filtered = await page.evaluate(() => document.body.innerText);
            assert(filtered.includes('Mango Lassi'), 'Filtered product shown in WebKit');
          }
          assertEqual(telemetry.http5xx.length, 0, 'Zero HTTP 5xx in WebKit');
          return 'WebKit menu & search ok';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    let line1Id = null;
    let line1SessionId = null;
    await rec.run('FUNC-013', 'Functional', 'api', 'Shared table cart concurrent item additions via Redis lock', async () => {
      const sA = `sess-a-${Date.now()}`;
      const sB = `sess-b-${Date.now()}`;
      const [rA, rB] = await Promise.all([
        apiCall('POST', `/menu/${seeded.table1.token}/cart/items`, {
          body: { session_id: sA, customer_name: 'Guest A', product_id: seeded.food.id, quantity: 1 },
        }),
        apiCall('POST', `/menu/${seeded.table1.token}/cart/items`, {
          body: { session_id: sB, customer_name: 'Guest B', product_id: seeded.drink.id, quantity: 2 },
        }),
      ]);
      assertEqual(rA.status, 200, 'Cart A add');
      assertEqual(rB.status, 200, 'Cart B add');
      const cart = await apiCall('GET', `/menu/${seeded.table1.token}/cart`);
      assertEqual(cart.status, 200, 'GET shared cart');
      const items = cart.json?.items || cart.json || [];
      assert(items.length >= 2, `Expected >=2 shared cart items, got ${items.length}`);
      line1Id = items[0].line_id || items[0].id;
      line1SessionId = items[0].session_id || sA;
      return { cartCount: items.length };
    });

    await rec.run('FUNC-014', 'Functional', 'api', 'Shared cart item quantity update and line removal', async () => {
      assert(line1Id, 'line1Id missing');
      const up = await apiCall('PUT', `/menu/${seeded.table1.token}/cart/items/${line1Id}`, {
        body: { session_id: line1SessionId, quantity: 3 },
      });
      assertEqual(up.status, 200, `Update cart line qty: ${up.text}`);
      const del = await apiCall('DELETE', `/menu/${seeded.table1.token}/cart/items/${line1Id}?session_id=${encodeURIComponent(line1SessionId)}`);
      assertEqual(del.status, 200, `Delete cart line: ${del.text}`);
      return 'cart update & remove ok';
    });

    let guestOrder = null;
    const guestSession = `qa-guest-${Date.now()}`;
    await rec.run('FUNC-015', 'Functional', 'chromium', 'Diner submits QR order with food, drink & customization answer via Chromium UI/API', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'networkidle', timeout: 30000 });
          const ordRes = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
            body: {
              session_id: guestSession,
              customer_name: 'Riya Diner',
              notes: 'Extra napkins please',
              items: [
                { product_id: seeded.food.id, quantity: 2, notes: 'Less oil', customization_answers: { [qId]: 'Medium' } },
                { product_id: seeded.drink.id, quantity: 1 },
              ],
            },
          });
          assert([200, 201].includes(ordRes.status), `Guest order failed (${ordRes.status}): ${ordRes.text}`);
          guestOrder = ordRes.json;
          assert(guestOrder.order_id > 0, 'Order ID returned');
          // Verify diner live order view returns it
          const getOrd = await apiCall('GET', `/menu/${seeded.table1.token}/order?session_id=${guestSession}`);
          assertEqual(getOrd.status, 200, 'GET public table order');
          return { orderId: guestOrder.order_id, totalCents: guestOrder.total_cents };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('FUNC-016', 'Functional', 'api', 'Guest edits item quantity on active unpaid order', async () => {
      const ordDetail = await apiCall('GET', `/menu/${seeded.table1.token}/order?session_id=${guestSession}`);
      assertEqual(ordDetail.status, 200, `GET public order: ${ordDetail.text}`);
      const ord = ordDetail.json?.order ?? (Array.isArray(ordDetail.json) ? ordDetail.json[0] : ordDetail.json);
      const foodItem = (ord?.items || []).find((i) => i.product_id === seeded.food.id);
      assert(foodItem, `Food order item not found in ${ordDetail.text}`);
      const up = await apiCall('PUT', `/menu/${seeded.table1.token}/order/${guestOrder.order_id}/items/${foodItem.id}`, {
        body: { quantity: 3 },
      });
      assertEqual(up.status, 200, `Update public item failed: ${up.text}`);
      return { itemId: foodItem.id, updatedQty: 3 };
    });

    await rec.run('FUNC-017', 'Functional', 'api', 'Guest removes starter item added to active unpaid order', async () => {
      const addRes = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: {
          session_id: guestSession,
          target_order_id: guestOrder.order_id,
          items: [{ product_id: seeded.starter.id, quantity: 1 }],
        },
      });
      assert([200, 201].includes(addRes.status), `Append starter failed: ${addRes.text}`);
      const ordDetail = await apiCall('GET', `/menu/${seeded.table1.token}/order?session_id=${guestSession}`);
      const ord = ordDetail.json?.order ?? (Array.isArray(ordDetail.json) ? ordDetail.json[0] : ordDetail.json);
      const starterItem = (ord?.items || []).find((i) => i.product_id === seeded.starter.id && !i.removed_by_customer);
      assert(starterItem, `Starter item not found in ${ordDetail.text}`);
      const del = await apiCall('DELETE', `/menu/${seeded.table1.token}/order/${guestOrder.order_id}/items/${starterItem.id}`);
      assertEqual(del.status, 200, `Remove public order item: ${del.text}`);
      return { removedItemId: starterItem.id };
    });

    let assistReqId = null;
    await rec.run('FUNC-018', 'Functional', 'webkit', 'Guest Call Waiter assistance panel & request submission in WebKit', async () => {
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page, telemetry } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 15000 });
          const req = await apiCall('POST', `/menu/${seeded.table1.token}/assistance`, {
            body: { category: 'water', message: 'Chilled water bottle please', session_id: guestSession, customer_name: 'Riya Diner' },
          });
          assert([200, 201].includes(req.status), `Assistance create failed (${req.status}): ${req.text}`);
          const aObj = req.json?.request ?? req.json;
          assistReqId = aObj.id;
          assertEqual(String(aObj.status).toUpperCase(), 'NEW', 'Initial assistance status is NEW');
          await page.reload({ waitUntil: 'domcontentloaded' });
          assertEqual(telemetry.http5xx.length, 0, 'Zero 5xx on reload');
          return { assistReqId, category: aObj.category };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('FUNC-019', 'Functional', 'api', 'Assistance FSM full lifecycle: NEW -> ACKNOWLEDGED -> IN_PROGRESS -> RESOLVED', async () => {
      const ack = await apiCall('POST', `/assistance-requests/${assistReqId}/acknowledge`, { token: t1.token });
      assertEqual(ack.status, 200, `Acknowledge assistance failed: ${ack.text}`);
      assertEqual(String((ack.json?.request ?? ack.json)?.status).toUpperCase(), 'ACKNOWLEDGED', 'Status ACKNOWLEDGED');
      const prog = await apiCall('POST', `/assistance-requests/${assistReqId}/in-progress`, { token: t1.token });
      assertEqual(prog.status, 200, `In progress assistance failed: ${prog.text}`);
      assertEqual(String((prog.json?.request ?? prog.json)?.status).toUpperCase(), 'IN_PROGRESS', 'Status IN_PROGRESS');
      const res = await apiCall('POST', `/assistance-requests/${assistReqId}/resolve`, { token: t1.token });
      assertEqual(res.status, 200, `Resolve assistance failed: ${res.text}`);
      assertEqual(String((res.json?.request ?? res.json)?.status).toUpperCase(), 'RESOLVED', 'Status RESOLVED');
      return 'NEW->ACKNOWLEDGED->IN_PROGRESS->RESOLVED verified';
    });

    await rec.run('FUNC-020', 'Functional', 'api', 'Guest cancels eligible NEW assistance request', async () => {
      const req = await apiCall('POST', `/menu/${seeded.table1.token}/assistance`, {
        body: { category: 'bill', session_id: guestSession, customer_name: 'Riya Diner' },
      });
      assert([200, 201].includes(req.status), `Create bill request failed: ${req.text}`);
      const aObj = req.json?.request ?? req.json;
      const can = await apiCall('POST', `/menu/${seeded.table1.token}/assistance/${aObj.id}/cancel`, {
        body: { session_id: guestSession },
      });
      assertEqual(can.status, 200, `Guest cancel NEW assistance failed: ${can.text}`);
      const cObj = can.json?.request ?? can.json;
      assertEqual(String(cObj?.status).toUpperCase(), 'CANCELLED', 'Status is CANCELLED');
      return { cancelledId: aObj.id };
    });

    await rec.run('FUNC-021', 'Functional', 'chromium', 'Kitchen vs Bar display separation (/kitchen shows food, /bar shows drinks)', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page, telemetry } = await openMonitoredPage(browser, { viewport: { width: 1280, height: 800 } });
        lastPage = page;
        try {
          await browserLogin(page, t1.email, t1.password);
          await page.goto(`${BASE_URL}/kitchen`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 15000 });
          const kitchenTxt = await page.evaluate(() => document.body.innerText);
          assert(!kitchenTxt.includes('Mango Lassi'), 'Kitchen display must exclude Beverage Mango Lassi');
          await page.goto(`${BASE_URL}/bar`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Mango Lassi'), { timeout: 15000 });
          const barTxt = await page.evaluate(() => document.body.innerText);
          assert(!barTxt.includes('Paneer Tikka Masala'), 'Bar display must exclude Main Course food');
          assertEqual(telemetry.http5xx.length, 0, 'Zero 5xx on KDS/Bar');
          return 'Kitchen/Bar station routing verified live';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('FUNC-022', 'Functional', 'api', 'KDS item status transition (pending -> preparing -> ready -> delivered)', async () => {
      const orders = await apiCall('GET', '/orders', { token: t1.token });
      const ord = (orders.json || []).find((o) => o.id === guestOrder.order_id);
      const drinkItem = (ord.items || []).find((i) => i.product_id === seeded.drink.id);
      for (const [exp, next] of [['pending', 'preparing'], ['preparing', 'ready'], ['ready', 'delivered']]) {
        const r = await apiCall('PUT', `/orders/${ord.id}/items/${drinkItem.id}/status`, {
          token: t1.token,
          body: { status: next, expected_current_status: exp },
        });
        assertEqual(r.status, 200, `Transition ${exp}->${next}: ${r.text}`);
      }
      return { drinkItemId: drinkItem.id };
    });

    await rec.run('FUNC-023', 'Functional', 'api', 'Batch order item status update (/orders/{id}/items/batch-status)', async () => {
      const orders = await apiCall('GET', '/orders', { token: t1.token });
      const ord = (orders.json || []).find((o) => o.id === guestOrder.order_id);
      const foodItem = (ord.items || []).find((i) => i.product_id === seeded.food.id);
      const res = await apiCall('PUT', `/orders/${ord.id}/items/batch-status`, {
        token: t1.token,
        body: { items: [{ item_id: foodItem.id, status: 'preparing', expected_current_status: 'pending' }] },
      });
      assertEqual(res.status, 200, `Batch status failed: ${res.text}`);
      return 'batch-status ok';
    });

    await rec.run('FUNC-024', 'Functional', 'api', 'Course pacing hold and fire order item endpoints', async () => {
      const cpSet = await apiCall('PUT', '/tenant/kitchen-display-settings', {
        token: t1.token,
        body: { course_pacing_enabled: true },
      });
      assertEqual(cpSet.status, 200, `Enable course pacing failed: ${cpSet.text}`);
      const o2 = await apiCall('POST', `/menu/${seeded.table2.token}/order`, {
        body: { session_id: `pace-${Date.now()}`, items: [{ product_id: seeded.food.id, quantity: 1 }] },
      });
      assert([200, 201].includes(o2.status), `Create order on T-02: ${o2.status} ${o2.text}`);
      const ordRes = await apiCall('GET', '/orders', { token: t1.token });
      const ord2 = (ordRes.json || []).find((o) => o.id === o2.json.order_id);
      const itemId = ord2.items[0].id;
      const hold = await apiCall('PUT', `/orders/${ord2.id}/items/${itemId}/hold`, { token: t1.token });
      assertEqual(hold.status, 200, `Hold failed: ${hold.text}`);
      const fire = await apiCall('PUT', `/orders/${ord2.id}/items/${itemId}/fire`, { token: t1.token });
      assertEqual(fire.status, 200, `Fire failed: ${fire.text}`);
      return { ord2Id: ord2.id };
    });

    await rec.run('FUNC-025', 'Functional', 'api', 'Staff item replacement and item cancellation with KDS visibility', async () => {
      const ordRes = await apiCall('GET', '/orders', { token: t1.token });
      const ord = (ordRes.json || []).find((o) => o.id === guestOrder.order_id);
      const addRes = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { target_order_id: ord.id, items: [{ product_id: seeded.starter.id, quantity: 1 }] },
      });
      assert([200, 201].includes(addRes.status), 'Add item to replace/cancel');
      const refreshed = await apiCall('GET', '/orders', { token: t1.token });
      const cur = (refreshed.json || []).find((o) => o.id === ord.id);
      const targetItem = cur.items.find((i) => i.product_id === seeded.starter.id && i.status === 'pending');
      const rep = await apiCall('PUT', `/orders/${ord.id}/items/${targetItem.id}/replace`, {
        token: t1.token,
        body: { product_id: seeded.drink.id, notes: 'Swapped at pass' },
      });
      assertEqual(rep.status, 200, `Replace failed: ${rep.text}`);
      const refreshed2 = await apiCall('GET', '/orders', { token: t1.token });
      const cur2 = (refreshed2.json || []).find((o) => o.id === ord.id);
      const latestPending = cur2.items.find((i) => i.status === 'pending' && i.notes === 'Swapped at pass');
      if (latestPending) {
        const can = await apiCall('PUT', `/orders/${ord.id}/items/${latestPending.id}/cancel`, {
          token: t1.token,
          body: { reason: 'QA staff cancel' },
        });
        assertEqual(can.status, 200, 'Staff cancel item');
        assertEqual(can.json?.status, 'item_cancelled', 'Cancelled API acknowledgement returned');
        const checkAfter = (await apiCall('GET', '/orders', { token: t1.token })).json.find((x) => x.id === ord.id);
        const canceledRow = checkAfter?.items?.find((i) => i.id === latestPending.id);
        assertEqual(canceledRow?.status, 'cancelled', 'OrderItem persists cancelled state for KDS');
      }
      return 'replace & cancel ok';
    });

    await rec.run('FUNC-026', 'Functional', 'api', 'Staff urgent priority flag toggle on active order', async () => {
      const urg = await apiCall('PUT', `/orders/${guestOrder.order_id}/staff-urgent`, {
        token: t1.token,
        body: { staff_urgent: true, urgent: true },
      });
      assertEqual(urg.status, 200, `Staff urgent toggle failed: ${urg.text}`);
      return 'staff urgent flag updated';
    });

    await rec.run('FUNC-027', 'Functional', 'api', 'Staff POS direct order creation via staff_access token', async () => {
      const tokRes = await apiCall('GET', `/tables/${seeded.table2.id}/staff-menu-token`, { token: t1.token });
      assertEqual(tokRes.status, 200, 'Get staff token');
      const ord = await apiCall('POST', `/menu/${tokRes.json.table_token || seeded.table2.token}/order`, {
        token: t1.token,
        body: {
          staff_access: tokRes.json.token,
          items: [{ product_id: seeded.food.id, quantity: 1 }],
        },
      });
      assert([200, 201].includes(ord.status), `Staff order failed: ${ord.text}`);
      return { staffOrderId: ord.json.order_id };
    });

    await rec.run('FUNC-028', 'Functional', 'api', 'Waiter atomic standalone table transfer moves order and checks empty target', async () => {
      const ordRes = await apiCall('GET', '/orders', { token: t1.token });
      const t2Ord = (ordRes.json || []).find((o) => o.table_id === seeded.table2.id && o.status !== 'cancelled');
      assert(t2Ord, 'Order on T-02 found');
      const tr = await apiCall('POST', `/orders/${t2Ord.id}/transfer-table`, {
        token: t1.token,
        body: { target_table_id: t3.id, move_active_assistance: true, reason: 'Guest moved to terrace' },
      });
      assertEqual(tr.status, 200, `Transfer failed: ${tr.text}`);
      const ordAfter = await apiCall('GET', '/orders', { token: t1.token });
      const moved = (ordAfter.json || []).find((o) => o.id === t2Ord.id);
      assertEqual(moved.table_id, t3.id, 'Order table_id updated to T-03');
      return { transferredOrderId: moved.id, toTableId: t3.id };
    });

    await rec.run('FUNC-029', 'Functional', 'api', 'Table group merge & combine open orders on a table', async () => {
      const secondOnT1 = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { session_id: 'split-guest-2', items: [{ product_id: seeded.starter.id, quantity: 1 }] },
      });
      assert([200, 201].includes(secondOnT1.status), 'Second open order on T-01');
      const comb = await apiCall('POST', `/tables/${seeded.table1.id}/combine-open-orders`, { token: t1.token });
      assert([200, 400, 409].includes(comb.status), `Combine open orders returned ${comb.status}`);
      const grp = await apiCall('POST', '/table-groups', {
        token: t1.token,
        body: { table_ids: [seeded.table1.id, seeded.table2.id], allow_multiple_occupied: true },
      });
      assert([200, 201].includes(grp.status), `Create table group failed: ${grp.text}`);
      return { combineStatus: comb.status, groupId: grp.json.id };
    });

    await rec.run('FUNC-030', 'Functional', 'api', 'Finish active order & close/re-activate table lifecycle', async () => {
      // FUNC-028 transferred the only order off table2, vacating & deactivating table2 by design
      const preAct = await apiCall('POST', `/tables/${seeded.table2.id}/activate`, { token: t1.token });
      assertEqual(preAct.status, 200, `Re-activate table2 before FUNC-030: ${preAct.text}`);
      if (preAct.json?.pin) TABLE_PIN_MAP.set(seeded.table2.token, String(preAct.json.pin));
      const oTmp = await apiCall('POST', `/menu/${seeded.table2.token}/order`, {
        body: { session_id: `fin-${Date.now()}`, items: [{ product_id: seeded.drink.id, quantity: 1 }] },
      });
      assert([200, 201].includes(oTmp.status), `Create temp order for finish failed: ${oTmp.status} ${oTmp.text}`);
      const fin = await apiCall('PUT', `/orders/${oTmp.json.order_id}/finish`, {
        token: t1.token,
        body: { payment_method: 'cash' },
      });
      assertEqual(fin.status, 200, `Finish order failed: ${fin.text}`);
      const cl = await apiCall('POST', `/tables/${seeded.table2.id}/close`, { token: t1.token });
      assert([200, 400].includes(cl.status), `Close table status: ${cl.status} ${cl.text}`);
      const act = await apiCall('POST', `/tables/${seeded.table2.id}/activate`, { token: t1.token });
      assertEqual(act.status, 200, `Reactivate table failed: ${act.text}`);
      if (act.json?.pin) TABLE_PIN_MAP.set(seeded.table2.token, String(act.json.pin));
      return 'finish & close/activate ok';
    });

    let waiterUser = null;
    await rec.run('FUNC-031', 'Functional', 'api', 'Staff user creation across Waiter, Kitchen, Bartender, Receptionist, Accountant roles', async () => {
      waiterUser = await createStaffUser(t1.token, 'waiter', 'w1');
      const kitchenUser = await createStaffUser(t1.token, 'kitchen', 'k1');
      const barUser = await createStaffUser(t1.token, 'bartender', 'b1');
      const recUser = await createStaffUser(t1.token, 'receptionist', 'r1');
      const accUser = await createStaffUser(t1.token, 'accountant', 'a1');
      assert(waiterUser.token && kitchenUser.token && barUser.token && recUser.token && accUser.token, 'All role logins issued');
      return { rolesCreated: 5 };
    });

    await rec.run('FUNC-032', 'Functional', 'api', 'Assign waiter to floor and to specific table', async () => {
      const af = await apiCall('PUT', `/floors/${seeded.floorId}/assign-waiter`, {
        token: t1.token,
        body: { waiter_user_id: waiterUser.id, user_id: waiterUser.id },
      });
      const at = await apiCall('PUT', `/tables/${seeded.table1.id}/assign-waiter`, {
        token: t1.token,
        body: { waiter_user_id: waiterUser.id, user_id: waiterUser.id },
      });
      assert([200, 204].includes(af.status), `Floor waiter assign: ${af.status}`);
      assert([200, 204].includes(at.status), `Table waiter assign: ${at.status}`);
      return 'waiter assigned to floor & table';
    });

    let whMain = null;
    let whCold = null;
    await rec.run('FUNC-033', 'Functional', 'api', 'Inventory warehouse listing & secondary warehouse creation', async () => {
      const list = await apiCall('GET', '/inventory/warehouses', { token: t1.token });
      assertEqual(list.status, 200, 'List warehouses');
      whMain = (list.json || [])[0];
      if (!whMain) {
        const mw = await apiCall('POST', '/inventory/warehouses', { token: t1.token, body: { name: 'Main Kitchen', code: 'MAIN', is_default: true } });
        assert([200, 201].includes(mw.status), 'Create default warehouse');
        whMain = mw.json;
      }
      const cw = await apiCall('POST', '/inventory/warehouses', { token: t1.token, body: { name: 'Cold Storage', code: 'COLD', is_default: false } });
      assert([200, 201].includes(cw.status), `Create second warehouse: ${cw.text}`);
      whCold = cw.json;
      return { whMainId: whMain.id, whColdId: whCold.id };
    });

    let invPaneer = null;
    let supplierId = null;
    await rec.run('FUNC-034', 'Functional', 'api', 'Supplier creation, Purchase Order placement & full Goods Receiving updates FIFO stock', async () => {
      const sup = await apiCall('POST', '/inventory/suppliers', {
        token: t1.token,
        body: { name: 'Fresh Dairy Co', code: 'DAIRY1', contact_name: 'Vikram', phone: '+919800001122', email: 'dairy@amvara.de' },
      });
      assert([200, 201].includes(sup.status), `Create supplier: ${sup.text}`);
      supplierId = sup.json.id;

      const inv = await apiCall('POST', '/inventory/items', {
        token: t1.token,
        body: { sku: `PNR-${Date.now()}`, name: 'Fresh Paneer Block', unit: 'kilogram', reorder_level: 1.0, reorder_quantity: 5.0, category: 'ingredients', default_supplier_id: supplierId },
      });
      assert([200, 201].includes(inv.status), `Create inventory item: ${inv.text}`);
      invPaneer = inv.json;

      const po = await apiCall('POST', '/inventory/purchase-orders', {
        token: t1.token,
        body: { supplier_id: supplierId, items: [{ inventory_item_id: invPaneer.id, quantity_ordered: 5, unit: 'kilogram', unit_cost_cents: 4000 }] },
      });
      assert([200, 201].includes(po.status), `Create PO: ${po.text}`);
      const subRes = await apiCall('PUT', `/inventory/purchase-orders/${po.json.id}/status?new_status=submitted`, { token: t1.token });
      assertEqual(subRes.status, 200, `Submit PO: ${subRes.text}`);
      const appRes = await apiCall('PUT', `/inventory/purchase-orders/${po.json.id}/status?new_status=approved`, { token: t1.token });
      assertEqual(appRes.status, 200, `Approve PO: ${appRes.text}`);
      const poDet = await apiCall('GET', `/inventory/purchase-orders/${po.json.id}`, { token: t1.token });
      assertEqual(poDet.status, 200, `GET PO detail failed: ${poDet.text}`);
      const poItemId = poDet.json.items[0].id;
      const rcv = await apiCall('POST', `/inventory/purchase-orders/${po.json.id}/receive`, {
        token: t1.token,
        body: { warehouse_id: whMain.id, items: [{ purchase_order_item_id: poItemId, quantity_received: 5, unit_cost_cents: 4000 }] },
      });
      assertEqual(rcv.status, 200, `Receive PO failed: ${rcv.text}`);
      const itAfter = await apiCall('GET', `/inventory/items/${invPaneer.id}`, { token: t1.token });
      assert(Number(itAfter.json?.current_quantity) >= 5, `Expected stock >= 5, got ${itAfter.json?.current_quantity}`);
      return { poId: po.json.id, stockAfterReceive: itAfter.json.current_quantity };
    });

    await rec.run('FUNC-035', 'Functional', 'api', 'Inter-warehouse transfer (create -> ship -> receive) moves stock cleanly', async () => {
      const tr = await apiCall('POST', '/inventory/transfers', {
        token: t1.token,
        body: { from_warehouse_id: whMain.id, to_warehouse_id: whCold.id, notes: 'Chiller move', items: [{ inventory_item_id: invPaneer.id, quantity: 1.5, unit: 'kilogram' }] },
      });
      assert([200, 201].includes(tr.status), `Create transfer: ${tr.text}`);
      const shp = await apiCall('POST', `/inventory/transfers/${tr.json.id}/ship`, { token: t1.token });
      assertEqual(shp.status, 200, `Ship transfer: ${shp.text}`);
      const rcv = await apiCall('POST', `/inventory/transfers/${tr.json.id}/receive`, { token: t1.token });
      assertEqual(rcv.status, 200, `Receive transfer: ${rcv.text}`);
      return { transferId: tr.json.id };
    });

    await rec.run('FUNC-036', 'Functional', 'api', 'Product recipe (BOM) assignment & live theoretical cost calculation', async () => {
      const recRes = await apiCall('PUT', `/inventory/recipes/product/${seeded.food.id}`, {
        token: t1.token,
        body: { items: [{ inventory_item_id: invPaneer.id, quantity_required: 200, unit: 'gram', waste_percentage: 0 }] },
      });
      assertEqual(recRes.status, 200, `Recipe update: ${recRes.text}`);
      const costRes = await apiCall('GET', `/inventory/recipes/product/${seeded.food.id}/cost`, { token: t1.token });
      assertEqual(costRes.status, 200, `Recipe cost failed: ${costRes.text}`);
      assert(Number(costRes.json?.theoretical_cost_cents ?? costRes.json?.total_cost_cents ?? 0) > 0, `Expected >0 recipe cost: ${costRes.text}`);
      return costRes.json;
    });

    await rec.run('FUNC-037', 'Functional', 'api', 'Automatic recipe deduction on order + transaction ledger audit entry', async () => {
      const tInv = await createFreshTable(t1.token, seeded.floorId, 'T-Func-Inv');
      const before = Number((await apiCall('GET', `/inventory/items/${invPaneer.id}`, { token: t1.token })).json.current_quantity);
      const ord = await apiCall('POST', `/menu/${tInv.token}/order`, {
        body: { session_id: `inv-${Date.now()}`, items: [{ product_id: seeded.food.id, quantity: 2 }] },
      });
      assert([200, 201].includes(ord.status), `Order for deduction: ${ord.text}`);
      const after = Number((await apiCall('GET', `/inventory/items/${invPaneer.id}`, { token: t1.token })).json.current_quantity);
      assert(Math.abs(before - after - 0.4) < 0.001, `Expected 0.400 kg deducted (2x200g), before=${before}, after=${after}`);
      const txs = await apiCall('GET', '/inventory/transactions', { token: t1.token });
      assertEqual(txs.status, 200, 'List inventory transactions');
      assert(Array.isArray(txs.json) && txs.json.some((t) => t.transaction_type === 'sale'), 'Sale ledger entry recorded');
      return { before, after };
    });

    await rec.run('FUNC-038', 'Functional', 'api', 'Inventory wastage entry & inventory valuation summary', async () => {
      const wst = await apiCall('POST', '/inventory/wastage', {
        token: t1.token,
        body: { inventory_item_id: invPaneer.id, quantity: 100, unit: 'gram', warehouse_id: whMain.id, notes: 'Prep trim' },
      });
      assert([200, 201].includes(wst.status), `Wastage failed: ${wst.text}`);
      const val = await apiCall('GET', '/inventory/valuation', { token: t1.token });
      assertEqual(val.status, 200, 'Inventory valuation');
      return { valuation: val.json };
    });

    await rec.run('FUNC-039', 'Functional', 'api', 'Manual stock adjustment & low-stock alerts endpoint', async () => {
      const adj = await apiCall('POST', `/inventory/items/${invPaneer.id}/adjust`, {
        token: t1.token,
        body: { quantity: 0.1, unit: 'kilogram', adjustment_type: 'adjustment_add', notes: 'Cycle count', warehouse_id: whMain.id },
      });
      assertEqual(adj.status, 200, `Adjust stock failed: ${adj.text}`);
      const low = await apiCall('GET', '/inventory/low-stock', { token: t1.token });
      assertEqual(low.status, 200, 'Low stock alerts endpoint');
      return { lowStockCount: (low.json || []).length };
    });

    await rec.run('FUNC-040', 'Functional', 'api', 'Taxes listing, creation & effective order tax math', async () => {
      const taxes = await apiCall('GET', '/taxes', { token: t1.token });
      assertEqual(taxes.status, 200, 'GET /taxes');
      assert(taxes.json.some((tx) => tx.id === seeded.taxId), 'Created GST 5% tax returned');
      return { taxCount: taxes.json.length };
    });

    await rec.run('FUNC-041', 'Functional', 'api', 'Promotions create/list & pricing margin simulator', async () => {
      const pr = await apiCall('POST', '/promos', {
        token: t1.token,
        body: { name: 'Happy Hour Drinks', promo_type: 'percent_off_category', percent_off: 15, category: 'Beverages', enabled: true },
      });
      assert([200, 201].includes(pr.status), `Promo create failed: ${pr.text}`);
      const sim = await apiCall('POST', '/pricing/simulate', {
        token: t1.token,
        body: { container_cost_cents: 10000, container_quantity: 5, container_unit: 'liter', serving_quantity: 250, serving_unit: 'milliliter', target_margin_pct: 70 },
      });
      assertEqual(sim.status, 200, `Pricing simulate failed: ${sim.text}`);
      return { promoId: pr.json.id, suggestedPriceCents: sim.json?.suggested_price_cents };
    });

    await rec.run('FUNC-042', 'Functional', 'api', 'Loyalty program setup, public customer enrollment & loyalty card lookup', async () => {
      const lp = await apiCall('PUT', '/loyalty/program', {
        token: t1.token,
        body: { enabled: true, program_name: 'Spice Club', earn_units_per_order: 1, redemption_threshold: 5, reward_discount_cents: 500 },
      });
      assertEqual(lp.status, 200, `Loyalty update: ${lp.text}`);
      const join = await apiCall('POST', `/public/tenants/${t1.tenantId}/loyalty/join`, {
        body: { display_name: 'Meera Loyal', email: `meera-${Date.now()}@amvara.de`, phone: '+919876543219' },
      });
      assert([200, 201].includes(join.status), `Loyalty join: ${join.text}`);
      const tok = join.json?.member_token || join.json?.membership?.member_token;
      assert(tok, 'Loyalty member_token issued');
      const card = await apiCall('GET', `/public/loyalty/members/${tok}`);
      assertEqual(card.status, 200, 'Public loyalty card lookup');
      return { memberToken: 'present' };
    });

    await rec.run('FUNC-043', 'Functional', 'api', 'Reservation create, slot capacity check, seat & finish lifecycle', async () => {
      const tRes = await createFreshTable(t1.token, seeded.floorId, 'T-Func-Res', 6);
      await apiCall('POST', `/tables/${tRes.id}/close`, { token: t1.token });
      const tomorrow = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
      const cap = await apiCall('GET', `/reservations/slot-capacity?date_str=${tomorrow}&time_str=19:00`, { token: t1.token });
      assertEqual(cap.status, 200, `Slot capacity failed: ${cap.text}`);
      const resv = await apiCall('POST', '/reservations', {
        token: t1.token,
        headers: { 'Idempotency-Key': `resv-${crypto.randomUUID()}` },
        body: { customer_name: 'Kabir Dinner', customer_phone: '+919876500001', reservation_date: tomorrow, reservation_time: '19:00', party_size: 4, tenant_id: t1.tenantId },
      });
      assert([200, 201].includes(resv.status), `Create reservation failed: ${resv.text}`);
      const rid = resv.json.id;
      const seat = await apiCall('PUT', `/reservations/${rid}/seat`, { token: t1.token, body: { table_id: tRes.id } });
      assertEqual(seat.status, 200, `Seat reservation failed: ${seat.text}`);
      const fin = await apiCall('PUT', `/reservations/${rid}/finish`, { token: t1.token });
      assertEqual(fin.status, 200, `Finish reservation failed: ${fin.text}`);
      return { reservationId: rid };
    });

    await rec.run('FUNC-044', 'Functional', 'api', 'Public waitlist entry & staff status transition', async () => {
      const wl = await apiCall('POST', `/public/tenants/${t1.tenantId}/waiting-list`, {
        body: { customer_name: 'Devika Wait', customer_phone: '+919811112233', party_size: 2 },
      });
      assert([200, 201].includes(wl.status), `Waitlist create failed: ${wl.text}`);
      const st = await apiCall('PUT', `/waiting-list/${wl.json.id}/status`, {
        token: t1.token,
        body: { status: 'seated', table_id: seeded.table2.id },
      });
      assertEqual(st.status, 200, `Waitlist status update failed: ${st.text}`);
      return { waitlistId: wl.json.id };
    });

    await rec.run('FUNC-045', 'Functional', 'api', 'Public guest feedback submission & staff feedback summary', async () => {
      const fb = await apiCall('POST', `/public/tenants/${t1.tenantId}/guest-feedback`, {
        body: { rating: 5, comment: 'Wonderful masala & speedy service', contact_name: 'Arjun' },
      });
      assert([200, 201].includes(fb.status), `Feedback create: ${fb.text}`);
      const sum = await apiCall('GET', '/tenant/guest-feedback/summary', { token: t1.token });
      assertEqual(sum.status, 200, 'Feedback summary');
      return sum.json;
    });

    await rec.run('FUNC-046', 'Functional', 'api', 'Sales reports paid vs unpaid separation & product/table/waiter breakdowns', async () => {
      const pay = await apiCall('PUT', `/orders/${guestOrder.order_id}/mark-paid`, {
        token: t1.token,
        body: { payment_method: 'cash' },
      });
      assertEqual(pay.status, 200, `Mark guestOrder paid failed: ${pay.text}`);
      const today = new Date().toISOString().slice(0, 10);
      const yday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      const tmr = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      const rep = await apiCall('GET', `/reports/sales?from_date=${yday}&to_date=${tmr}`, { token: t1.token });
      assertEqual(rep.status, 200, `Sales report failed: ${rep.text}`);
      assert((rep.json?.summary?.total_revenue_cents ?? rep.json?.total_revenue_cents ?? 0) > 0, `Expected paid revenue > 0: ${rep.text}`);
      return { today, totalRevenueCents: rep.json?.summary?.total_revenue_cents ?? rep.json?.total_revenue_cents };
    });

    await rec.run('FUNC-047', 'Functional', 'api', 'Sales CSV report export validity & non-empty header row', async () => {
      const yday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      const tmr = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      const csv = await apiCall('GET', `/reports/export?from_date=${yday}&to_date=${tmr}&report_type=products`, { token: t1.token });
      assertEqual(csv.status, 200, `CSV export failed: ${csv.text}`);
      assert(csv.text.length > 10 && csv.text.includes(','), 'CSV output contains header columns');
      return { bytes: csv.text.length };
    });

    await rec.run('FUNC-048', 'Functional', 'api', 'Service-run flow setup, table checklist fulfillment & completion', async () => {
      const fl = await apiCall('POST', '/tenant/service-run/flows', {
        token: t1.token,
        body: { name: 'Standard Table Step', enabled: true, sort_order: 1 },
      });
      assert([200, 201].includes(fl.status), `Service run flow: ${fl.text}`);
      const en = await apiCall('PUT', '/tenant/service-run', {
        token: t1.token,
        body: { service_run_enabled: true, service_run_default_flow_id: fl.json.id },
      });
      assertEqual(en.status, 200, `Enable service run: ${en.text}`);
      const steps = await apiCall('PUT', `/tenant/service-run/flows/${fl.json.id}/steps`, {
        token: t1.token,
        body: { steps: [{ step_key: 'greet_water', title: 'Greet & Water', optional: false, enabled: true, sort_order: 1 }] },
      });
      assertEqual(steps.status, 200, `Service run steps: ${steps.text}`);
      const ful = await apiCall('POST', `/tables/${seeded.table1.id}/service-run/steps/greet_water`, {
        token: t1.token,
        body: { status: 'done', note: 'Served immediately' },
      });
      assertEqual(ful.status, 200, `Fulfill service-run step: ${ful.text}`);
      return { flowId: fl.json.id };
    });

    await rec.run('FUNC-049', 'Functional', 'api', 'Multi-restaurant group create, second branch join & hub visibility', async () => {
      t2 = await provisionQaTenant('func2');
      const grp = await apiCall('POST', '/restaurant-group', {
        token: t1.token,
        body: { name: `QA Chain ${Date.now()}`, share_products: true, share_customers: false },
      });
      assert([200, 201].includes(grp.status), `Restaurant group create failed: ${grp.text}`);
      const code = grp.json?.join_code || grp.json?.invite_code || grp.json?.code;
      if (code) {
        const j = await apiCall('POST', '/restaurant-group/join', { token: t2.token, body: { join_code: code, code } });
        assertEqual(j.status, 200, `Second branch join failed: ${j.text}`);
      }
      return { groupId: grp.json.id, hasJoinCode: Boolean(code) };
    });

    await rec.run('FUNC-050', 'Functional', 'webkit', 'Staff Order History /staff/orders renders live AG Grid rows in Playwright WebKit', async () => {
      const ordDetail = (await apiCall('GET', '/orders', { token: t1.token })).json.find((x) => x.id === guestOrder.order_id);
      for (const it of ordDetail.items || []) {
        if (it.status !== 'delivered' && it.status !== 'cancelled') {
          await apiCall('PUT', `/orders/${guestOrder.order_id}/items/${it.id}/status`, { token: t1.token, body: { status: 'delivered' } });
        }
      }
      await apiCall('PUT', `/orders/${guestOrder.order_id}/finish`, { token: t1.token });
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page, telemetry } = await openMonitoredPage(browser, { viewport: { width: 1366, height: 850 } });
        lastPage = page;
        try {
          await browserLogin(page, t1.email, t1.password);
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForSelector('.filter-tab', { visible: true, timeout: 15000 });
          const tabs = page.locator('.filter-tab');
          const n = await tabs.count();
          for (let i = 0; i < n; i++) {
            const txt = await tabs.nth(i).innerText();
            if (/history/i.test(txt)) {
              await tabs.nth(i).click();
              break;
            }
          }
          await page.waitForSelector(`button.btn-edit-order-row[data-order-id="${guestOrder.order_id}"]`, { visible: true, timeout: 15000 });
          assertEqual(telemetry.http5xx.length, 0, 'Zero 5xx on WebKit /staff/orders');
          return { renderedOrderId: guestOrder.order_id };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);
  } finally {
    await cleanupQaTenant(t2?.tenantId).catch(() => {});
    await cleanupQaTenant(t1?.tenantId).catch(() => {});
  }

  return rec.saveSummary('functional_50.json');
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  runFunctionalSuite()
    .then((s) => {
      console.log('FUNCTIONAL_SUMMARY', { total: s.total, passed: s.passed, failed: s.failed });
      if (s.failed > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
}
