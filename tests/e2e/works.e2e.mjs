// End-to-end test of the Works module (schedule, daily reports with approval, expenses,
// payment applications) in a real browser with real IndexedDB.
// Run: node tests/e2e/works.e2e.mjs [--shots <dir>]
// The schedule is the same textbook network as tests/unit/controls.test.mjs, so expected
// values are known: A(3)→B(2)→D(4), A→C(5)→D, budgets 3000/1000/5000/8000 (BAC 17000), start 2027-01-01.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const WEB = new URL('../../web/', import.meta.url).pathname;
const shotsIdx = process.argv.indexOf('--shots');
const SHOTS = shotsIdx > 0 ? process.argv[shotsIdx + 1] : null;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = join(WEB, path.endsWith('/') ? path + 'index.html' : path);
    if (!file.startsWith(WEB)) throw new Error('outside');
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

const errors = [];
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 440, height: 956 }, deviceScaleFactor: SHOTS ? 2 : 1, serviceWorkers: 'block', colorScheme: 'dark', acceptDownloads: true });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('dialog', (d) => d.accept());
const shot = async (name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }); };
const step = (name) => console.log(`• ${name}`);
const S = () => page.evaluate(() => { const { S } = window.__rt; return { view: S.view, step: S.step, sel: S.sel, busy: S.busy }; });
const fill = async (pairs) => { for (const [n, v] of pairs) { const el = page.locator(`.modal [name="${n}"]`); if ((await el.evaluate((e) => e.tagName)) === 'SELECT') await el.selectOption(v); else await el.fill(v); } await page.locator('.modal button[type="submit"]').click(); };
const lens = () => page.locator('#lens');
const waitIdle = (k) => page.waitForFunction((key) => !window.__rt.S.busy[key], k, { timeout: 120000 });
const scanOf = (pred) => page.evaluate((p) => window.__rt.S.data.scans.find(new Function('s', `return ${p}`)), pred);


const as = async (name) => {
  await page.click('[data-go="settings"]');
  await page.locator('.list-item', { hasText: name }).locator('[data-switch]').click();
  await page.waitForFunction((n) => window.__rt.S.user.name === n, name);
  await page.click('[data-go="works"]');
};
const kpis = () => page.$$eval('.kpi', (els) => Object.fromEntries(els.map((e) => [e.querySelector('span').textContent, e.querySelector('b').textContent])));

