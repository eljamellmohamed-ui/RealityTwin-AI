// 2.0 → 3.0 migration test against the ORIGINAL RealityTwin 2.0 app.
// Both apps are served from one origin (2.0 under /v2/) so 3.0 can read 2.0's IndexedDB.
// 2.0 data is created through 2.0's own code paths (file import + its persist()).
// Run: node tests/e2e/migration.e2e.mjs <path-to-RealityTwin_AI_2.0-folder>
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const V2 = resolve(process.argv[2] || '');
const WEB = new URL('../../web/', import.meta.url).pathname;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.ply': 'application/octet-stream' };
const server = createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let root = WEB;
    if (path.startsWith('/v2/')) { root = V2 + '/'; path = path.slice(3); }
    const file = join(root, path.endsWith('/') ? path + 'index.html' : path);
    if (!file.startsWith(root)) throw new Error('outside');
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 440, height: 956 }, serviceWorkers: 'block' });
await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort()); // offline: 2.0's CDN script fails as it would in the field
const page = await ctx.newPage();
const errors = [];
try {
  // ---- 2.0: create data with its own code ----
  await page.goto(BASE + 'v2/index.html');
  await page.waitForFunction(() => typeof state !== 'undefined' && state.assets?.length === 4);
  await page.setInputFiles('#fileInput', join(V2, 'sample_point_cloud.ply'));
  await page.waitForFunction(() => state.files.length === 1);
  await page.evaluate(async () => {
    state.sessions.push({ id: 'RT-1', name: 'Baseline walk-down', asset: 'P-101', type: 'LiDAR scan', location: 'Pump house', notes: 'North side only', date: '2025-03-01T10:00:00.000Z' });
    state.qa.push({ id: 'QA-1', baseline: 'RT-1', followup: 'RT-1', finding: 'Coupling guard missing', severity: 'Major', date: '2025-03-02T10:00:00.000Z' });
    await persist();
  });
  const v2Before = await page.evaluate(() => JSON.stringify(state));

  // ---- 3.0: onboard, migrate ----
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE + 'index.html');
  await page.locator('.modal [name="name"]').fill('Migration Admin');
  await page.locator('.modal button.primary').click();
  await page.click('.dock [data-go="settings"]');
  await page.waitForSelector('[data-set="migrate"]');
  await page.click('[data-set="migrate"]');
  await page.waitForFunction(() => window.__rt.S.data.projects.some((p) => p.code === 'RT2'));
  const d = await page.evaluate(() => { const { S } = window.__rt; return { assets: S.data.assets.map((a) => [a.tag, a.type, a.container || false]), scans: S.data.scans, logs: S.data.measurements.filter((m) => m.kind === 'field-log'), ins: S.data.inspections }; });
  console.log('migrated assets:', d.assets.map((a) => a[0]).join(', '));
  for (const tag of ['P-101', 'V-201', 'T-301', 'S-401']) assert.ok(d.assets.some((a) => a[0] === tag), tag);
  assert.deepEqual(d.assets.find((a) => a[0] === 'P-101').slice(0, 2), ['P-101', 'pump']);
  assert.ok(d.assets.find((a) => a[0] === 'RT2-UNLINKED')[2], 'unlinked 2.0 files go to a labelled holder');
  assert.equal(d.scans.length, 1);
  assert.equal(d.scans[0].units, 'unknown', '2.0 never recorded units → unknown, not assumed');
  assert.equal(d.logs.length, 1); assert.match(d.logs[0].notes, /Pump house/);
  assert.equal(d.ins.length, 1); assert.equal(d.ins[0].observations[0].severity, 'major');

  // The migrated scan opens in the Stage (blob carried over byte-for-byte).
  await page.evaluate(() => { const { S } = window.__rt; document.querySelector('.dock [data-go="atlas"]').click(); });
  await page.click('.chip[data-asset]:has-text("RT2-UNLINKED")');
  await page.waitForFunction(() => window.__rt.S.cloud?.count === 8, null, { timeout: 30000 });

  // Move it to P-101, as a user would.
  await page.click('[data-step="capture"]').catch(() => {});
  await page.waitForSelector('[data-act="move-scan"]');
  await page.click('[data-act="move-scan"]');
  const p101 = await page.evaluate(() => window.__rt.S.data.assets.find((a) => a.tag === 'P-101').id);
  await page.locator('.modal [name="assetId"]').selectOption(p101);
  await page.locator('.modal button[type="submit"]').click();
  await page.waitForFunction((id) => window.__rt.S.data.scans[0].assetId === id, p101);
  const p101Logs = await page.locator('#lens').innerText();
  assert.match(p101Logs, /Baseline walk-down/, 'field log shown on P-101');

  // 2.0 database untouched.
  await page.goto(BASE + 'v2/index.html');
  await page.waitForFunction(() => typeof state !== 'undefined' && state.files?.length === 1);
  assert.equal(await page.evaluate(() => JSON.stringify(state)), v2Before, '2.0 data unchanged after migration');
  assert.deepEqual(errors, []);
  console.log('MIGRATION E2E PASSED');
} catch (err) {
  console.error('MIGRATION E2E FAILED:', err.message, errors);
  await page.screenshot({ path: '/tmp/migration-failure.png' }).catch(() => {});
  process.exitCode = 1;
} finally { await browser.close(); server.close(); }
