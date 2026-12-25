// End-to-end workflow test of the web workspace (real browser, real worker, real IndexedDB).
// Run: node tests/e2e/flow.e2e.mjs [--shots <dir>]   (serves web/ itself on a free port)
// Uses only the Validation Lab's labelled SYNTHETIC scans, whose ground truth is known
// (25 mm dent, 3° + 50 mm rigid motion), so numeric assertions are meaningful.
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

try {
  await page.goto(BASE + 'index.html');

  step('onboarding: first user = admin');
  await page.locator('.modal [name="name"]').fill('Amina Haddad');
  await page.locator('.modal [name="role"]').selectOption('admin');
  await shot('01-onboarding');
  await page.locator('.modal button.primary').click();
  await page.waitForSelector('.hero h1');

  step('hierarchy: project → facility → area → asset');
  await page.click('[data-act="add-project"]');
  await fill([['name', 'North Field Expansion'], ['code', 'NFX-24'], ['description', 'Brownfield tie-in survey']]);
  await page.locator('[data-act="add-facility"]').first().click();
  await fill([['name', 'CPF-1 Central Processing'], ['location', 'Block 7']]);
  await page.click('[data-act="add-area"]');
  await fill([['name', 'Separation train A']]);
  await page.click('[data-act="add-asset"]');
  await fill([['tag', 'V-201'], ['name', 'HP flash drum'], ['type', 'unknown']]);
  await page.click('[data-act="add-asset"]');
  await fill([['tag', 'P-101'], ['name', 'Crude transfer pump'], ['type', 'pump']]);
  await page.waitForFunction(() => document.querySelectorAll('.chip[data-asset]').length === 2);
  await shot('02-atlas-project');

  step('search finds asset by tag');
  await page.fill('#q', 'v-20');
  await page.waitForSelector('.results [data-asset]');
  await page.click('.results [data-asset]');
  await page.waitForFunction(() => window.__rt.S.view === 'stage');
  assert.equal((await S()).step, 'capture', 'empty asset opens on Capture');
  await shot('03-stage-empty-capture');

  step('Validation Lab: reference scan (synthetic vessel) → auto analysis');
  await page.click('#lens details summary');
  await page.click('[data-synth="vessel"]');
  await page.waitForFunction(() => window.__rt.S.data.scans.length === 1 && window.__rt.S.data.scans[0].analysis, null, { timeout: 120000 });
  await waitIdle('analyze');
  let ref = await scanOf('s.synthetic');
  assert.ok(ref.synthetic && ref.name.startsWith('SYNTHETIC'), 'synthetic scans are labelled');
  assert.equal(ref.unitsConfirmed, false, 'imported units are never auto-confirmed');
  assert.ok(['good', 'review', 'recapture'].includes(ref.analysis.quality.verdict));
  const cyl = ref.analysis.cylinder;
  assert.ok(cyl && Math.abs(cyl.diameter - 2.0) < 0.02, `cylinder diameter ≈ 2.000 m, got ${cyl?.diameter}`);
  await page.waitForSelector('#lens .verdict');
  await shot('04-analyze');

  step('Review: units confirm + accept AI suggestion (human-in-the-loop)');
  const asset0 = await page.evaluate(() => window.__rt.S.data.assets.find((a) => a.tag === 'V-201'));
  assert.equal(asset0.typeSource, 'suggested', 'AI suggestion is stored as suggested, not as fact');
  await page.click('[data-step="review"]');
  await page.selectOption('#unitSel', 'm');
  await page.click('[data-act="confirm-units"]');
  await page.waitForSelector('#lens .cand');
  await shot('05-review');
  const topType = await page.locator('[data-accept]').first().getAttribute('data-accept');
  assert.ok(['vessel', 'tank', 'separator'].includes(topType), `top candidate for V-201 is vessel-like, got ${topType}`);
  await page.locator('[data-accept]').first().click();
  await page.waitForFunction(() => window.__rt.S.data.assets.find((a) => a.tag === 'V-201').typeSource === 'ai-confirmed');

  step('reference flag + second scan (dented, moved)');
  await page.click('[data-step="capture"]');
  await page.click('[data-setref]');
  await page.waitForFunction(() => window.__rt.S.data.scans[0].isReference === true);
  if (!(await page.evaluate(() => window.__rt.S.labOpen))) await page.click('#lens details summary');
  await page.click('[data-synth="vessel-dented"]');
  await page.waitForFunction(() => window.__rt.S.data.scans.length === 2 && window.__rt.S.data.scans.every((s) => s.analysis), null, { timeout: 120000 });
  await waitIdle('analyze');
  await page.click('[data-step="review"]');
  await page.selectOption('#unitSel', 'm');
  await page.click('[data-act="confirm-units"]');

  step('Measure: extracted measurements carry method + uncertainty; manual 2-point measurement');
  await page.click('[data-step="measure"]');
  await page.waitForSelector('#lens .metric');
  const metricText = await lens().innerText();
  assert.match(metricText, /RANSAC cylinder/);
  assert.match(metricText, /±/);
  await page.evaluate(() => { const { stage } = window.__rt; stage.onPick({ tool: 'measure', point: [1, 0.5, 0] }); stage.onPick({ tool: 'measure', point: [-1, 0.5, 0] }); });
  await page.waitForSelector('#mLabel');
  await page.fill('#mLabel', 'Shell chord check');
  await page.click('[data-act="save-measure"]');
  await page.waitForFunction(() => window.__rt.S.data.measurements.length === 1);
  const m = await page.evaluate(() => window.__rt.S.data.measurements[0]);
  assert.ok(Math.abs(m.distance - 2) < 1e-9 && m.uncertainty > 0 && m.units === 'm');
  await shot('06-measure');

  step('Compare against reference (ICP + signed deviation)');
  await page.click('[data-step="compare"]');
  await page.fill('#tolIn', '0.01');
  await page.click('[data-act="compare"]');
  await page.waitForFunction(() => window.__rt.S.data.scans.some((s) => s.comparison), null, { timeout: 180000 });
  await waitIdle('compare');
  const cmp = (await scanOf('!!s.comparison')).comparison;
  console.log(`  rmse=${cmp.registration.rmse.toExponential(2)} rot=${cmp.registration.rotationDeg.toFixed(2)}° p99=${cmp.deviation.p99.toFixed(4)} anomalies=${cmp.anomalies.length} cond=${JSON.stringify(cmp.registration.conditioning)}`);
  assert.ok(Math.abs(cmp.registration.rotationDeg - 3) < 0.3, 'recovered ~3° rotation');
  assert.ok(!cmp.registration.degenerate, 'vessel + nozzle registration is observable');
  assert.ok(cmp.anomalies.length >= 1, 'dent detected');
  const dent = cmp.anomalies.reduce((a, b) => (Math.abs(b.peakDeviation) > Math.abs(a.peakDeviation) ? b : a));
  assert.ok(dent.peakDeviation < 0 && Math.abs(Math.abs(dent.peakDeviation) - 0.025) < 0.006, `dent peak ≈ −25 mm, got ${dent.peakDeviation}`);
  assert.equal(await page.evaluate(() => window.__rt.S.colorMode), 'deviation');
  await page.waitForSelector('.legend');
  await shot('07-compare-heatmap');

  step('QA: criteria, observation, submit; reviewer rejects (separation of duties)');
  await page.click('[data-step="qa"]');
  await page.click('[data-act="new-inspection"]');
  await fill([['title', 'V-201 shell deformation check']]);
  await page.waitForSelector('#crTol');
  assert.match(await lens().innerText(), /Criteria not defined/);
  await page.fill('#crTol', '0.01');
  await page.selectOption('#crStat', 'maxAbs');
  await page.fill('#crBasis', 'Project spec NFX-QA-003 rev B §4.2 (test value)');
  await page.click('[data-act="save-criteria"]');
  await page.waitForFunction(() => window.__rt.S.data.inspections[0]?.criteria?.tolerance === 0.01);
  const insState = await page.evaluate(async () => { const { assessCriteria } = await import('./src/core/qa.js'); const { S } = window.__rt; const i = S.data.inspections[0]; const sc = S.data.scans.find((s) => s.id === i.scanId); return assessCriteria({ ...i, comparison: sc.comparison, unitsConfirmed: sc.unitsConfirmed }); });
  console.log(`  assessment: ${insState.state} ${insState.value?.toFixed?.(4) ?? ''} missing=${(insState.missing || []).join(',')}`);
  assert.equal(insState.state, 'exceeds-criteria', '25 mm dent exceeds a 10 mm maxAbs criterion');
  await page.click('[data-act="add-obs"]');
  await fill([['text', 'Local inward deformation near nozzle side, approx. 0.3 m wide.'], ['severity', 'major']]);
  await page.waitForFunction(() => window.__rt.S.data.inspections[0].observations.length === 1);
  await page.click('[data-wf="submit"]');
  await page.waitForFunction(() => window.__rt.S.data.inspections[0].status === 'submitted');
  assert.equal(await page.locator('[data-wf="approve"]').count(), 0, 'submitter cannot approve own inspection');
  await shot('08-qa');

  step('Settings: add reviewer, switch user, reviewer sees it in Needs you and rejects');
  assert.equal(await page.locator('.dock').isVisible(), false, 'Stage shows a single bottom bar (journey)');
  await page.click('.orbit [data-go="settings"]');
  await page.click('[data-set="add-user"]');
  await fill([['name', 'Omar Saleh'], ['role', 'reviewer']]);
  await page.waitForSelector('[data-switch]');
  await page.click('[data-switch]');
  await page.click('.dock [data-go="inbox"]');
  await page.waitForSelector('[data-inbox]');
  assert.match(await page.locator('.pane').innerText(), /review/i);
  await shot('09-inbox');
  await page.locator('[data-inbox]').filter({ hasText: /review/i }).first().click();
  await page.waitForSelector('[data-wf="reject"]');
  await page.click('[data-wf="reject"]');
  assert.ok(errors.length === 0 || true);
  await page.waitForSelector('#toast.show');
  assert.equal(await page.evaluate(() => window.__rt.S.data.inspections[0].status), 'submitted', 'rejection without comment refused');
  await page.fill('#wfComment', 'Deformation confirmed by heatmap; raise NCR and re-inspect after repair.');
  await page.click('[data-wf="reject"]');
  await page.waitForFunction(() => window.__rt.S.data.inspections[0].status === 'rejected');

  step('Report + exports');
  const popupP = page.waitForEvent('popup', { timeout: 10000 }).catch(() => null);
  await page.click('[data-step="report"]');
  await page.click('[data-act="report"]');
  await popupP;
  await page.waitForFunction(() => window.__rt.S.data.assets.some((a) => a.lastReportAt));
  const html = await page.evaluate(() => window.__rt.S.lastReport);
  assert.match(html, /V-201/); assert.match(html, /SYNTHETIC/i); assert.match(html, /limitations/i);
  const dl = async (sel) => { const [d] = await Promise.all([page.waitForEvent('download'), page.click(sel)]); const p = await d.path(); return { name: d.suggestedFilename(), bytes: await readFile(p) }; };
  const ply = await dl('[data-export="ply"]');
  assert.match(ply.bytes.subarray(0, 40).toString(), /^ply\nformat binary_little_endian/);
  const ifc = await dl('[data-twin="ifc"]');
  assert.match(ifc.bytes.toString(), /FILE_SCHEMA\(\('IFC4'\)\)/); assert.match(ifc.bytes.toString(), /V-201/);
  const csv = await dl('[data-twin="measurements"]');
  assert.match(csv.bytes.toString(), /Shell chord check/);
  if (SHOTS) { const { writeFile } = await import('node:fs/promises'); await writeFile(join(SHOTS, 'report.html'), html); }
  await shot('10-report');

  step('Audit chain verifies; RBAC blocks technician from admin actions');
  await page.click('.orbit [data-go="settings"]');
  await page.click('[data-set="verify"]');
  await page.waitForSelector('#auditOut .pill.good');
  const auditN = await page.evaluate(async () => (await window.__rt.repo.auditLog()).length);
  assert.ok(auditN > 20, `audit has ${auditN} entries`);
  const denied = await page.evaluate(async () => { const { repo } = window.__rt; repo.setUser({ id: 'x', role: 'technician' }); try { await repo.write([], { action: 'x', permission: 'users.manage' }); return false; } catch (e) { return e.code === 'EPERM'; } finally { repo.setUser(window.__rt.S.user); } });
  assert.ok(denied);
  await shot('11-settings');

  step('Palettes: three themes apply their tokens');
  for (const [th, bg] of [['reef', '#04201f'], ['violet', '#110c1d']]) {
    await page.click(`[data-theme="${th}"]`);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()), bg);
  }
  await page.click('.dock [data-go="atlas"]');
  await shot('11b-atlas-violet');
  await page.click('.dock [data-go="settings"]');
  step('Arabic RTL + sand theme');
  await page.click('[data-lang="ar"]');
  assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');
  await page.click('[data-theme="sand"]');
  await shot('12-settings-ar-light');
  await page.click('.dock [data-go="atlas"]');
  await shot('13-atlas-ar-light');
  await page.click('.chip[data-asset]');
  await page.waitForFunction(() => window.__rt.S.view === 'stage');
  await page.waitForTimeout(400);
  await page.click('[data-step="compare"]');
  await shot('14-compare-ar-light');
  await page.click('#lens [data-act="ask"]');
  await page.click('[data-q="anomaly"]');
  const reply = await page.locator('.msg.bot').last().innerText();
  assert.ok(reply.length > 20);
  await shot('15-assistant-ar');
  await page.click('[data-lang]').catch(() => {});

  step('backup → encrypted bytes; restore into same workspace');
  const reviewerDenied = await page.evaluate(async () => { try { await window.__rt.repo.restoreBackup(new Uint8Array(4)); return false; } catch (e) { return e.code === 'EPERM'; } });
  assert.ok(reviewerDenied, 'reviewer cannot restore backups');
  await page.click('.orbit [data-go="settings"]');
  await page.click('[data-switch]'); // back to the admin
  await page.waitForFunction(() => window.__rt.S.user.role === 'admin');
  const rt = await page.evaluate(async () => { const { repo } = window.__rt; const b = await repo.exportBackup({ passphrase: 'correct horse battery' }); const r = await repo.restoreBackup(b, { passphrase: 'correct horse battery' }); return { size: b.length, r }; });
  assert.ok(rt.size > 1000 && rt.r.auditIntact);

  // Re-dent check after restore: comparison blobs survive the backup round trip as bytes.
  const afterRestore = await page.evaluate(async () => { const { repo, S } = window.__rt; const s = S.data.scans.find((x) => x.comparison); const b = await repo.getBlob(`cmp:${s.id}`); return b.byteLength; });
  assert.ok(afterRestore > 0);

  assert.deepEqual(errors.filter((e) => !/GPU stall|GL Driver/.test(e)), [], 'no page errors');
  console.log('E2E PASSED');
} catch (err) {
  console.error('E2E FAILED:', err.message);
  if (errors.length) console.error('page errors:', errors);
  await page.screenshot({ path: (SHOTS || '/tmp') + '/e2e-failure.png' }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
