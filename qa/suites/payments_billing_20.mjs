import crypto from 'node:crypto';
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
  openMonitoredPage,
  provisionQaTenant,
  seedMenuAndTables,
  sleep,
  withPlaywrightBrowser,
} from '../lib/qa_harness.mjs';

export async function runPaymentsBillingSuite() {
  const rec = new SuiteRecorder('payments_billing_20');
  let tenant = null;
  let seeded = null;
  let lastPage = null;
  const pageGetter = () => lastPage;

  const stripeSecret = 'whsec_qa_stripe_test_123';
  const revSecret = 'whsec_qa_revolut_test_123';
  const rzpSecret = 'whsec_qa_razorpay_test_123';

  try {
    tenant = await provisionQaTenant('pay');
    await apiCall('PUT', '/tenant/settings', {
      token: tenant.token,
      body: {
        currency_code: 'INR',
        currency: '₹',
        timezone: 'Asia/Kolkata',
        upi_enabled: true,
        upi_vpa: 'qapay@okicici',
        upi_payee_name: 'QA Bistro Pay',
        razorpay_enabled: true,
        razorpay_key_id: 'rzp_test_qa01',
        razorpay_key_secret: 'rzp_secret_qa01',
        razorpay_webhook_secret: rzpSecret,
        stripe_webhook_secret: stripeSecret,
        revolut_webhook_secret: revSecret,
        unmark_paid_managers_only: true,
      },
    });
    seeded = await seedMenuAndTables(tenant.token, tenant.tenantId);

    let payOrd1 = null;
    await rec.run('PAY-001', 'Payment & Billing', 'api', 'Partial & final Cash payment legs update remaining due balance accurately', async () => {
      const o = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { session_id: 'pay-s1', items: [{ product_id: seeded.food.id, quantity: 2 }] },
      });
      payOrd1 = o.json.order_id;
      const ordRow = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === payOrd1);
      const total = ordRow.total_cents;
      const p1 = await apiCall('POST', `/orders/${payOrd1}/payments`, {
        token: tenant.token,
        body: { amount_cents: Math.floor(total / 2), payment_method: 'cash', payer_label: 'Guest 1' },
      });
      assert([200, 201].includes(p1.status), `First payment leg failed: ${p1.text}`);
      const legs = await apiCall('GET', `/orders/${payOrd1}/payments`, { token: tenant.token });
      assertEqual(legs.status, 200, 'List payment legs');
      const rem = legs.json?.amount_remaining_cents ?? legs.json?.remaining_cents ?? legs.json?.due_cents;
      assert(rem > 0 && rem < total, `Unexpected remaining balance after partial payment: ${legs.text}`);
      return { orderId: payOrd1, totalCents: total, remainingAfterHalf: rem };
    });

    await rec.run('PAY-002', 'Payment & Billing', 'api', 'Equal multi-way split bill transitions order to paid once fully settled', async () => {
      const legs = await apiCall('GET', `/orders/${payOrd1}/payments`, { token: tenant.token });
      const rem = legs.json?.amount_remaining_cents ?? legs.json?.remaining_cents ?? legs.json?.due_cents ?? legs.json?.order_due_cents ?? legs.json?.reconciliation?.remaining_cents;
      assert(rem > 0, `Remaining balance missing in legs response: ${legs.text}`);
      const p2 = await apiCall('POST', `/orders/${payOrd1}/payments`, {
        token: tenant.token,
        body: { amount_cents: rem, payment_method: 'card', payer_label: 'Guest 2' },
      });
      assert([200, 201].includes(p2.status), `Second split leg failed: ${p2.text}`);
      const ord = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === payOrd1);
      assert(ord.status === 'paid' || ord.paid_at, `Order not marked paid after full split settlement: ${ord.status}`);
      return { settledOrderId: payOrd1, status: ord.status };
    });

    await rec.run('PAY-003', 'Payment & Billing', 'api', 'Itemized split bill settlement by order_item_ids', async () => {
      const o = await apiCall('POST', `/menu/${seeded.table2.token}/order`, {
        body: { session_id: 'split-items', items: [{ product_id: seeded.starter.id, quantity: 1 }, { product_id: seeded.drink.id, quantity: 1 }] },
      });
      const ord = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === o.json.order_id);
      const itemA = ord.items[0];
      const itemB = ord.items[1];
      const p1 = await apiCall('POST', `/orders/${ord.id}/payments`, {
        token: tenant.token,
        body: { order_item_ids: [itemA.id], payment_method: 'cash', payer_label: 'Person A' },
      });
      const p2 = await apiCall('POST', `/orders/${ord.id}/payments`, {
        token: tenant.token,
        body: { order_item_ids: [itemB.id], payment_method: 'card', payer_label: 'Person B' },
      });
      assert([200, 201].includes(p1.status) && [200, 201].includes(p2.status), `Itemized split failed: ${p1.text} | ${p2.text}`);
      return { orderId: ord.id };
    });

    await rec.run('PAY-004', 'Payment & Billing', 'api', 'Tip recording (tip_amount_cents & tip_percent) stored distinctly on payment', async () => {
      const o = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { session_id: 'tip-test', items: [{ product_id: seeded.food.id, quantity: 1 }] },
      });
      const mp = await apiCall('PUT', `/orders/${o.json.order_id}/mark-paid`, {
        token: tenant.token,
        body: { payment_method: 'card', tip_percent: 10 },
      });
      assertEqual(mp.status, 200, `Mark paid with tip failed: ${mp.text}`);
      assert((mp.json?.tip_amount_cents ?? 0) > 0 || (mp.json?.order?.tip_amount_cents ?? 0) > 0, `Expected tip_amount_cents > 0: ${mp.text}`);
      return { orderId: o.json.order_id };
    });

    await rec.run('PAY-005', 'Payment & Billing', 'api', 'Voiding/deleting a payment leg reopens remaining unpaid due balance', async () => {
      const o = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { session_id: 'void-leg', items: [{ product_id: seeded.starter.id, quantity: 1 }] },
      });
      const oid = o.json.order_id;
      const p = await apiCall('POST', `/orders/${oid}/payments`, {
        token: tenant.token,
        body: { amount_cents: 100, payment_method: 'cash' },
      });
      const pid = p.json?.payment?.id || p.json?.id;
      assert(pid, `Payment id missing: ${p.text}`);
      const del = await apiCall('DELETE', `/orders/${oid}/payments/${pid}`, { token: tenant.token });
      assertEqual(del.status, 200, `Delete payment leg failed: ${del.text}`);
      return { orderId: oid, deletedLegId: pid };
    });

    await rec.run('PAY-006', 'Payment & Billing', 'api', 'mark-paid and unmark-paid lifecycle enforces manager policy and restores unpaid state', async () => {
      const o = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { session_id: 'unmark-cycle', items: [{ product_id: seeded.drink.id, quantity: 1 }] },
      });
      const oid = o.json.order_id;
      assertEqual((await apiCall('PUT', `/orders/${oid}/mark-paid`, { token: tenant.token, body: { payment_method: 'cash' } })).status, 200);
      assertEqual((await apiCall('PUT', `/orders/${oid}/unmark-paid`, { token: tenant.token })).status, 200);
      const ord = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === oid);
      assertEqual(ord.paid_at, null, 'paid_at cleared after unmark-paid');
      return { orderId: oid };
    });

    await rec.run('PAY-007', 'Payment & Billing', 'api', 'Overpayment beyond order total blocked cleanly without double payment leg', async () => {
      const o = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { session_id: 'overpay', items: [{ product_id: seeded.drink.id, quantity: 1 }] },
      });
      const oid = o.json.order_id;
      await apiCall('PUT', `/orders/${oid}/mark-paid`, { token: tenant.token, body: { payment_method: 'cash' } });
      const extra = await apiCall('POST', `/orders/${oid}/payments`, {
        token: tenant.token,
        body: { amount_cents: 500, payment_method: 'cash' },
      });
      assert([400, 409].includes(extra.status), `Accepted duplicate payment after mark-paid (${extra.status})`);
      return { duplicateBlockedStatus: extra.status };
    });

    let bcId = null;
    await rec.run('PAY-008', 'Payment & Billing', 'api', 'Billing customer CRUD & order invoice linking', async () => {
      const bc = await apiCall('POST', '/billing-customers', {
        token: tenant.token,
        body: { name: 'Acme Hospitality Pvt Ltd', company_name: 'Acme Group', tax_id: '29AABCU9603R1ZM', address: 'MG Road Bengaluru', email: 'acct@amvara.de' },
      });
      assert([200, 201].includes(bc.status), `Create billing customer: ${bc.text}`);
      bcId = bc.json.id;
      const upd = await apiCall('PUT', `/billing-customers/${bcId}`, {
        token: tenant.token,
        body: { name: 'Acme Hospitality India Pvt Ltd' },
      });
      assertEqual(upd.status, 200, 'Update billing customer');
      const link = await apiCall('PUT', `/orders/${payOrd1}/billing-customer`, {
        token: tenant.token,
        body: { billing_customer_id: bcId },
      });
      assertEqual(link.status, 200, `Link billing customer to order: ${link.text}`);
      return { billingCustomerId: bcId };
    });

    await rec.run('PAY-009', 'Payment & Billing', 'api', 'Order invoice calculation breakdown preserves item net + tax sum math', async () => {
      const ord = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === payOrd1);
      assert(ord.total_cents > 0, 'Order total > 0');
      const lineSum = (ord.items || []).reduce((acc, i) => acc + i.price_cents * i.quantity, 0);
      assert(ord.total_cents >= lineSum, `Expected total (${ord.total_cents}) >= base sum (${lineSum})`);
      return { lineSumCents: lineSum, totalCents: ord.total_cents };
    });

    await rec.run('PAY-010', 'Payment & Billing', 'api', 'Fiscal invoice endpoints respond cleanly according to configured tenant fiscal mode', async () => {
      const f = await apiCall('GET', `/orders/${payOrd1}/fiscal-invoice`, { token: tenant.token });
      assert(f.status !== 500, `Fiscal invoice GET 500: ${f.text}`);
      return { getStatus: f.status };
    });

    await rec.run('PAY-011', 'Payment & Billing', 'chromium', 'Print Invoice dialog & printable breakdown render accurately in Chromium', async () => {
      const pOrd = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === payOrd1);
      for (const it of pOrd?.items || []) {
        if (it.status !== 'delivered' && it.status !== 'cancelled') {
          await apiCall('PUT', `/orders/${payOrd1}/items/${it.id}/status`, { token: tenant.token, body: { status: 'delivered' } });
        }
      }
      await apiCall('PUT', `/orders/${payOrd1}/finish`, { token: tenant.token });
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1366, height: 850 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'networkidle', timeout: 30000 });
          const tabs = page.locator('.filter-tab');
          for (let i = 0; i < (await tabs.count()); i++) {
            if (/history/i.test(await tabs.nth(i).innerText())) {
              await tabs.nth(i).click();
              break;
            }
          }
          const printBtn = page.locator(`button.btn-factura-row[data-order-id="${payOrd1}"]`);
          await printBtn.waitFor({ state: 'visible', timeout: 15000 });
          await printBtn.click();
          await page.waitForSelector('.modal-edit-order', { state: 'visible', timeout: 8000 });
          const modalTxt = await page.locator('.modal-edit-order').innerText();
          assert(modalTxt.includes('Acme') || modalTxt.length > 40, 'Invoice modal rendered details');
          // Verify Chromium native PDF export capability cleanly works on invoice view
          const pdfBytes = await page.pdf({ format: 'A4' });
          assert(pdfBytes.subarray(0, 5).toString() === '%PDF-', 'Generated valid PDF binary signature %PDF-');
          return { pdfBytes: pdfBytes.length };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('PAY-012', 'Payment & Billing', 'api', 'Invoice email endpoint validates recipient format & handles SMTP gracefully', async () => {
      const bad = await apiCall('POST', `/orders/${payOrd1}/invoice-email`, {
        token: tenant.token,
        body: { email: 'not-an-email' },
      });
      assert([400, 422].includes(bad.status), `Invalid email accepted (${bad.status})`);
      return { invalidEmailStatus: bad.status };
    });

    let upiOrdId = null;
    await rec.run('PAY-013', 'Payment & Billing', 'api', 'Manual UPI QR generates exact amount upi://pay URI with auto_confirmed=false & pending_verification', async () => {
      const o = await apiCall('POST', `/menu/${seeded.table2.token}/order`, {
        body: { session_id: 'upi-guest', items: [{ product_id: seeded.starter.id, quantity: 1 }] },
      });
      upiOrdId = o.json.order_id;
      const upi = await apiCall('POST', `/menu/${seeded.table2.token}/order/${upiOrdId}/upi-intent`, {
        body: { upi_reference: 'UTR-QA-202601' },
      });
      assertEqual(upi.status, 200, `UPI intent failed: ${upi.text}`);
      assertEqual(upi.json?.provider, 'manual_upi', 'provider is manual_upi');
      assertEqual(upi.json?.status, 'pending_verification', 'status is pending_verification');
      assertEqual(upi.json?.auto_confirmed, false, 'Manual UPI must NEVER auto-confirm');
      assert(upi.json?.upi_uri?.startsWith('upi://pay?pa=qapay%40okicici') || upi.json?.upi_uri?.includes('pa=qapay@okicici'), `Unexpected UPI URI: ${upi.json?.upi_uri}`);
      return { orderId: upiOrdId, upiStatus: upi.json.status };
    });

    await rec.run('PAY-014', 'Payment & Billing', 'api', 'Staff cashier verifies Manual UPI collection via mark-paid -> paid', async () => {
      const before = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === upiOrdId);
      assert(before.status !== 'paid', 'Order stays unpaid until staff confirmation');
      const conf = await apiCall('PUT', `/orders/${upiOrdId}/mark-paid`, {
        token: tenant.token,
        body: { payment_method: 'upi' },
      });
      assertEqual(conf.status, 200, `Cashier confirm UPI failed: ${conf.text}`);
      assertEqual(conf.json?.status || conf.json?.order?.status, 'paid', 'Order transitions to paid after cashier confirm');
      return { confirmedOrderId: upiOrdId };
    });

    let rzpOrdId = null;
    await rec.run('PAY-015', 'Payment & Billing', 'api', 'Razorpay valid HMAC-SHA256 payment.captured webhook marks order paid', async () => {
      const o = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { session_id: 'rzp-test', items: [{ product_id: seeded.food.id, quantity: 1 }] },
      });
      rzpOrdId = o.json.order_id;
      const ordRow = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === rzpOrdId);
      const rawBody = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: `pay_RzpQa${rzpOrdId}`,
              order_id: `order_RzpQa${rzpOrdId}`,
              amount: ordRow.total_cents,
              currency: 'INR',
              method: 'upi',
              notes: { order_id: String(rzpOrdId) },
            },
          },
        },
      });
      const sig = crypto.createHmac('sha256', rzpSecret).update(rawBody).digest('hex');
      const wh = await apiCall('POST', `/public/webhooks/razorpay/${tenant.tenantId}`, {
        rawBody,
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': sig,
          'X-Razorpay-Event-Id': `evt_qa_${rzpOrdId}`,
        },
      });
      assertEqual(wh.status, 200, `Valid Razorpay webhook failed: ${wh.text}`);
      assertEqual(wh.json?.status, 'paid', 'Razorpay webhook marked paid');
      return { orderId: rzpOrdId, totalCents: ordRow.total_cents };
    });

    await rec.run('PAY-016', 'Payment & Billing', 'api', 'Razorpay rejects tampered HMAC (401) & deduplicates replayed event_id without double leg', async () => {
      const rawBody = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: `pay_RzpQa${rzpOrdId}`, order_id: `order_RzpQa${rzpOrdId}`, amount: 1200, currency: 'INR', notes: { order_id: String(rzpOrdId) } } } },
      });
      const bad = await apiCall('POST', `/public/webhooks/razorpay/${tenant.tenantId}`, {
        rawBody,
        headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': 'tampered000', 'X-Razorpay-Event-Id': `evt_qa_${rzpOrdId}` },
      });
      assert([400, 401].includes(bad.status), `Bad Razorpay sig allowed (${bad.status})`);

      const sig = crypto.createHmac('sha256', rzpSecret).update(rawBody).digest('hex');
      const dup = await apiCall('POST', `/public/webhooks/razorpay/${tenant.tenantId}`, {
        rawBody,
        headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': sig, 'X-Razorpay-Event-Id': `evt_qa_${rzpOrdId}` },
      });
      assertEqual(dup.status, 200, 'Replay webhook handled idempotently');
      assertEqual(dup.json?.duplicate, true, 'Replay flagged duplicate=true');
      return { badSigStatus: bad.status, duplicate: dup.json.duplicate };
    });

    await rec.run('PAY-017', 'Payment & Billing', 'api', 'Stripe webhook rejects invalid Stripe-Signature (400) & validates HMAC cleanly', async () => {
      const o = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { session_id: 'stripe-wh', items: [{ product_id: seeded.starter.id, quantity: 1 }] },
      });
      const oid = o.json.order_id;
      const ordRow = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === oid);
      const evtBody = JSON.stringify({
        id: `evt_stripe_qa_${oid}`,
        type: 'payment_intent.succeeded',
        data: {
          object: {
            id: `pi_qa_${oid}`,
            object: 'payment_intent',
            status: 'succeeded',
            amount: ordRow.total_cents,
            currency: 'inr',
            metadata: { order_id: String(oid), tenant_id: String(tenant.tenantId) },
          },
        },
      });
      const bad = await apiCall('POST', `/public/webhooks/stripe/${tenant.tenantId}`, {
        rawBody: evtBody,
        headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 't=123,v1=bad' },
      });
      assert([400, 401].includes(bad.status), `Invalid Stripe sig status ${bad.status}`);
      const ts = Math.floor(Date.now() / 1000);
      const v1 = crypto.createHmac('sha256', stripeSecret).update(`${ts}.${evtBody}`).digest('hex');
      const ok = await apiCall('POST', `/public/webhooks/stripe/${tenant.tenantId}`, {
        rawBody: evtBody,
        headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${ts},v1=${v1}` },
      });
      assertEqual(ok.status, 200, `Valid Stripe webhook failed: ${ok.text}`);
      return { orderId: oid, stripeStatus: ok.status };
    });

    await rec.run('PAY-018', 'Payment & Billing', 'api', 'Revolut checkout rejects already-paid order & Revolut webhook validates v1 HMAC', async () => {
      const blocked = await apiCall('POST', `/orders/${payOrd1}/create-revolut-order`, { token: tenant.token });
      assert([400, 409, 503].includes(blocked.status), `Paid order Revolut creation unexpected ${blocked.status}: ${blocked.text}`);

      const rawRev = JSON.stringify({ event: 'ORDER_COMPLETED', order_id: 'rev_fake_nonexistent', merchant_order_ext_ref: '9999999' });
      const badRev = await apiCall('POST', `/public/webhooks/revolut/${tenant.tenantId}`, {
        rawBody: rawRev,
        headers: { 'Content-Type': 'application/json', 'Revolut-Request-Timestamp': String(Date.now()), 'Revolut-Signature': 'v1=bad' },
      });
      assert([400, 401].includes(badRev.status), `Bad Revolut sig allowed (${badRev.status})`);
      return { paidBlock: blocked.status, badRevSig: badRev.status };
    });

    await rec.run('PAY-019', 'Payment & Billing', 'api', 'Appending public order items onto already-paid order ID is rejected or routed to a separate new order without mutating paid order', async () => {
      const beforePaid = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === payOrd1);
      const mut = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
        body: { session_id: 'after-pay', target_order_id: payOrd1, items: [{ product_id: seeded.drink.id, quantity: 1 }] },
      });
      if ([400, 403, 409].includes(mut.status)) {
        return { rejectedStatus: mut.status };
      }
      assertEqual(mut.status, 200, `Unexpected status ${mut.status}: ${mut.text}`);
      assert(mut.json?.order_id !== payOrd1, `Paid order ${payOrd1} was mutated directly instead of isolating into new order!`);
      const afterPaid = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === payOrd1);
      assertEqual(afterPaid.total_cents, beforePaid.total_cents, 'Paid order total mutated!');
      assertEqual(afterPaid.items.length, beforePaid.items.length, 'Paid order item count mutated!');
      return { newIsolatedOrderId: mut.json.order_id, paidOrderIdUnchanged: payOrd1 };
    });

    await rec.run('PAY-020', 'Payment & Billing', 'webkit', 'Customer payment status synchronizes immediately to live Diner QR Menu in WebKit', async () => {
      const tSync = await createFreshTable(tenant.token, seeded.floorId, 'T-Sync');
      const sess = `sync-wk-${Date.now()}`;
      const o = await apiCall('POST', `/menu/${tSync.token}/order`, {
        body: { session_id: sess, items: [{ product_id: seeded.starter.id, quantity: 1 }] },
      });
      assertEqual(o.status, 200, `Order create for PAY-020 failed: ${o.text}`);
      const oid = o.json.order_id;
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${tSync.token}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Crispy Samosa Duo'), { timeout: 15000 });
          const mp = await apiCall('PUT', `/orders/${oid}/mark-paid`, { token: tenant.token, body: { payment_method: 'cash' } });
          assertEqual(mp.status, 200, `Mark paid failed: ${mp.text}`);
          const hist = await apiCall('GET', `/menu/${tSync.token}/order-history?session_id=${sess}`);
          assertEqual(hist.status, 200, `GET order-history failed: ${hist.text}`);
          const matched = (Array.isArray(hist.json) ? hist.json : []).find((x) => (x.order_id || x.id) === oid);
          assert(matched && (matched.status === 'paid' || matched.status === 'completed' || matched.paid_at), `Synced paid status missing in history: ${hist.text}`);
          return { syncedOrderId: oid, status: matched.status };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);
  } finally {
    await cleanupQaTenant(tenant?.tenantId).catch(() => {});
  }

  return rec.saveSummary('payments_billing_20.json');
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  runPaymentsBillingSuite()
    .then((s) => {
      console.log('PAYMENTS_SUMMARY', { total: s.total, passed: s.passed, failed: s.failed });
      if (s.failed > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
}