try {
  await page.goto(BASE + 'index.html');
  await page.locator('.modal [name="name"]').fill('Karim Admin');
  await page.locator('.modal button.primary').click();
  await page.waitForSelector('.hero h1');

  step('users: technician, engineer, reviewer');
  await page.click('[data-go="settings"]');
  for (const [n, r] of [['Omar Tech', 'technician'], ['Lina Eng', 'engineer'], ['Sara Rev', 'reviewer']]) {
    await page.click('[data-set="add-user"]');
    await fill([['name', n], ['role', r]]);
    await page.waitForSelector(`.list-item:has-text("${n}")`);
  }

  step('project + works setup');
  await page.click('[data-go="atlas"]');
  await page.click('[data-act="add-project"]');
  await fill([['name', 'Villa 12 — structure'], ['code', 'V12'], ['description', 'Reinforced concrete works']]);
  await page.click('[data-go="works"]');
  await page.waitForSelector('[data-w="setup"]');
  await page.locator('[data-w="setup"]').first().click();
  await fill([['startDate', '2027-01-01'], ['currency', 'usd'], ['tolerance', '5']]);
  await page.waitForSelector('[data-w="add-task"]');

  step('tasks with dependencies and budgets');
  const addTask = async (name, dur, budget, deps = []) => {
    await page.locator('[data-w="add-task"]').first().click();
    await page.locator('.modal [name="name"]').fill(name);
    await page.locator('.modal [name="duration"]').fill(String(dur));
    await page.locator('.modal [name="budget"]').fill(String(budget));
    for (const d of deps) await page.locator('.modal .check', { hasText: d }).locator('input').check();
    await page.locator('.modal button.primary').click();
    await page.waitForFunction((n) => window.__rt.S.data.tasks.some((t) => t.name === n), name);
  };
  await addTask('Excavation', 3, 3000);
  await addTask('Blinding', 2, 1000, ['Excavation']);
  await addTask('Rebar', 5, 5000, ['Excavation']);
  await addTask('Concrete', 4, 8000, ['Blinding', 'Rebar']);

  step('cycle is refused');
  await page.locator('.g-row', { hasText: 'Excavation' }).click();
  await page.locator('.modal .check', { hasText: 'Concrete' }).locator('input').check();
  await page.locator('.modal button.primary').click();
  await page.waitForSelector('#toast.show.error');
  assert.match(await page.textContent('#toast'), /circle|حلقة/);
  await page.locator('.modal [data-close]').first().click();

  step('as-of date → planned progress, critical path, behind');
  await page.fill('#asOf', '2027-01-05');
  await page.dispatchEvent('#asOf', 'change');
  await page.waitForSelector('.g-row.behind');
  let k = await kpis();
  assert.equal(k['Planned'], '35.3%'); // (3000+1000+2000)/17000
  assert.equal(k['Actual (verified)'], '0%');
  assert.equal(k['Planned finish'], '2027-01-12');
  assert.equal(await page.locator('.g-name .crit').count(), 3, 'A, C, D are critical');
  await shot('w1-schedule');

  step('technician: daily report with progress, submit');
  await as('Omar Tech');
  await page.click('[data-wtab="daily"]');
  await page.click('[data-w="new-daily"]');
  const tasks = await page.evaluate(() => Object.fromEntries(window.__rt.S.data.tasks.map((t) => [t.name, t.id])));
  await page.fill('.modal [name="date"]', '2027-01-03');
  await page.selectOption('.modal [name="weather"]', 'hot');
  await page.fill('.modal [name="manpower"]', 'Mason: 4\nHelper - 6');
  await page.fill(`.modal [name="p_${tasks.Excavation}"]`, '100');
  await page.fill(`.modal [name="n_${tasks.Excavation}"]`, 'Excavation to -1.50 complete');
  await page.fill(`.modal [name="p_${tasks.Rebar}"]`, '20');
  await page.fill('.modal [name="issues"]', 'Late rebar delivery');
  await shot('w2-daily-form');
  await page.click('.modal button[value="submit"]');
  await page.waitForSelector('.list-item[data-daily] .pill.warn');
  let dr = await page.evaluate(() => window.__rt.S.data.dailyReports[0]);
  assert.equal(dr.status, 'submitted');
  assert.deepEqual(dr.manpower, [{ trade: 'Mason', count: 4 }, { trade: 'Helper', count: 6 }]);
  await page.click('[data-wtab="schedule"]');
  k = await kpis();
  assert.equal(k['Actual (verified)'], '0%', 'claimed progress is not counted');
  assert.equal(await page.locator('.g-row .ev.suggested').count(), 2);

  step('engineer approves (separation of duties)');
  await as('Lina Eng');
  await page.click('[data-wtab="daily"]');
  await page.click('[data-daily]');
  await page.click('.modal [data-approve]');
  await page.waitForSelector('.list-item[data-daily] .pill.good');
  await page.click('[data-wtab="schedule"]');
  k = await kpis();
  assert.equal(k['Actual (verified)'], '23.5%'); // (3000 + 5000*0.2)/17000
  await shot('w3-schedule-verified');

  step('expenses and earned value');
  await page.click('[data-wtab="costs"]');
  await page.click('[data-w="add-expense"]');
  await fill([['date', '2027-01-02'], ['category', 'labour'], ['amount', '2500.50'], ['description', 'Excavation crew'], ['vendor', 'Local labour']]);
  await page.waitForSelector('.bar-row');
  await page.click('[data-w="add-expense"]');
  await fill([['date', '2027-01-04'], ['category', 'material'], ['amount', '1500'], ['description', 'Rebar 12 mm']]);
  await page.waitForFunction(() => window.__rt.S.data.expenses.length === 2);
  k = await kpis();
  assert.equal(k['Budget (BAC)'], '17,000.00 USD');
  assert.equal(k['Spent (AC)'], '4,000.50 USD');
  assert.equal(k['Earned (EV)'], '4,000.00 USD');
  await shot('w4-costs');

  step('payment application: engineer prepares, cannot certify own; reviewer certifies');
  await page.click('[data-w="new-payment"]');
  await fill([['asOf', '2027-01-05'], ['retention', '10'], ['advance', '0']]);
  await page.waitForSelector('.modal [data-print]');
  assert.equal(await page.locator('.modal [data-certify]').count(), 0);
  const pay = await page.evaluate(() => window.__rt.S.data.payments[0]);
  assert.equal(pay.cumulativeGross, 4000);
  assert.equal(pay.retention, 400);
  assert.equal(pay.netThisPeriod, 3600);
  await page.locator('.modal [data-close]').click();
  await as('Sara Rev');
  await page.click('[data-wtab="costs"]');
  await page.click('[data-payment]');
  await page.click('.modal [data-certify]');
  await page.waitForFunction(() => window.__rt.S.data.payments[0].status === 'certified');

  step('technician cannot see costs');
  await as('Omar Tech');
  await page.click('[data-wtab="costs"]');
  assert.equal(await page.locator('.kpi').count(), 0);

  step('progress report + audit trail');
  await as('Karim Admin');
  await page.click('[data-wtab="schedule"]');
  await page.click('[data-w="progress-report"]');
  await page.waitForFunction(() => !!window.__rt.S.lastWorksReport);
  const rep = await page.evaluate(() => window.__rt.S.lastWorksReport);
  assert.match(rep, /Progress report/);
  assert.match(rep, /class="tag verified"/);
  assert.match(rep, /<svg/);
  const audit = await page.evaluate(async () => (await window.__rt.repo.auditLog()).map((e) => e.action));
  for (const a of ['schedule.setup', 'task.create', 'daily.submit', 'daily.approve', 'expense.create', 'payment.prepare', 'payment.certify', 'works.report']) assert.ok(audit.includes(a), a);
  assert.ok((await page.evaluate(() => window.__rt.repo.verifyAudit())).ok);

  step('Arabic, sand palette');
  await page.click('[data-go="settings"]');
  await page.click('[data-lang="ar"]');
  await page.click('[data-theme="sand"]');
  await page.click('[data-go="works"]');
  await page.waitForSelector('.gantt');
  await shot('w5-schedule-ar');

  assert.deepEqual(errors.filter((e) => !/GPU stall|GL Driver/.test(e)), [], 'no page errors');
  console.log('WORKS E2E PASSED');
} catch (err) {
  console.error('WORKS E2E FAILED:', err.message);
  if (errors.length) console.error('page errors:', errors);
  await page.screenshot({ path: (SHOTS || '/tmp') + '/works-failure.png' }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
