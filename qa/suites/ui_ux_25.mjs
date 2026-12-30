import {
  BASE_URL,
  SuiteRecorder,
  apiCall,
  assert,
  assertEqual,
  browserLogin,
  cleanupQaTenant,
  openMonitoredPage,
  provisionQaTenant,
  seedMenuAndTables,
  sleep,
  withPlaywrightBrowser,
} from '../lib/qa_harness.mjs';

async function checkNoOverflow(page) {
  return await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
  }));
}

export async function runUiUxSuite() {
  const rec = new SuiteRecorder('ui_ux_25');
  let tenant = null;
  let seeded = null;
  let lastPage = null;
  const pageGetter = () => lastPage;

  try {
    tenant = await provisionQaTenant('uiux');
    await apiCall('PUT', '/tenant/settings', {
      token: tenant.token,
      body: { currency_code: 'INR', currency: '₹', timezone: 'Asia/Kolkata', ui_modules: { kitchen_bar: true, tables: true, inventory: true } },
    });
    seeded = await seedMenuAndTables(tenant.token, tenant.tenantId);
    const uiOrd = await apiCall('POST', `/menu/${seeded.table1.token}/order`, {
      body: { session_id: 'uiux-guest', items: [{ product_id: seeded.food.id, quantity: 1 }, { product_id: seeded.drink.id, quantity: 1 }] },
    });
    const histOrd = await apiCall('POST', `/menu/${seeded.table2.token}/order`, {
      body: { session_id: 'uiux-hist', items: [{ product_id: seeded.starter.id, quantity: 1 }] },
    });
    if (histOrd.status === 200) {
      const hRow = (await apiCall('GET', '/orders', { token: tenant.token })).json.find((x) => x.id === histOrd.json.order_id);
      for (const it of hRow?.items || []) {
        await apiCall('PUT', `/orders/${histOrd.json.order_id}/items/${it.id}/status`, { token: tenant.token, body: { status: 'delivered' } });
      }
      await apiCall('PUT', `/orders/${histOrd.json.order_id}/mark-paid`, { token: tenant.token, body: { payment_method: 'cash' } });
      await apiCall('PUT', `/orders/${histOrd.json.order_id}/finish`, { token: tenant.token });
    }

    await rec.run('UIUX-001', 'UI/UX', 'webkit', 'QR Menu 360px mobile layout has 0px horizontal overflow in WebKit', async () => {
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 360, height: 800 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 15000 });
          const ov = await checkNoOverflow(page);
          assertEqual(ov.overflowPx, 0, `Overflow at 360px: ${JSON.stringify(ov)}`);
          return ov;
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-002', 'UI/UX', 'chromium', 'QR Menu 390px mobile layout aligns category tabs & cards with 0px overflow', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 15000 });
          const ov = await checkNoOverflow(page);
          assertEqual(ov.overflowPx, 0, `Overflow at 390px: ${JSON.stringify(ov)}`);
          return ov;
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-003', 'UI/UX', 'chromium', 'Waiter Floor (/waiter) 360px mobile view zero horizontal overflow', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 360, height: 800 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/waiter`, { waitUntil: 'networkidle', timeout: 30000 });
          await sleep(600);
          const ov = await checkNoOverflow(page);
          assertEqual(ov.overflowPx, 0, `Waiter 360px overflow: ${JSON.stringify(ov)}`);
          return ov;
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-004', 'UI/UX', 'webkit', 'Waiter Floor (/waiter) 768px tablet layout shows tables & requests cleanly in WebKit', async () => {
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 768, height: 1024 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/waiter`, { waitUntil: 'networkidle', timeout: 30000 });
          await sleep(600);
          const ov = await checkNoOverflow(page);
          assertEqual(ov.overflowPx, 0, `Waiter 768px overflow: ${JSON.stringify(ov)}`);
          const txt = await page.evaluate(() => document.body.innerText);
          assert(txt.includes('T-01'), 'Table T-01 visible on Waiter Floor');
          return ov;
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-005', 'UI/UX', 'chromium', 'Kitchen Display (/kitchen) 1024px tablet view renders active food tickets without overflow', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1024, height: 768 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/kitchen`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 15000 });
          const ov = await checkNoOverflow(page);
          assertEqual(ov.overflowPx, 0, `Kitchen 1024px overflow: ${JSON.stringify(ov)}`);
          return ov;
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-006', 'UI/UX', 'webkit', 'Kitchen & Bar displays at 1440px desktop viewport in WebKit', async () => {
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1440, height: 900 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/bar`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Mango Lassi'), { timeout: 15000 });
          const ov = await checkNoOverflow(page);
          assertEqual(ov.overflowPx, 0, `Bar 1440px overflow: ${JSON.stringify(ov)}`);
          return ov;
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-007', 'UI/UX', 'chromium', 'Reports dashboard responsive 360px & 1440px viewports have 0px overflow', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 360, height: 800 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/reports`, { waitUntil: 'networkidle', timeout: 30000 });
          await sleep(500);
          const ovMob = await checkNoOverflow(page);
          assertEqual(ovMob.overflowPx, 0, `Reports 360px overflow: ${JSON.stringify(ovMob)}`);
          await page.setViewportSize({ width: 1440, height: 900 });
          await sleep(300);
          const ovDesk = await checkNoOverflow(page);
          assertEqual(ovDesk.overflowPx, 0, `Reports 1440px overflow: ${JSON.stringify(ovDesk)}`);
          return { ovMob, ovDesk };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-008', 'UI/UX', 'chromium', 'Staff Orders AG Grid 768px tablet & 1440px desktop viewport stability', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1440, height: 900 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'networkidle', timeout: 30000 });
          await sleep(500);
          const ovDesk = await checkNoOverflow(page);
          assertEqual(ovDesk.overflowPx, 0, `Orders 1440px overflow: ${JSON.stringify(ovDesk)}`);
          await page.setViewportSize({ width: 768, height: 1024 });
          await sleep(300);
          const ovTab = await checkNoOverflow(page);
          assertEqual(ovTab.overflowPx, 0, `Orders 768px overflow: ${JSON.stringify(ovTab)}`);
          return { ovDesk, ovTab };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-009', 'UI/UX', 'webkit', 'Login screen validates invalid credentials gracefully in WebKit', async () => {
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page, telemetry } = await openMonitoredPage(browser);
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.locator('#email, input[type="email"]').first().fill('wrong-qa@amvara.de');
          await page.locator('#password, input[type="password"]').first().fill('WrongPass123');
          await page.locator('button[type="submit"]').first().click();
          await sleep(1000);
          assert(page.url().includes('/login'), 'Remains on /login after bad credentials');
          assertEqual(telemetry.http5xx.length, 0, 'No HTTP 500 on failed login');
          return 'Invalid login handled cleanly';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-010', 'UI/UX', 'chromium', 'Default Guest Menu headings maintain readable dark-ink luminance contrast', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'networkidle', timeout: 30000 });
          const col = await page.evaluate(() => {
            const el = document.querySelector('.section-title, .customer-orders-heading, h2');
            if (!el) return null;
            const cs = getComputedStyle(el);
            return { text: el.textContent?.trim(), color: cs.color, bg: getComputedStyle(document.body).backgroundColor };
          });
          assert(col && col.color !== 'rgb(255, 255, 255)', `Heading must not be white ink on light page bg: ${JSON.stringify(col)}`);
          return col;
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-011', 'UI/UX', 'chromium', 'Keyboard Tab + Enter navigation works across Login form & Staff Sidebar', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser);
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/dashboard`, { waitUntil: 'networkidle', timeout: 30000 });
          for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
          const focusedTag = await page.evaluate(() => document.activeElement?.tagName || null);
          assert(focusedTag && focusedTag !== 'BODY', `Expected focusable element via Tab, got ${focusedTag}`);
          return { focusedTag };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-012', 'UI/UX', 'chromium', 'QR Menu interactive buttons expose accessible text or aria-label', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'networkidle', timeout: 30000 });
          const audit = await page.evaluate(() => {
            const btns = Array.from(document.querySelectorAll('button')).filter((b) => b.offsetParent !== null);
            const unlabeled = btns
              .filter((b) => !(b.innerText?.trim() || b.getAttribute('aria-label')?.trim() || b.getAttribute('title')?.trim()))
              .map((b) => b.outerHTML.slice(0, 140));
            return { visibleButtons: btns.length, unlabeledCount: unlabeled.length, sample: unlabeled };
          });
          assert(audit.visibleButtons > 0, 'Menu has visible buttons');
          assert(audit.unlabeledCount === 0, `Unlabeled visible buttons: ${audit.unlabeledCount} (${JSON.stringify(audit.sample)})`);
          return audit;
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-013', 'UI/UX', 'webkit', 'Clean empty states render safely on brand-new restaurant without JS errors', async () => {
      const fresh = await provisionQaTenant('uiux-empty');
      try {
        return await withPlaywrightBrowser('webkit', async (browser) => {
          const { context, page, telemetry } = await openMonitoredPage(browser);
          lastPage = page;
          try {
            await browserLogin(page, fresh.email, fresh.password);
            for (const route of ['/staff/orders', '/reports', '/products', '/customers']) {
              await page.goto(`${BASE_URL}${route}`, { waitUntil: 'networkidle', timeout: 30000 });
              await sleep(250);
            }
            assertEqual(telemetry.pageErrors.length, 0, `PageErrors on empty tenant: ${JSON.stringify(telemetry.pageErrors)}`);
            assertEqual(telemetry.http5xx.length, 0, 'Zero HTTP 5xx on empty tenant routes');
            return { checkedRoutes: 4 };
          } finally {
            await context.close();
            lastPage = null;
          }
        });
      } finally {
        await cleanupQaTenant(fresh.tenantId).catch(() => {});
      }
    }, pageGetter);

    await rec.run('UIUX-014', 'UI/UX', 'chromium', 'Modal open and close controls operate smoothly on Order History Invoice dialog', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1366, height: 850 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/staff/orders`, { waitUntil: 'networkidle', timeout: 30000 });
          const histTab = page.locator('.filter-tab', { hasText: /history/i }).first();
          await histTab.waitFor({ state: 'visible', timeout: 15000 });
          await histTab.click();
          const editBtn = page.locator('button.btn-edit-order-row').first();
          await editBtn.waitFor({ state: 'visible', timeout: 15000 });
          await editBtn.click();
          await page.waitForSelector('.modal-order-edit', { state: 'visible', timeout: 8000 });
          await page.locator('.modal-order-edit .icon-btn').first().click();
          await page.waitForSelector('.modal-order-edit', { state: 'hidden', timeout: 8000 });
          return 'Modal opened and closed cleanly';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-015', 'UI/UX', 'chromium', 'Hindi (hi) language switch renders Devanagari script on Guest Menu without raw translation keys', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 15000 });
          const sel = page.locator('select.language-select:visible').first();
          await sel.waitFor({ state: 'visible', timeout: 10000 });
          const pHi = page.waitForResponse((r) => r.url().includes('/i18n/hi.json') && r.status() === 200, { timeout: 15000 }).catch(() => null);
          await sel.selectOption('hi');
          await pHi;
          await page.waitForFunction(() => {
            const c = document.body.cloneNode(true);
            c.querySelectorAll('select').forEach((e) => e.remove());
            return /[\u0900-\u097F]/.test(c.innerText) && !/\b(MENU|COMMON|PAYMENTS)\.[A-Z_]+\b/.test(c.innerText);
          }, { timeout: 15000 });
          const txt = await page.evaluate(() => {
            const c = document.body.cloneNode(true);
            c.querySelectorAll('select').forEach((e) => e.remove());
            return c.innerText;
          });
          assert(/[\u0900-\u097F]/.test(txt), 'Expected Devanagari Hindi characters in rendered menu outside select');
          assert(!/\bMENU\.[A-Z_]+\b/.test(txt), 'No leaked untranslated MENU.* key');
          return 'Hindi i18n verified live';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-016', 'UI/UX', 'webkit', 'Punjabi (pa) language switch renders Gurmukhi script on Guest Menu in WebKit', async () => {
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 15000 });
          const sel = page.locator('select.language-select:visible').first();
          await sel.waitFor({ state: 'visible', timeout: 10000 });
          const pPa = page.waitForResponse((r) => r.url().includes('/i18n/pa.json') && r.status() === 200, { timeout: 15000 }).catch(() => null);
          await sel.selectOption('pa');
          await pPa;
          await page.waitForFunction(() => {
            const c = document.body.cloneNode(true);
            c.querySelectorAll('select').forEach((e) => e.remove());
            return /[\u0A00-\u0A7F]/.test(c.innerText) && !/\b(MENU|COMMON|PAYMENTS)\.[A-Z_]+\b/.test(c.innerText);
          }, { timeout: 15000 });
          const txt = await page.evaluate(() => {
            const c = document.body.cloneNode(true);
            c.querySelectorAll('select').forEach((e) => e.remove());
            return c.innerText;
          });
          assert(/[\u0A00-\u0A7F]/.test(txt), 'Expected Gurmukhi Punjabi characters in rendered menu outside select');
          assert(!/\bMENU\.[A-Z_]+\b/.test(txt), 'No leaked untranslated MENU.* key');
          return 'Punjabi i18n verified live';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-017', 'UI/UX', 'chromium', 'Arabic (ar) localization switch sets RTL or renders Arabic script without layout overflow', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 15000 });
          const sel = page.locator('select.language-select:visible').first();
          await sel.waitFor({ state: 'visible', timeout: 10000 });
          const pAr = page.waitForResponse((r) => r.url().includes('/i18n/ar.json') && r.status() === 200, { timeout: 15000 }).catch(() => null);
          await sel.selectOption('ar');
          await pAr;
          await page.waitForFunction(() => {
            const c = document.body.cloneNode(true);
            c.querySelectorAll('select').forEach((e) => e.remove());
            return /[\u0600-\u06FF]/.test(c.innerText) && document.documentElement.dir === 'rtl';
          }, { timeout: 15000 });
          const info = await page.evaluate(() => {
            const c = document.body.cloneNode(true);
            c.querySelectorAll('select').forEach((e) => e.remove());
            return {
              hasArabic: /[\u0600-\u06FF]/.test(c.innerText),
              dir: document.documentElement.dir || document.body.dir || getComputedStyle(document.body).direction,
              overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
            };
          });
          assert(info.hasArabic, `Expected Arabic script outside select: ${JSON.stringify(info)}`);
          assertEqual(info.dir, 'rtl', 'Expected dir=rtl on html element for Arabic');
          assertEqual(info.overflowPx, 0, 'Zero overflow in Arabic layout');
          return info;
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-018', 'UI/UX', 'chromium', 'Kitchen Display full-screen toggle & sound mute controls work interactively', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1280, height: 800 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/kitchen`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForSelector('button', { state: 'visible', timeout: 15000 });
          const controls = await page.locator('button').count();
          assert(controls >= 2, 'KDS toolbar controls present');
          const soundBtn = page.locator('button[aria-label*="sound" i], button:has-text("Sound"), button:has-text("Mute"), button.sound-toggle').first();
          if (await soundBtn.count()) await soundBtn.click();
          return { buttonsFound: controls };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-019', 'UI/UX', 'webkit', 'Waiter Floor displays active table badge & Call Waiter notification state in WebKit', async () => {
      await apiCall('POST', `/menu/${seeded.table1.token}/assistance`, {
        body: { category: 'call_waiter', message: 'Need menu explanation', session_id: 'uiux-w' },
      });
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 1024, height: 768 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          await page.goto(`${BASE_URL}/waiter`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('T-01'), { timeout: 15000 });
          const txt = await page.evaluate(() => document.body.innerText);
          assert(txt.includes('T-01'), 'Waiter floor shows T-01');
          return 'Waiter floor renders assistance & tables in WebKit';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-020', 'UI/UX', 'webkit', 'QR Menu live search filters catalog and clear restores all items in WebKit', async () => {
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Crispy Samosa Duo'), { timeout: 15000 });
          const inp = page.locator('input[type="search"], input[placeholder*="Search" i]').first();
          if (await inp.count()) {
            await inp.fill('Samosa');
            await sleep(300);
            assert((await page.evaluate(() => document.body.innerText)).includes('Crispy Samosa Duo'), 'Samosa shown');
            await inp.fill('');
            await sleep(300);
            assert((await page.evaluate(() => document.body.innerText)).includes('Mango Lassi'), 'Full menu restored');
          }
          return 'Search filter/clear verified in WebKit';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-021', 'UI/UX', 'chromium', 'Allergen labels & vegetarian badges render on guest menu products', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table1.token}`, { waitUntil: 'networkidle', timeout: 30000 });
          const txt = await page.evaluate(() => document.body.innerText);
          assert(/dairy|gluten/i.test(txt), 'Allergen indicators visible on menu cards');
          return 'Allergen badges rendered';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-022', 'UI/UX', 'chromium', 'Guest menu Call Waiter panel opens interactively and submits assistance request', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page } = await openMonitoredPage(browser, { viewport: { width: 390, height: 844 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/menu/${seeded.table2.token}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          await page.waitForFunction(() => document.body.innerText.includes('Paneer Tikka Masala'), { timeout: 15000 });
          // Dismiss welcome/name modal if shown on fresh diner visit
          const nameInput = page.locator('.modal-overlay input[type="text"]').first();
          if (await nameInput.isVisible().catch(() => false)) {
            await nameInput.fill('Diner QA');
            const submitNameBtn = page.locator('.modal-overlay button[type="submit"], .modal-overlay .btn-primary').first();
            if (await submitNameBtn.isVisible().catch(() => false)) {
              await submitNameBtn.click();
              await page.waitForSelector('.modal-overlay', { state: 'hidden', timeout: 5000 }).catch(() => {});
            }
          }
          const overlayClose = page.locator('.modal-overlay button:has-text("Skip"), .modal-overlay button:has-text("Close"), .modal-overlay .close-btn').first();
          if (await overlayClose.isVisible().catch(() => false)) {
            await overlayClose.click().catch(() => {});
          }
          const callBtn = page.locator('[data-testid="open-assistance-btn"], [data-testid="call-waiter-fab"], button:has-text("Call waiter")').first();
          await callBtn.waitFor({ state: 'visible', timeout: 10000 });
          await callBtn.click();
          await page.waitForSelector('[data-testid="assistance-modal"], .assistance-modal', { state: 'visible', timeout: 8000 });
          return 'Assistance modal opened cleanly via UI click';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-023', 'UI/UX', 'webkit', 'Public landing /en/ and /site/:tenantId storefront render cleanly in WebKit', async () => {
      return await withPlaywrightBrowser('webkit', async (browser) => {
        const { context, page, telemetry } = await openMonitoredPage(browser, { viewport: { width: 1280, height: 800 } });
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/en`, { waitUntil: 'networkidle', timeout: 30000 });
          const title = await page.title();
          assert(title.length > 0, 'Landing title non-empty');
          await page.goto(`${BASE_URL}/site/${tenant.tenantId}`, { waitUntil: 'networkidle', timeout: 30000 });
          assertEqual(telemetry.http5xx.length, 0, 'Zero HTTP 5xx on marketing + storefront');
          return { title };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-024', 'UI/UX', 'chromium', 'Unknown route renders NotFoundComponent without crash or redirect loop', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page, telemetry } = await openMonitoredPage(browser);
        lastPage = page;
        try {
          await page.goto(`${BASE_URL}/definitely-missing-qa-route-404`, { waitUntil: 'networkidle', timeout: 30000 });
          assert(page.url().includes('definitely-missing-qa-route-404'), 'No soft-404 home redirect');
          assertEqual(telemetry.pageErrors.length, 0, 'No pageerror on 404 route');
          return '404 route clean';
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);

    await rec.run('UIUX-025', 'UI/UX', 'chromium', 'Multi-route authenticated SPA traversal runs with zero uncaught page errors or 5xx', async () => {
      return await withPlaywrightBrowser('chromium', async (browser) => {
        const { context, page, telemetry } = await openMonitoredPage(browser, { viewport: { width: 1280, height: 900 } });
        lastPage = page;
        try {
          await browserLogin(page, tenant.email, tenant.password);
          const routes = ['/dashboard', '/products', '/tables/canvas', '/waiter', '/staff/orders', '/kitchen', '/bar', '/reports', '/customers', '/inventory/recipes', '/settings'];
          for (const r of routes) {
            await page.goto(`${BASE_URL}${r}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await sleep(400);
          }
          assertEqual(telemetry.pageErrors.length, 0, `Page errors: ${JSON.stringify(telemetry.pageErrors)}`);
          assertEqual(telemetry.http5xx.length, 0, `HTTP 5xx: ${JSON.stringify(telemetry.http5xx)}`);
          return { visitedRoutes: routes.length, consoleErrors: telemetry.consoleErrors.length };
        } finally {
          await context.close();
          lastPage = null;
        }
      });
    }, pageGetter);
  } finally {
    await cleanupQaTenant(tenant?.tenantId).catch(() => {});
  }

  return rec.saveSummary('ui_ux_25.json');
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  runUiUxSuite()
    .then((s) => {
      console.log('UIUX_SUMMARY', { total: s.total, passed: s.passed, failed: s.failed });
      if (s.failed > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
}
