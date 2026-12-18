import test from 'node:test';
import assert from 'node:assert/strict';
import { answer, detectIntent, buildContextPacket } from '../../web/src/core/assistant/engine.js';
import { buildReportHTML } from '../../web/src/core/report.js';
import { setLang } from '../../web/src/i18n.js';
import { analyzeScan, compareScans } from '../../web/src/core/processing/pipeline.js';
import { syntheticVesselAssembly, syntheticCylinder } from '../../web/src/core/synthetic.js';

const vessel = syntheticCylinder({ radius: 1.0, length: 4, n: 20000, noise: 0.002, arcDeg: 200 });
const analysis = analyzeScan(vessel, { tag: 'V-201' });
const ref = syntheticVesselAssembly({ n: 25000, noise: 0.001, seed: 40 });
const cur = syntheticVesselAssembly({ n: 22000, noise: 0.001, seed: 41, dent: { depth: 0.03, theta: 2.0, h: -0.5, sigma: 0.15 } });
const cmp = compareScans(cur, ref, { tolerance: 0.01 });
const ctx = {
  asset: { tag: 'V-201', name: 'HP Separator vessel', type: 'unknown', typeSource: 'suggested' },
  scan: { name: 'Scan A', units: 'm', unitsConfirmed: false, analysis },
  comparison: { ...cmp, referenceName: 'Baseline 2025' },
  journey: [{ step: 'capture', status: 'done' }, { step: 'analyze', status: 'done' }, { step: 'review', status: 'attention' }],
};

test('intent detection EN + AR', () => {
  assert.equal(detectIntent('What equipment am I scanning?'), 'identify');
  assert.equal(detectIntent('Which parts of this scan are incomplete?'), 'incomplete');
  assert.equal(detectIntent('What dimensions can be measured reliably?'), 'measurable');
  assert.equal(detectIntent('Are there visible differences from the reference model?'), 'diff');
  assert.equal(detectIntent('What additional information should I capture?'), 'capture');
  assert.equal(detectIntent('Prepare an inspection report'), 'report');
  assert.equal(detectIntent('Summarize the progress of this asset'), 'summary');
  assert.equal(detectIntent('Explain the engineering significance of an observed anomaly'), 'anomaly');
  assert.equal(detectIntent('ما هذه المعدة؟'), 'identify');
  assert.equal(detectIntent('ما الأجزاء الناقصة؟'), 'incomplete');
});

test('identify: suggestion, never stated as fact', () => {
  setLang('en');
  const a = answer('What equipment am I scanning?', ctx);
  assert.match(a.text, /suggests Pressure vessel/);
  assert.match(a.text, /confirm or correct/);
  assert.equal(a.requiresConfirmation, true);
  assert.ok(a.sources.some((s) => s.kind === 'analysis'));
});

test('incomplete: partial arc reported with measured coverage', () => {
  const a = answer('Which parts of this scan are incomplete?', ctx);
  assert.match(a.text, /Recapture advised/);
  assert.match(a.text, /circumference observed/);
});

test('measurable: values carry uncertainty, confidence and unconfirmed-unit marker', () => {
  const a = answer('What dimensions can be measured reliably?', ctx);
  assert.match(a.text, /Shell diameter: 2\.\d{3} m\*/);
  assert.match(a.text, /indicative/);
  assert.match(a.text, /Not a calibrated accuracy statement/);
});

test('diff + anomaly: numbers come from comparison only', () => {
  const d = answer('Are there differences from the reference?', ctx);
  assert.match(d.text, /p95 deviation is/);
  const an = answer('Explain the significance of the anomaly', ctx);
  assert.match(an.text, /inward deviation/);
  assert.match(an.text, /not an assessment of this component/);
});

test('missing data -> says so instead of guessing', () => {
  assert.match(answer('What is this?', {}).text, /Select an asset/);
  assert.match(answer('Differences from reference?', { ...ctx, comparison: null }).text, /No comparison/);
  assert.match(answer('What equipment?', { asset: ctx.asset }).text, /no scan/);
});

test('Arabic answers', () => {
  setLang('ar');
  const a = answer('ما هذه المعدة؟', ctx);
  assert.match(a.text, /وعاء ضغط/);
  setLang('en');
});

test('context packet: no raw points, redaction works', () => {
  const p = buildContextPacket(ctx, { redact: true });
  const s = JSON.stringify(p);
  assert.ok(!s.includes('V-201') && !s.includes('HP Separator'));
  assert.ok(!('distances' in p.comparison.deviation));
  assert.ok(s.length < 20000, `packet ${s.length} bytes`);
  assert.ok(JSON.stringify(buildContextPacket(ctx, { redact: false })).includes('V-201'));
});

test('report: provenance, limitations, no compliance claim without criteria', () => {
  setLang('en');
  const html = buildReportHTML({
    org: 'Test Org', asset: ctx.asset, scan: { ...ctx.scan, source: 'import', pointCount: vessel.count, sha256: 'ab'.repeat(32) },
    comparison: cmp, reference: { name: 'Baseline' },
    inspection: { title: 'I-1', status: 'draft', observations: [{ severity: 'major', text: '<script>x</script> dent', photos: [] }], history: [] },
    assessment: { state: 'incomplete-setup', missing: ['criteria.tolerance'] },
    generatedAt: '2026-12-18T10:00:00Z', author: 'Eng A',
  });
  assert.match(html, /Criteria not defined/);
  assert.match(html, /makes no compliance determination/);
  assert.match(html, /AI suggestion — needs confirmation/);
  assert.ok(!html.includes('<script>x'), 'escaped');
  assert.match(html, /<svg/);
});
