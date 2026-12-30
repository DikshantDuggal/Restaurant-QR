import fs from 'node:fs';
import path from 'node:path';
import {
  ART_DIR,
  BASE_URL,
  apiCall,
  browserLogin,
  cleanupQaTenant,
  countRemainingQaTenants,
  openMonitoredPage,
  provisionQaTenant,
  seedMenuAndTables,
  sleep,
  withPlaywrightBrowser,
} from './lib/qa_harness.mjs';

async function main() {
  const tenant = await provisionQaTenant('ev');
  try {
    const seeded = await seedMenuAndTables(tenant.token, tenant.tenantId);

    // 1. Capture BUG-022 (unlabeled .add-to-cart-btn) + cold FOUK evidence
    await withPlaywrightBrowser('chromium', async (browser) => {
      const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
      try {
        await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 15000 });
        await page.screenshot({ path: path.join(ART_DIR, 'bug024_cold_fouk_menu.png'), fullPage: true });
        await page.waitForFunction(() => document.body.innerText.includes('Call Waiter'), { timeout: 15000 });

        const unlabeled = await page.evaluate(() => {
          const btns = [...document.querySelectorAll('button.add-to-cart-btn')];
          btns.forEach((b) => { b.style.outline = '3px solid #dc2626'; });
          return btns.map((b) => ({
            cls: b.className,
            text: (b.innerText || '').trim(),
            ariaLabel: b.getAttribute('aria-label'),
            title: b.getAttribute('title'),
          }));
        });
        await page.screenshot({ path: path.join(ART_DIR, 'bug022_unlabeled_buttons.png'), fullPage: true });

        fs.writeFileSync(
          path.join(ART_DIR, 'bug022_and_i18n_check.json'),
          JSON.stringify({ unlabeled }, null, 2)
        );
      } finally {
        await context.close();
      }
    });

    // 2. Capture BUG-020 (NG0100 + POST /api/client-errors 500 on /staff/orders)
    await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
      body: { session_id: 'ev-ord', items: [{ product_id: seeded.food.id, quantity: 1 }] },
    });
    // Wait >11s so relative timestamp transitions from "Just now" to "${diffSeconds}s ago" (NG0100 trigger)
    await sleep(12000);
    await withPlaywrightBrowser('chromium', async (browser) => {
      const { context, page, telemetry } = await openMonitoredPage(browser, { viewport: { width: 1366, height: 850 } });
      try {
        await browserLogin(page, tenant.email, tenant.password);
        await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'networkidle', timeout: 30000 });
        await sleep(3000);
        await page.screenshot({ path: path.join(ART_DIR, 'bug020_staff_orders_ng0100.png'), fullPage: true });
        fs.writeFileSync(
          path.join(ART_DIR, 'bug020_telemetry.json'),
          JSON.stringify(
            {
              http5xxCount: telemetry.http5xx.length,
              http5xx: telemetry.http5xx.slice(0, 5),
              consoleErrorCount: telemetry.consoleErrors.length,
              firstConsoleError: telemetry.consoleErrors[0]?.slice(0, 500) || null,
            },
            null,
            2
          )
        );
      } finally {
        await context.close();
      }
    });

    // 3. Capture BUG-021 (fake .png shell payload upload accepted with 200 OK)
    const fd = new FormData();
    fd.append('file', new Blob(['#!/bin/sh\necho pwned\n'], { type: 'image/png' }), 'shell.png');
    const upRes = await fetch(`${BASE_URL}/api/products/${seeded.food.id}/image`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tenant.token}` },
      body: fd,
    });
    const upBody = await upRes.text();
    fs.writeFileSync(
      path.join(ART_DIR, 'bug021_upload_bypass.json'),
      JSON.stringify({ status: upRes.status, responseBody: upBody }, null, 2)
    );
  } finally {
    await cleanupQaTenant(tenant.tenantId).catch(() => {});
  }
  console.log('EVIDENCE_DONE leftover=', countRemainingQaTenants());
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
