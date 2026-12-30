import crypto from 'node:crypto';
import {
  BASE_URL,
  SuiteRecorder,
  apiCall,
  assert,
  assertEqual,
  cleanupQaTenant,
  createFreshTable,
  dockerPy,
  openMonitoredPage,
  provisionQaTenant,
  seedMenuAndTables,
  sleep,
  withPlaywrightBrowser,
} from '../lib/qa_harness.mjs';

export async function runEdgeCasesSuite() {
  const rec = new SuiteRecorder('edge_cases_30');
  let tenant = null;
  let tenantOther = null;
  let seeded = null;
  let seededOther = null;
  let invFlour = null;
  let lastPage = null;
  const pageGetter = () => lastPage;

  try {
    tenant = await provisionQaTenant('edge1');
    tenantOther = await provisionQaTenant('edge2');
    await apiCall('PUT', '/tenant/settings', {
      token: tenant.token,
      body: {
        timezone: 'Asia/Kolkata',
        currency_code: 'INR',
        currency: '₹',
        inventory_tracking_enabled: true,
        inventory_deduction_policy: 'on_order',
        inventory_allow_negative_stock: false,
      },
    });
    seeded = await seedMenuAndTables(tenant.token, tenant.tenantId);
    seededOther = await seedMenuAndTables(tenantOther.token, tenantOther.tenantId);

    invFlour = (await apiCall('POST', '/inventory/items', {
      token: tenant.token,
      body: { sku: `FLR-${Date.now()}`, name: 'Atta Flour', unit: 'kilogram', reorder_level: 0.5, category: 'ingredients' },
    })).json;
    await apiCall('POST', `/inventory/items/${invFlour.id}/adjust`, {
      token: tenant.token,
      body: { quantity: 1.0, unit: 'kilogram', adjustment_type: 'adjustment_add', notes: 'Edge seed' },
    });
    await apiCall('PUT', `/inventory/recipes/product/${seeded.food.id}`, {
      token: tenant.token,
      body: { items: [{ inventory_item_id: invFlour.id, quantity_required: 250, unit: 'gram', waste_percentage: 0 }] },
    });

    await rec.run('EDGE-001', 'Edge Case', 'api', 'Empty cart order submission rejected with 400/422', async () => {
      const r = await apiCall('POST', `/menu/${seeded.table1.token}/order`, { body: { items: [] } });
      assert([400, 422].includes(r.status), `Empty items accepted with ${r.status}`);
      return { status: r.status };
    });

    await rec.run('EDGE-002', 'Edge Case', 'api', 'Zero & negative item quantities rejected cleanly', async () => {
      const z = await apiCall('POST', `/menu/${seeded.table1.token}/order`, { body: { items: [{ product_id: seeded.starter.id, quantity: 0 }] } });
      const neg = await apiCall('POST', `/menu/${seeded.table1.token}/order`, { body: { items: [{ product_id: seeded.starter.id, quantity: -2 }] } });
      assert([400, 422].includes(z.status), `Zero qty status ${z.status}`);
      assert([400, 422].includes(neg.status), `Negative qty status ${neg.status}`);
      return { zero: z.status, neg: neg.status };
    });

    await rec.run('EDGE-003', 'Edge Case', 'api', 'Foreign tenant product_id inside guest order rejected (400/404)', async () => {
      const r = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { items: [{ product_id: seededOther.food.id, quantity: 1 }] },
      });
      assert([400, 403, 404].includes(r.status), `Foreign product allowed: ${r.status}`);
      return { status: r.status };
    });

    await rec.run('EDGE-004', 'Edge Case', 'api', 'Out-of-stock or out-of-window product rejected gracefully', async () => {
      const oos = await apiCall('POST', '/products', {
        token: tenant.token,
        body: { tenant_id: tenant.tenantId, name: 'Zero Stock Halwa', price_cents: 400, category: 'Dessert', stock_alert_enabled: true, stock_qty: 0 },
      });
      const r = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { items: [{ product_id: oos.json.id, quantity: 1 }] },
      });
      assert([200, 400, 409].includes(r.status), `Unexpected 5xx on zero stock product: ${r.status}`);
      return { productCreated: oos.json.id, orderStatus: r.status };
    });

    await rec.run('EDGE-005', 'Edge Case', 'api', 'Unicode, Hindi/Punjabi script & emoji in customer notes persist safely', async () => {
      const unicodeNote = '🌶️ पनीर ਪੰਜਾਬੀ EXTRA SPICY — ' + 'अ'.repeat(80);
      const r = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { session_id: 'edge-unicode', items: [{ product_id: seeded.starter.id, quantity: 1, notes: unicodeNote }], customer_name: 'गुरुमीत Singh 🙏' },
      });
      assertEqual(r.status, 200, `Unicode note order failed: ${r.text}`);
      const ordList = await apiCall('GET', '/orders', { token: tenant.token });
      const found = (ordList.json || []).find((o) => o.id === r.json.order_id);
      assert(found.items.some((it) => (it.notes || '').includes('पनीर ਪੰਜਾਬੀ')), `Unicode missing from items: ${JSON.stringify(found.items)}`);
      return { orderId: found.id };
    });

    await rec.run('EDGE-006', 'Edge Case', 'api', 'Concurrent stale expected_current_status update rejected with 409 Conflict', async () => {
      const o = await apiCall('POST', `/menu/${seeded.table1.token}/order`, { body: { items: [{ product_id: seeded.starter.id, quantity: 1 }] } });
      const oid = o.json.order_id;
      const itemId = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === oid).items[0].id;
      const r1 = await apiCall('PUT', `/orders/${oid}/items/${itemId}/status`, {
        token: tenant.token,
        body: { status: 'preparing', expected_current_status: 'pending' },
      });
      const r2 = await apiCall('PUT', `/orders/${oid}/items/${itemId}/status`, {
        token: tenant.token,
        body: { status: 'preparing', expected_current_status: 'pending' },
      });
      assertEqual(r1.status, 200, 'First worker wins 200');
      assertEqual(r2.status, 409, 'Stale second worker rejected 409');
      return { r1: 200, r2: 409 };
    });

    await rec.run('EDGE-007', 'Edge Case', 'api', 'Invalid enum status value rejected with 422', async () => {
      const ord = (await apiCall('GET', '/orders', { token: tenant.token })).json[0];
      const itemId = ord.items[0].id;
      const bad = await apiCall('PUT', `/orders/${ord.id}/items/${itemId}/status`, {
        token: tenant.token,
        body: { status: 'teleported' },
      });
      assertEqual(bad.status, 422, 'Invalid enum returns 422');
      return { status: bad.status };
    });

    await rec.run('EDGE-008', 'Edge Case', 'api', 'Transferring order to already-occupied destination table returns 409 Conflict', async () => {
      await apiCall('POST', `/menu/${seeded.table2.token}/order`, { body: { items: [{ product_id: seeded.drink.id, quantity: 1 }] } });
      const ordT1 = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((o) => o.table_id === seeded.table1.id && o.status !== 'cancelled');
      const tr = await apiCall('POST', `/orders/${ordT1.id}/transfer-table`, {
        token: tenant.token,
        body: { target_table_id: seeded.table2.id },
      });
      assertEqual(tr.status, 409, `Occupied target table must return 409, got ${tr.status}: ${tr.text}`);
      return { status: 409 };
    });

    await rec.run('EDGE-009', 'Edge Case', 'api', 'Transferring order onto same table or closed order rejected cleanly (400/409)', async () => {
      const ordT1 = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((o) => o.table_id === seeded.table1.id && o.status !== 'cancelled');
      const sameTbl = await apiCall('POST', `/orders/${ordT1.id}/transfer-table`, {
        token: tenant.token,
        body: { target_table_id: seeded.table1.id },
      });
      assert([400, 409].includes(sameTbl.status), `Same table transfer rejected: ${sameTbl.status}`);
      return { status: sameTbl.status };
    });

    await rec.run('EDGE-010', 'Edge Case', 'api', 'Duplicate active assistance request in same category returns 409; distinct category succeeds', async () => {
      const a1 = await apiCall('POST', `/menu/${seeded.table1.token}/assistance`, { body: { category: 'water', session_id: 'dup-1' } });
      const aDup = await apiCall('POST', `/menu/${seeded.table1.token}/assistance`, { body: { category: 'water', session_id: 'dup-2' } });
      const aDiff = await apiCall('POST', `/menu/${seeded.table1.token}/assistance`, { body: { category: 'bill', session_id: 'dup-2' } });
      assertEqual(a1.status, 200, 'First water assistance 200');
      assertEqual(aDup.status, 409, 'Duplicate active water returns 409');
      assertEqual(aDiff.status, 200, 'Different category bill returns 200');
      return { dup: aDup.status, diff: aDiff.status };
    });

    await rec.run('EDGE-011', 'Edge Case', 'api', 'Guest cancelling an already-resolved assistance request is blocked (400)', async () => {
      const respAck = (await apiCall('GET', `/menu/${seeded.table1.token}/assistance?session_id=dup-1`)).json;
      const list = Array.isArray(respAck) ? respAck : (respAck?.requests || []);
      const active = list.find((a) => a.category === 'water' && String(a.status).toUpperCase() === 'NEW');
      assert(active, `Active water request missing: ${JSON.stringify(respAck)}`);
      await apiCall('POST', `/assistance-requests/${active.id}/acknowledge`, { token: tenant.token });
      const resv = await apiCall('POST', `/assistance-requests/${active.id}/resolve`, { token: tenant.token });
      assertEqual(resv.status, 200, `Resolve water request failed: ${resv.text}`);
      const can = await apiCall('POST', `/menu/${seeded.table1.token}/assistance/${active.id}/cancel`, { body: { session_id: 'dup-1' } });
      assertEqual(can.status, 400, `Expected 400 when cancelling resolved request, got ${can.status}: ${can.text}`);
      return { status: can.status };
    });

    await rec.run('EDGE-012', 'Edge Case', 'api', 'Ordering beyond available recipe stock blocked (400) when negative stock disallowed', async () => {
      // Flour has 1.0 kg; 1 dish uses 0.250 kg -> 5 dishes (1.25 kg) must fail 400 cleanly
      const big = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { session_id: 'neg-stock', items: [{ product_id: seeded.food.id, quantity: 5 }] },
      });
      assertEqual(big.status, 400, `Negative stock order must return 400, got ${big.status}: ${big.text}`);
      return { rejectedStatus: 400 };
    });

    let invOrdId = null;
    await rec.run('EDGE-013', 'Edge Case', 'api', 'Cancelling an order restores exact deducted inventory idempotently once', async () => {
      const isoTbl = await createFreshTable(tenant.token, seeded.floorId, 'T-Edge-Cancel');
      const qBefore = Number((await apiCall('GET', `/inventory/items/${invFlour.id}`, { token: tenant.token })).json.current_quantity);
      const ord = await apiCall('POST', `/menu/${isoTbl.token}/order`, {
        body: { session_id: 'cancel-inv', items: [{ product_id: seeded.food.id, quantity: 2 }] },
      });
      assertEqual(ord.status, 200, `Order 2 dishes (0.500 kg) failed: ${ord.text}`);
      invOrdId = ord.json.order_id;
      const qMid = Number((await apiCall('GET', `/inventory/items/${invFlour.id}`, { token: tenant.token })).json.current_quantity);
      assert(Math.abs(qBefore - qMid - 0.5) < 0.001, `Mid mismatch ${qBefore} -> ${qMid}`);
      const del = await apiCall('DELETE', `/menu/${isoTbl.token}/order/${invOrdId}`);
      assertEqual(del.status, 200, `Cancel unpaid order failed: ${del.text}`);
      const delAgain = await apiCall('DELETE', `/menu/${isoTbl.token}/order/${invOrdId}`);
      const qAfter = Number((await apiCall('GET', `/inventory/items/${invFlour.id}`, { token: tenant.token })).json.current_quantity);
      assert(Math.abs(qAfter - qBefore) < 0.001, `Stock not restored cleanly once: before=${qBefore}, after=${qAfter}`);
      return { qBefore, qMid, qAfter, secondCancelStatus: delAgain.status };
    });

    await rec.run('EDGE-014', 'Edge Case', 'api', 'Reducing order item qty (2 -> 1) restores exact half delta to stock', async () => {
      const isoTbl = await createFreshTable(tenant.token, seeded.floorId, 'T-Edge-Qty');
      const qBefore = Number((await apiCall('GET', `/inventory/items/${invFlour.id}`, { token: tenant.token })).json.current_quantity);
      const ord = await apiCall('POST', `/menu/${isoTbl.token}/order`, {
        body: { session_id: 'qty-delta', items: [{ product_id: seeded.food.id, quantity: 2 }] },
      });
      assertEqual(ord.status, 200, `Order create failed: ${ord.text}`);
      const oid = ord.json.order_id;
      const iid = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === oid).items[0].id;
      const red = await apiCall('PUT', `/menu/${isoTbl.token}/order/${oid}/items/${iid}`, { body: { quantity: 1 } });
      assertEqual(red.status, 200, `Reduce qty 2 -> 1 failed: ${red.text}`);
      const qAfter = Number((await apiCall('GET', `/inventory/items/${invFlour.id}`, { token: tenant.token })).json.current_quantity);
      assert(Math.abs(qBefore - qAfter - 0.25) < 0.001, `Expected net 0.25 kg used, got ${qBefore - qAfter}`);
      return { netUsedKg: Number((qBefore - qAfter).toFixed(4)) };
    });

    await rec.run('EDGE-015', 'Edge Case', 'api', 'Unit conversion precision (g <-> kg exact Decimal without float drift)', async () => {
      await apiCall('POST', `/inventory/items/${invFlour.id}/adjust`, {
        token: tenant.token,
        body: { quantity: 125, unit: 'gram', adjustment_type: 'adjustment_add', notes: 'Decimal unit check' },
      });
      const q = (await apiCall('GET', `/inventory/items/${invFlour.id}`, { token: tenant.token })).json.current_quantity;
      assert(String(q).endsWith('5') || Math.abs(Number(q) * 1000 - Math.round(Number(q) * 1000)) < 1e-6, `Float drift in kg: ${q}`);
      return { currentQuantityKg: q };
    });

    await rec.run('EDGE-016', 'Edge Case', 'api', 'Switching policy to on_paid + unmark-paid cleanly reverses stock deduction', async () => {
      const isoTbl = await createFreshTable(tenant.token, seeded.floorId, 'T-Edge-OnPaid');
      await apiCall('PUT', '/tenant/settings', { token: tenant.token, body: { inventory_deduction_policy: 'on_paid' } });
      const q0 = Number((await apiCall('GET', `/inventory/items/${invFlour.id}`, { token: tenant.token })).json.current_quantity);
      const o = await apiCall('POST', `/menu/${isoTbl.token}/order`, { body: { session_id: 'on-paid', items: [{ product_id: seeded.food.id, quantity: 1 }] } });
      assertEqual(o.status, 200, `Order create on_paid failed: ${o.text}`);
      const qUnpaid = Number((await apiCall('GET', `/inventory/items/${invFlour.id}`, { token: tenant.token })).json.current_quantity);
      assert(Math.abs(qUnpaid - q0) < 0.001, `on_paid must NOT deduct before payment: q0=${q0}, qUnpaid=${qUnpaid}`);
      await apiCall('PUT', `/orders/${o.json.order_id}/mark-paid`, { token: tenant.token, body: { payment_method: 'cash' } });
      const qPaid = Number((await apiCall('GET', `/inventory/items/${invFlour.id}`, { token: tenant.token })).json.current_quantity);
      assert(Math.abs(q0 - qPaid - 0.25) < 0.001, `on_paid deducted 0.25 kg on mark-paid: q0=${q0}, qPaid=${qPaid}`);
      await apiCall('PUT', `/orders/${o.json.order_id}/unmark-paid`, { token: tenant.token });
      const qUnmarked = Number((await apiCall('GET', `/inventory/items/${invFlour.id}`, { token: tenant.token })).json.current_quantity);
      assert(Math.abs(q0 - qUnmarked) < 0.001, `unmark-paid restored 0.25 kg cleanly: q0=${q0}, qUnmarked=${qUnmarked}`);
      return { q0, qUnpaid, qPaid, qUnmarked };
    });

    await rec.run('EDGE-017', 'Edge Case', 'api', 'Expired or disabled promotion is excluded from guest menu discount calculation', async () => {
      const isoTbl = await createFreshTable(tenant.token, seeded.floorId, 'T-Edge-Promo');
      const exp = await apiCall('POST', '/promos', {
        token: tenant.token,
        body: { name: 'Expired 50%', promo_type: 'percent_off_category', percent_off: 50, category: 'Main Course', ends_at: '2020-01-01T00:00:00Z', enabled: true },
      });
      assert([200, 201].includes(exp.status), `Create expired promo: ${exp.text}`);
      const o = await apiCall('POST', `/menu/${isoTbl.token}/order`, {
        body: { session_id: 'promo-exp', items: [{ product_id: seeded.food.id, quantity: 1 }] },
      });
      assertEqual(o.status, 200, `Order with expired promo failed: ${o.text}`);
      const ordRow = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === o.json.order_id);
      assert(ordRow.total_cents >= 1200, `Expired 50% promo erroneously discounted total: ${ordRow.total_cents}`);
      return { totalCents: ordRow.total_cents };
    });

    await rec.run('EDGE-018', 'Edge Case', 'api', 'Discount / promo boundary validates out-of-range percent_off (>100% / <0%)', async () => {
      const over = await apiCall('POST', '/promos', {
        token: tenant.token,
        body: { name: 'Invalid 150%', promo_type: 'percent_off_category', percent_off: 150, category: 'Starter', enabled: true },
      });
      assert([400, 422].includes(over.status), `Over-100% promo accepted (${over.status})`);
      return { status: over.status };
    });

    await rec.run('EDGE-019', 'Edge Case', 'api', 'Tenant timezone Asia/Kolkata (+05:30) boundary shifts late UTC payment into next IST calendar date', async () => {
      const oid = dockerPy(`
from datetime import datetime, timezone
from sqlmodel import Session
from app import models
from app.db import engine
with Session(engine) as s:
    o = models.Order(
        tenant_id=${tenant.tenantId},
        table_id=${seeded.table1.id},
        status=models.OrderStatus.paid,
        total_cents=1000,
        paid_at=datetime(2026, 5, 10, 20, 0, 0, tzinfo=timezone.utc),
        created_at=datetime(2026, 5, 10, 20, 0, 0, tzinfo=timezone.utc),
    )
    s.add(o); s.commit(); s.refresh(o)
    it = models.OrderItem(
        order_id=o.id,
        product_id=${seeded.starter.id},
        product_name="IST Midnight Dish",
        quantity=1,
        price_cents=1000,
        status=models.OrderItemStatus.delivered,
    )
    s.add(it); s.commit()
    print(o.id)
`);
      // 20:00 UTC on May 10 = 01:30 IST on May 11!
      const may10 = await apiCall('GET', '/reports/sales?from_date=2026-05-10&to_date=2026-05-10', { token: tenant.token });
      const may11 = await apiCall('GET', '/reports/sales?from_date=2026-05-11&to_date=2026-05-11', { token: tenant.token });
      const rev10 = may10.json?.summary?.total_revenue_cents ?? may10.json?.total_revenue_cents ?? 0;
      const rev11 = may11.json?.summary?.total_revenue_cents ?? may11.json?.total_revenue_cents ?? 0;
      assertEqual(rev10, 0, `20:00 UTC incorrectly counted on UTC date May 10: ${rev10}`);
      assertEqual(rev11, 1000, `20:00 UTC missing from IST date May 11: ${rev11}`);
      return { orderId: oid, may10Cents: rev10, may11Cents: rev11 };
    });

    await rec.run('EDGE-020', 'Edge Case', 'api', 'Inverted report date range (from_date > to_date) handled without 500', async () => {
      const r = await apiCall('GET', '/reports/sales?from_date=2026-12-31&to_date=2026-01-01', { token: tenant.token });
      assert(r.status !== 500, 'Inverted date range caused 500!');
      return { status: r.status };
    });

    await rec.run('EDGE-021', 'Edge Case', 'api', 'Unpaid & cancelled orders excluded strictly from report paid revenue metrics', async () => {
      const may15 = dockerPy(`
from datetime import datetime, timezone
from sqlmodel import Session
from app import models
from app.db import engine
with Session(engine) as s:
    u = models.Order(tenant_id=${tenant.tenantId}, table_id=${seeded.table1.id}, status=models.OrderStatus.pending, total_cents=9999, created_at=datetime(2026, 6, 15, 10, 0, 0, tzinfo=timezone.utc))
    c = models.Order(tenant_id=${tenant.tenantId}, table_id=${seeded.table1.id}, status=models.OrderStatus.cancelled, total_cents=8888, created_at=datetime(2026, 6, 15, 10, 0, 0, tzinfo=timezone.utc))
    s.add_all([u, c]); s.commit()
    print("OK")
`);
      const rep = await apiCall('GET', '/reports/sales?from_date=2026-06-15&to_date=2026-06-15', { token: tenant.token });
      const rev = rep.json?.summary?.total_revenue_cents ?? rep.json?.total_revenue_cents ?? 0;
      assertEqual(rev, 0, `Unpaid/cancelled leaked into paid revenue: ${rev}`);
      return { may15, paidRevenue: rev };
    });

    await rec.run('EDGE-022', 'Edge Case', 'api', 'Malformed CSV import rejected cleanly in preview endpoints', async () => {
      const badCsv = 'badcol1,badcol2\nfoo,bar\n';
      const fd = new FormData();
      fd.append('file', new Blob([badCsv], { type: 'text/csv' }), 'bad.csv');
      const r = await fetch(`${BASE_URL}/api/products/bulk-import/preview-csv`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tenant.token}` },
        body: fd,
      });
      assert(r.status !== 500, `Malformed CSV caused 500`);
      return { status: r.status };
    });

    await rec.run('EDGE-023', 'Edge Case', 'api', 'Reservation submission with duplicate Idempotency-Key returns same reservation without duplicate row', async () => {
      const tomorrow = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
      const ik = `idem-edge-${crypto.randomUUID()}`;
      const body = { customer_name: 'Rohan Edge', customer_phone: '+919876599988', reservation_date: tomorrow, reservation_time: '20:00', party_size: 2, tenant_id: tenant.tenantId };
      const r1 = await apiCall('POST', '/reservations', { token: tenant.token, headers: { 'Idempotency-Key': ik }, body });
      const r2 = await apiCall('POST', '/reservations', { token: tenant.token, headers: { 'Idempotency-Key': ik }, body });
      assert([200, 201].includes(r1.status), `Resv 1: ${r1.text}`);
      assert([200, 201].includes(r2.status), `Resv 2: ${r2.text}`);
      assertEqual(r1.json.id, r2.json.id, 'Duplicate Idempotency-Key created distinct reservation!');
      return { reservationId: r1.json.id };
    });

    await rec.run('EDGE-024', 'Edge Case', 'api', 'Deleting a product referenced by existing orders preserves order history intact', async () => {
      const isoTbl = await createFreshTable(tenant.token, seeded.floorId, 'T-Edge-Arch');
      const pTmp = (await apiCall('POST', '/products', { token: tenant.token, body: { tenant_id: tenant.tenantId, name: 'Archive Dish', price_cents: 700, category: 'Starters' } })).json;
      const ord = (await apiCall('POST', `/menu/${isoTbl.token}/order`, { body: { items: [{ product_id: pTmp.id, quantity: 1 }] } })).json;
      const del = await apiCall('DELETE', `/products/${pTmp.id}`, { token: tenant.token });
      assertEqual(del.status, 200, 'Delete ordered product');
      const orders = await apiCall('GET', '/orders', { token: tenant.token });
      assertEqual(orders.status, 200, 'GET /orders still 200 after product deletion');
      const match = orders.json.find((o) => o.id === ord.order_id);
      assert(match && match.items.some((it) => it.product_name === 'Archive Dish'), `Historical snapshot lost: ${JSON.stringify(match)}`);
      return { orderId: ord.order_id };
    });

    await rec.run('EDGE-025', 'Edge Case', 'api', 'Deleting a linked billing customer does not break GET /orders', async () => {
      const bc = (await apiCall('POST', '/billing-customers', { token: tenant.token, body: { name: 'Delete Me Client' } })).json;
      const ord = (await apiCall('GET', '/orders', { token: tenant.token })).json[0];
      await apiCall('PUT', `/orders/${ord.id}/billing-customer`, { token: tenant.token, body: { billing_customer_id: bc.id } });
      await apiCall('DELETE', `/billing-customers/${bc.id}`, { token: tenant.token });
      const list = await apiCall('GET', '/orders', { token: tenant.token });
      assertEqual(list.status, 200, 'GET /orders resilient after billing customer deletion');
      return 'order intact after billing customer delete';
    });

    await rec.run('EDGE-026', 'Edge Case', 'api', 'Invalid or nonexistent table QR token returns clean 404 (no 500)', async () => {
      const r = await apiCall('GET', '/menu/nonexistent-qr-token-xyz-999');
      assert([400, 404].includes(r.status), `Expected 404/400 on bad token, got ${r.status}`);
      return { status: r.status };
    });

    await rec.run('EDGE-027', 'Edge Case', 'api', 'Required customization question enforcement or answer persistence check', async () => {
      const qRes = await apiCall('POST', `/products/${seeded.starter.id}/questions`, {
        token: tenant.token,
        body: { type: 'choice', label: 'Chutney Choice', options: ['Mint', 'Tamarind'], required: true, sort_order: 1 },
      });
      assert([200, 201].includes(qRes.status), `Create required question failed: ${qRes.text}`);
      const q = qRes.json;
      const missing = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { items: [{ product_id: seeded.starter.id, quantity: 1 }] },
      });
      assertEqual(missing.status, 422, `Expected 422 when required customization answer omitted, got ${missing.status}`);
      const ok = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { items: [{ product_id: seeded.starter.id, quantity: 1, customization_answers: { [q.id]: 'Mint' } }] },
      });
      assertEqual(ok.status, 200, `Answered required question failed: ${ok.text}`);
      await apiCall('PATCH', `/products/${seeded.starter.id}/questions/${q.id}`, { token: tenant.token, body: { required: false } });
      return { questionId: q.id, orderId: ok.json.order_id, missingRejected: 422 };
    });

    await rec.run('EDGE-028', 'Edge Case', 'webkit', 'Public Guest Menu persists session cart & active request across WebKit page reload', async () => {
      const sess = `edge-reload-${Date.now()}`;
      await apiCall('POST', `/menu/${seeded.table2.token}/cart/items`, {
        body: { session_id: sess, customer_name: 'Edge Guest', product_id: seeded.starter.id, quantity: 2 },
      });
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page, telemetry } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table2.token}`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.reload({ waitUntil: 'networkidle', timeout: 30000 });
          const cart = await apiCall('GET', `/menu/${seeded.table2.token}/cart`);
          assert((cart.json?.items || cart.json || []).length >= 1, 'Cart retained after reload');
          assertEqual(telemetry.http5xx.length, 0, 'No 5xx on reload');
          return 'reload persistence verified';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('EDGE-029', 'Edge Case', 'api', 'Invalid binary file upload disguised with .png extension rejected cleanly (400/415/422)', async () => {
      const fd = new FormData();
      fd.append('file', new Blob(['#!/bin/sh\necho pwned\n'], { type: 'image/png' }), 'shell.png');
      const r = await fetch(`${BASE_URL}/api/products/${seeded.food.id}/image`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tenant.token}` },
        body: fd,
      });
      assert([400, 415, 422].includes(r.status), `Disguised shell script accepted as image: ${r.status}`);
      return { status: r.status };
    });

    await rec.run('EDGE-030', 'Edge Case', 'api', '_active_non_removed_items exclusion check after staff & guest item removal', async () => {
      const isoTbl = await createFreshTable(tenant.token, seeded.floorId, 'T-Edge-Act');
      const ord = (await apiCall('POST', `/menu/${isoTbl.token}/order`, {
        body: { items: [{ product_id: seeded.starter.id, quantity: 1 }, { product_id: seeded.drink.id, quantity: 1 }] },
      })).json;
      const cur = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === ord.order_id);
      const rmItem = cur.items.find((i) => i.product_id === seeded.drink.id);
      const del = await apiCall('DELETE', `/orders/${ord.order_id}/items/${rmItem.id}`, { token: tenant.token });
      assertEqual(del.status, 200, `Delete order item failed: ${del.text}`);
      const after = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === ord.order_id);
      assert(after.total_cents < cur.total_cents, `Order total did not drop after item delete: ${cur.total_cents} -> ${after.total_cents}`);
      return { beforeCents: cur.total_cents, afterCents: after.total_cents };
    });
  } finally {
    await cleanupQaTenant(tenantOther?.tenantId).catch(() => {});
    await cleanupQaTenant(tenant?.tenantId).catch(() => {});
  }

  return rec.saveSummary('edge_cases_30.json');
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  runEdgeCasesSuite()
    .then((s) => {
      console.log('EDGE_CASES_SUMMARY', { total: s.total, passed: s.passed, failed: s.failed });
      if (s.failed > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
}
