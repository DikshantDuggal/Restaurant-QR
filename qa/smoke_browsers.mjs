import { chromium, webkit } from 'playwright';

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4202';

async function checkEngine(name, launcher) {
  const start = Date.now();
  const browser = await launcher.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const res = await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(500);
    const title = await page.title();
    return {
      engine: name,
      version: browser.version(),
      status: res?.status() ?? null,
      title,
      elapsedMs: Date.now() - start,
      ok: Boolean(res && res.status() < 400),
    };
  } finally {
    await browser.close();
  }
}

const results = [];
for (const [name, launcher] of [['chromium', chromium], ['webkit', webkit]]) {
  try {
    results.push(await checkEngine(name, launcher));
  } catch (err) {
    results.push({ engine: name, ok: false, error: err?.message || String(err) });
  }
}
console.log(JSON.stringify(results, null, 2));
if (results.some((r) => !r.ok)) process.exitCode = 1;
