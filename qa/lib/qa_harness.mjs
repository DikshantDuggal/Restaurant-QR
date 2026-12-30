import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { chromium, webkit } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const QA_ROOT = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(QA_ROOT, '..');
export const ART_DIR = path.join(QA_ROOT, 'artifacts');
export const RES_DIR = path.join(QA_ROOT, 'results');

fs.mkdirSync(ART_DIR, { recursive: true });
fs.mkdirSync(RES_DIR, { recursive: true });

export const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4202';
export const API_URL = process.env.QA_API_URL || `${BASE_URL}/api`;
export const ENGINES = { chromium, webkit };
export const TABLE_PIN_MAP = new Map();

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function redactSecrets(input) {
  let txt = String(input ?? '');
  txt = txt.replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/g, '[REDACTED_JWT]');
  txt = txt.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
  txt = txt.replace(/([?&]token=)[^&\s"']+/gi, '$1[REDACTED]');
  txt = txt.replace(/(password["':=\s]+)[^\s,"'}]+/gi, '$1[REDACTED]');
  txt = txt.replace(/(secret["':=\s]+)[^\s,"'}]+/gi, '$1[REDACTED]');
  return txt;
}

export function assert(cond, msg) {
  if (!cond) {
    throw new Error(msg || 'Assertion failed');
  }
}

export function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg || 'Value mismatch'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function dockerPy(code) {
  return execFileSync('docker', ['exec', '-i', 'pos-back', 'python3', '-'], {
    input: code,
    encoding: 'utf-8',
    timeout: 60000,
  }).trim();
}

export async function apiCall(method, routePath, opts = {}) {
  const url = routePath.startsWith('http') ? routePath : `${API_URL}${routePath}`;
  const headers = { ...(opts.headers || {}) };
  if (opts.token) {
    headers.Authorization = `Bearer ${opts.token}`;
  }
  let body = opts.rawBody;
  if (opts.form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(opts.form).toString();
  } else if (opts.body !== undefined && body === undefined) {
    headers['Content-Type'] = 'application/json';
    let payload = opts.body;
    const ordMatch = method === 'POST' ? routePath.match(/^\/menu\/([^/?]+)\/order(?:\?.*)?$/) : null;
    if (ordMatch && payload && typeof payload === 'object' && !opts.skipPin && !('pin' in payload) && !('staff_access' in payload)) {
      const knownPin = TABLE_PIN_MAP.get(decodeURIComponent(ordMatch[1]));
      if (knownPin) payload = { ...payload, pin: knownPin };
    }
    body = JSON.stringify(payload);
  }
  const t0 = performance.now();
  const res = await fetch(url, {
    method,
    headers,
    body,
    redirect: opts.redirect || 'manual',
  });
  const latencyMs = Number((performance.now() - t0).toFixed(2));
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return {
    status: res.status,
    ok: res.ok,
    headers: res.headers,
    text,
    json,
    latencyMs,
  };
}

export function extractCookies(headers) {
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  const jar = {};
  for (const raw of list) {
    const first = String(raw).split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) {
      jar[first.slice(0, eq).trim()] = first.slice(eq + 1).trim();
    }
  }
  return jar;
}

export async function loginStaff(email, password) {
  const res = await apiCall('POST', '/token', {
    form: { username: email, password },
  });
  const cookies = extractCookies(res.headers);
  const accessToken = res.json?.access_token || cookies.access_token;
  const refreshToken = res.json?.refresh_token || cookies.refresh_token || null;
  assert(res.status === 200 && accessToken, `Login failed (${res.status}): ${redactSecrets(res.text)}`);
  return {
    ...(res.json || {}),
    access_token: accessToken,
    refresh_token: refreshToken,
    cookies,
  };
}

export async function provisionQaTenant(label = 'qa', opts = {}) {
  const sfx = `${label}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const email = `qa-${sfx}@amvara.de`;
  const password = opts.password || 'QaPassw0rd!2026';
  const tenantName = opts.tenantName || `QA Diner ${sfx}`;
  const qs = new URLSearchParams({
    tenant_name: tenantName,
    email,
    password,
    full_name: opts.fullName || `QA Owner ${sfx}`,
    address: opts.address || '42 QA Street, Bengaluru',
    phone: opts.phone || '+919876540123',
  });
  const reg = await apiCall('POST', `/register?${qs.toString()}`);
  assert(reg.status === 200 || reg.status === 201, `Register failed (${reg.status}): ${reg.text}`);

  const info = JSON.parse(
    dockerPy(`
import json
from sqlmodel import Session, select
from app import models, owner_signup as osv
from app.db import engine

with Session(engine) as s:
    u = s.exec(select(models.User).where(models.User.email == ${JSON.stringify(email)})).first()
    assert u is not None, "Registered user missing"
    u.email_verification_code_hash = osv.hash_code("654321")
    s.add(u)
    s.commit()
    print(json.dumps({"tenant_id": u.tenant_id, "user_id": u.id}))
`)
  );

  try {
    const ver = await apiCall('POST', '/register/verify-email', {
      body: { email, code: '654321' },
    });
    assert(ver.status === 200, `Verify failed (${ver.status}): ${ver.text}`);
    const verCookies = extractCookies(ver.headers);
    let token = ver.json?.access_token || verCookies.access_token || null;
    let refreshToken = ver.json?.refresh_token || verCookies.refresh_token || null;
    if (!token || !refreshToken) {
      const login = await loginStaff(email, password);
      token = token || login.access_token;
      refreshToken = refreshToken || login.refresh_token;
    }

    return {
      tenantId: info.tenant_id,
      userId: info.user_id,
      email,
      password,
      tenantName,
      token,
      refreshToken,
    };
  } catch (err) {
    await cleanupQaTenant(info.tenant_id).catch(() => {});
    throw err;
  }
}

export async function cleanupQaTenant(tenantId) {
  if (!tenantId) return;
  const out = dockerPy(`
from sqlmodel import Session, delete, select
from app import models
from app.db import engine
from app.inventory_models import (
    InventoryBatch,
    InventoryItem,
    InventoryOrderLedger,
    InventoryTransaction,
    ProductRecipe,
    PurchaseOrderItem,
    PurchaseOrder,
    Supplier,
    Warehouse,
    WarehouseStock,
    WarehouseTransfer,
    WarehouseTransferItem,
)
from app.tenant_lifecycle import delete_tenant_cascade

tid = int(${Number(tenantId)})
with Session(engine) as cs:
    uids = list(cs.exec(select(models.User.id).where(models.User.tenant_id == tid)).all())
    tr_ids = list(cs.exec(select(WarehouseTransfer.id).where(WarehouseTransfer.tenant_id == tid)).all())
    po_ids = list(cs.exec(select(PurchaseOrder.id).where(PurchaseOrder.tenant_id == tid)).all())
    cs.exec(delete(InventoryOrderLedger).where(InventoryOrderLedger.tenant_id == tid))
    cs.exec(delete(InventoryTransaction).where(InventoryTransaction.tenant_id == tid))
    if tr_ids:
        cs.exec(delete(WarehouseTransferItem).where(WarehouseTransferItem.transfer_id.in_(tr_ids)))
    cs.exec(delete(WarehouseTransfer).where(WarehouseTransfer.tenant_id == tid))
    cs.exec(delete(InventoryBatch).where(InventoryBatch.tenant_id == tid))
    if po_ids:
        cs.exec(delete(PurchaseOrderItem).where(PurchaseOrderItem.purchase_order_id.in_(po_ids)))
    cs.exec(delete(PurchaseOrder).where(PurchaseOrder.tenant_id == tid))
    cs.exec(delete(WarehouseStock).where(WarehouseStock.tenant_id == tid))
    cs.exec(delete(Warehouse).where(Warehouse.tenant_id == tid))
    cs.exec(delete(ProductRecipe).where(ProductRecipe.tenant_id == tid))
    cs.exec(delete(InventoryItem).where(InventoryItem.tenant_id == tid))
    cs.exec(delete(Supplier).where(Supplier.tenant_id == tid))
    cs.exec(delete(models.GuestAssistanceRequest).where(models.GuestAssistanceRequest.tenant_id == tid))
    cs.exec(delete(models.OrderChangeEvent).where(models.OrderChangeEvent.tenant_id == tid))
    cs.exec(delete(models.OrderPaymentItem).where(models.OrderPaymentItem.tenant_id == tid))
    cs.exec(delete(models.OrderPayment).where(models.OrderPayment.tenant_id == tid))
    for idemp_name in ("ReservationCreateIdempotency", "OfflineOrderIdempotency"):
        icls = getattr(models, idemp_name, None)
        if icls is not None and hasattr(icls, "tenant_id"):
            cs.exec(delete(icls).where(icls.tenant_id == tid))
    if hasattr(models, "ReservationCreateIdempotency") and hasattr(models, "Reservation"):
        rids = list(cs.exec(select(models.Reservation.id).where(models.Reservation.tenant_id == tid)).all())
        if rids:
            cs.exec(
                delete(models.ReservationCreateIdempotency).where(
                    models.ReservationCreateIdempotency.reservation_id.in_(rids)
                )
            )
    for cls_name in (
        "PaymentWebhookEvent",
        "FiscalInvoice",
        "WaitingListEntry",
        "GuestFeedback",
        "PricePromotion",
        "LoyaltyMembership",
        "LoyaltyProgram",
        "Reservation",
        "TableServiceStepEvent",
    ):
        cls = getattr(models, cls_name, None)
        if cls is not None and hasattr(cls, "tenant_id"):
            cs.exec(delete(cls).where(cls.tenant_id == tid))
    t_row = cs.get(models.Tenant, tid)
    if t_row is not None and hasattr(t_row, "service_run_default_flow_id"):
        t_row.service_run_default_flow_id = None
        cs.add(t_row)
    for fl in cs.exec(select(models.Floor).where(models.Floor.tenant_id == tid)).all():
        if hasattr(fl, "service_run_flow_id"):
            fl.service_run_flow_id = None
            cs.add(fl)
    for tbl in cs.exec(select(models.Table).where(models.Table.tenant_id == tid)).all():
        if hasattr(tbl, "table_group_id"):
            tbl.table_group_id = None
        if hasattr(tbl, "service_run_flow_id"):
            tbl.service_run_flow_id = None
        cs.add(tbl)
    cs.flush()
    if hasattr(models, "ServiceRunFlow"):
        flow_ids = list(
            cs.exec(
                select(models.ServiceRunFlow.id).where(models.ServiceRunFlow.tenant_id == tid)
            ).all()
        )
        if flow_ids and hasattr(models, "ServiceRunStep"):
            cs.exec(delete(models.ServiceRunStep).where(models.ServiceRunStep.flow_id.in_(flow_ids)))
        cs.exec(delete(models.ServiceRunFlow).where(models.ServiceRunFlow.tenant_id == tid))
    if hasattr(models, "TableGroup"):
        cs.exec(delete(models.TableGroup).where(models.TableGroup.tenant_id == tid))
    if hasattr(models, "RestaurantGroupMember") and hasattr(models, "RestaurantGroup"):
        gids = list(
            cs.exec(
                select(models.RestaurantGroupMember.group_id).where(
                    models.RestaurantGroupMember.tenant_id == tid
                )
            ).all()
        )
        cs.exec(
            delete(models.RestaurantGroupMember).where(
                models.RestaurantGroupMember.tenant_id == tid
            )
        )
        for gid in set(gids):
            rem = cs.exec(
                select(models.RestaurantGroupMember).where(
                    models.RestaurantGroupMember.group_id == gid
                )
            ).first()
            if rem is None:
                cs.exec(delete(models.RestaurantGroup).where(models.RestaurantGroup.id == gid))
    if uids and hasattr(models, "RefreshTokenFamily"):
        cs.exec(delete(models.RefreshTokenFamily).where(models.RefreshTokenFamily.user_id.in_(uids)))
    delete_tenant_cascade(cs, tid)
    cs.commit()
print("CLEANUP_OK")
`);
  assert(out.includes('CLEANUP_OK'), `Unexpected cleanup output: ${out}`);
}

export function countRemainingQaTenants() {
  return Number(
    dockerPy(`
from sqlmodel import Session, select
from app import models
from app.db import engine
with Session(engine) as s:
    n = len(list(s.exec(select(models.Tenant).where(models.Tenant.name.like("QA Diner %"))).all()))
    print(n)
`)
  );
}

export async function createStaffUser(token, role, label) {
  const email = `qa-${role}-${label}-${crypto.randomBytes(2).toString('hex')}@amvara.de`;
  const password = `StaffPass!${role}1`;
  const res = await apiCall('POST', '/users', {
    token,
    body: {
      email,
      password,
      full_name: `QA ${role.toUpperCase()} ${label}`,
      role,
    },
  });
  assert(res.status === 200 || res.status === 201, `Create ${role} failed (${res.status}): ${res.text}`);
  const login = await loginStaff(email, password);
  return {
    id: res.json?.id,
    email,
    password,
    role,
    token: login.access_token,
  };
}

export async function createFreshTable(token, floorId, name, seatCount = 4) {
  const tRes = await apiCall('POST', '/tables', { token, body: { name, floor_id: floorId } });
  assert([200, 201].includes(tRes.status), `Create table ${name} failed: ${tRes.text}`);
  const act = await apiCall('POST', `/tables/${tRes.json.id}/activate`, { token });
  assertEqual(act.status, 200, `Activate ${name} failed: ${act.text}`);
  await apiCall('PUT', `/tables/${tRes.json.id}`, { token, body: { seat_count: seatCount } });
  const tok = await apiCall('GET', `/tables/${tRes.json.id}/staff-menu-token`, { token });
  assertEqual(tok.status, 200, `Token ${name} failed: ${tok.text}`);
  const qr = tok.json.table_token || tRes.json.token;
  const pin = act.json?.pin ? String(act.json.pin) : null;
  if (pin) TABLE_PIN_MAP.set(qr, pin);
  return { id: tRes.json.id, name, token: qr, staffAccess: tok.json.token, pin };
}

export async function seedMenuAndTables(token, tenantId) {
  const taxRes = await apiCall('POST', '/taxes', {
    token,
    body: { name: 'GST 5%', rate_percent: 5, valid_from: '2025-01-01' },
  });
  assert(taxRes.status === 200 || taxRes.status === 201, `Tax create failed: ${taxRes.text}`);
  const taxId = taxRes.json.id;

  const floorRes = await apiCall('POST', '/floors', {
    token,
    body: { name: 'Main Dining', sort_order: 1, is_active: true },
  });
  assert(floorRes.status === 200 || floorRes.status === 201, `Floor create failed: ${floorRes.text}`);
  const floorId = floorRes.json.id;

  const t1Res = await apiCall('POST', '/tables', { token, body: { name: 'T-01', floor_id: floorId } });
  const t2Res = await apiCall('POST', '/tables', { token, body: { name: 'T-02', floor_id: floorId } });
  assert(t1Res.status === 200 || t1Res.status === 201, `Table 1 failed: ${t1Res.text}`);
  assert(t2Res.status === 200 || t2Res.status === 201, `Table 2 failed: ${t2Res.text}`);

  const act1 = await apiCall('POST', `/tables/${t1Res.json.id}/activate`, { token });
  const act2 = await apiCall('POST', `/tables/${t2Res.json.id}/activate`, { token });
  assertEqual(act1.status, 200, `Activate T-01 failed: ${act1.text}`);
  assertEqual(act2.status, 200, `Activate T-02 failed: ${act2.text}`);
  await apiCall('PUT', `/tables/${t1Res.json.id}`, { token, body: { seat_count: 4 } });
  await apiCall('PUT', `/tables/${t2Res.json.id}`, { token, body: { seat_count: 6 } });

  const tok1 = await apiCall('GET', `/tables/${t1Res.json.id}/staff-menu-token`, { token });
  const tok2 = await apiCall('GET', `/tables/${t2Res.json.id}/staff-menu-token`, { token });
  assert(tok1.status === 200 && tok1.json?.token, `Staff token 1 failed: ${tok1.text}`);
  assert(tok2.status === 200 && tok2.json?.token, `Staff token 2 failed: ${tok2.text}`);

  const qr1 = tok1.json.table_token || t1Res.json.token;
  const qr2 = tok2.json.table_token || t2Res.json.token;
  if (act1.json?.pin) TABLE_PIN_MAP.set(qr1, String(act1.json.pin));
  if (act2.json?.pin) TABLE_PIN_MAP.set(qr2, String(act2.json.pin));

  const foodRes = await apiCall('POST', '/products', {
    token,
    body: {
      tenant_id: tenantId,
      name: 'Paneer Tikka Masala',
      price_cents: 1200,
      cost_cents: 400,
      description: 'Charcoal grilled cottage cheese in spiced tomato gravy',
      allergens: 'dairy',
      category: 'Main Course',
      tax_id: taxId,
      expected_prep_minutes: 12,
    },
  });
  const starterRes = await apiCall('POST', '/products', {
    token,
    body: {
      tenant_id: tenantId,
      name: 'Crispy Samosa Duo',
      price_cents: 600,
      cost_cents: 150,
      description: 'Flaky pastry with mint chutney',
      allergens: 'gluten',
      category: 'Starters',
      tax_id: taxId,
    },
  });
  const drinkRes = await apiCall('POST', '/products', {
    token,
    body: {
      tenant_id: tenantId,
      name: 'Mango Lassi',
      price_cents: 450,
      cost_cents: 100,
      description: 'Chilled Alphonso mango yogurt drink',
      allergens: 'dairy',
      category: 'Beverages',
      tax_id: taxId,
    },
  });
  assert(foodRes.status === 200 || foodRes.status === 201, `Food create failed: ${foodRes.text}`);
  assert(starterRes.status === 200 || starterRes.status === 201, `Starter create failed: ${starterRes.text}`);
  assert(drinkRes.status === 200 || drinkRes.status === 201, `Drink create failed: ${drinkRes.text}`);

  return {
    taxId,
    floorId,
    table1: { id: t1Res.json.id, name: 'T-01', token: qr1, staffAccess: tok1.json.token, pin: act1.json?.pin || null },
    table2: { id: t2Res.json.id, name: 'T-02', token: qr2, staffAccess: tok2.json.token, pin: act2.json?.pin || null },
    food: foodRes.json,
    starter: starterRes.json,
    drink: drinkRes.json,
  };
}

export async function withPlaywrightBrowser(engineName, fn) {
  const launcher = ENGINES[engineName];
  if (!launcher) throw new Error(`Unsupported engine: ${engineName}`);
  const browser = await launcher.launch({ headless: true });
  browser._qaLastPage = null;
  try {
    return await fn(browser);
  } catch (err) {
    try {
      const p = browser._qaLastPage;
      if (p && !p.isClosed() && !err.evidencePath) {
        const shotName = `fail_${Date.now()}_${engineName}.png`;
        const shotPath = path.join(ART_DIR, shotName);
        await p.screenshot({ path: shotPath, fullPage: true });
        err.evidencePath = path.relative(REPO_ROOT, shotPath).replace(/\\/g, '/');
      }
    } catch {
      // ignore screenshot error
    }
    throw err;
  } finally {
    await browser.close();
  }
}

export async function openMonitoredPage(browser, opts = {}) {
  const context = await browser.newContext({
    viewport: opts.viewport || { width: 1280, height: 900 },
    locale: opts.locale || 'en-US',
    ignoreHTTPSErrors: true,
  });
  const page = await context.newPage();
  browser._qaLastPage = page;
  const telemetry = {
    consoleErrors: [],
    consoleWarnings: [],
    consoleAll: [],
    pageErrors: [],
    http5xx: [],
    wsConsoleUrls: [],
  };
  page.on('console', (msg) => {
    const raw = msg.text();
    const txt = redactSecrets(raw);
    telemetry.consoleAll.push({ type: msg.type(), text: txt });
    if (msg.type() === 'error') telemetry.consoleErrors.push(txt);
    if (msg.type() === 'warning') telemetry.consoleWarnings.push(txt);
    if (/wss?:\/\//i.test(raw)) telemetry.wsConsoleUrls.push(raw);
  });
  page.on('pageerror', (err) => telemetry.pageErrors.push(redactSecrets(err?.message || String(err))));
  page.on('response', (res) => {
    if (res.status() >= 500) {
      telemetry.http5xx.push({ status: res.status(), url: redactSecrets(res.url()) });
    }
  });
  if (opts.staffAuth) {
    await page.addInitScript(({ token, refreshToken, email, role, tenantId, userId }) => {
      localStorage.setItem('pos_token', token);
      if (refreshToken) localStorage.setItem('pos_refresh_token', refreshToken);
      const userObj = { id: userId, email, role, tenant_id: tenantId, full_name: 'QA User' };
      localStorage.setItem('pos_user', JSON.stringify(userObj));
    }, opts.staffAuth);
  }
  return { context, page, telemetry };
}

export async function playwrightCookieLogin(context, email, password) {
  const res = await context.request.post(`${API_URL}/token`, {
    form: { username: email, password },
  });
  assert(res.status() === 200, `Playwright cookie login failed (${res.status()})`);
  return await res.json();
}

export async function browserLogin(page, email, password) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('input[type="email"], input[name="email"], #email', { visible: true, timeout: 15000 });
  const emailInput = page.locator('input[type="email"], input[name="email"], #email').first();
  const passInput = page.locator('input[type="password"], input[name="password"], #password').first();
  await emailInput.fill(email);
  await passInput.fill(password);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/token') && r.request().method() === 'POST', { timeout: 20000 }),
    page.locator('button[type="submit"]').first().click(),
  ]);
  await page.waitForFunction(() => !location.pathname.endsWith('/login'), { timeout: 15000 });
  await sleep(300);
}

export class SuiteRecorder {
  constructor(suiteName) {
    this.suiteName = suiteName;
    this.cases = [];
    this.t0 = Date.now();
  }

  async run(id, category, engine, title, fn, getPageForEvidence = null) {
    const started = performance.now();
    try {
      const detail = await fn();
      const durationMs = Number((performance.now() - started).toFixed(1));
      this.cases.push({
        id,
        category,
        suite: this.suiteName,
        engine,
        title,
        status: 'PASSED',
        durationMs,
        detail: redactSecrets(typeof detail === 'string' ? detail : JSON.stringify(detail ?? 'ok')),
        evidence: null,
      });
      console.log(`  [PASS] ${id} (${engine}) ${title} [${durationMs}ms]`);
    } catch (err) {
      const durationMs = Number((performance.now() - started).toFixed(1));
      const status = err?.qaStatus || 'FAILED';
      let evidence = err?.evidencePath || null;
      if (!evidence && getPageForEvidence) {
        try {
          const page = getPageForEvidence();
          if (page && !page.isClosed()) {
            const shotPath = path.join(ART_DIR, `fail_${id.replace(/[^A-Za-z0-9_-]/g, '_')}.png`);
            await page.screenshot({ path: shotPath, fullPage: true });
            evidence = path.relative(REPO_ROOT, shotPath).replace(/\\/g, '/');
          }
        } catch {
          // ignore screenshot capture failure
        }
      }
      this.cases.push({
        id,
        category,
        suite: this.suiteName,
        engine,
        title,
        status,
        durationMs,
        detail: redactSecrets(err?.message || String(err)),
        evidence,
      });
      console.log(`  [${status}] ${id} (${engine}) ${title} -> ${redactSecrets(err?.message || String(err))}`);
    }
  }

  saveSummary(filename) {
    const summary = {
      suite: this.suiteName,
      total: this.cases.length,
      passed: this.cases.filter((c) => c.status === 'PASSED').length,
      failed: this.cases.filter((c) => c.status === 'FAILED').length,
      skipped: this.cases.filter((c) => c.status === 'SKIPPED').length,
      blocked: this.cases.filter((c) => c.status === 'BLOCKED').length,
      elapsedMs: Date.now() - this.t0,
      cases: this.cases,
    };
    const outPath = path.join(RES_DIR, filename || `${this.suiteName}.json`);
    fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
    return summary;
  }
}

export function getContainerLogs(name, tailLines = 200) {
  const res = spawnSync('docker', ['logs', '--tail', String(tailLines), name], { encoding: 'utf-8' });
  return `${res.stdout || ''}\n${res.stderr || ''}`;
}
