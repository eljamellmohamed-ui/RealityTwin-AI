// Inspection report generator -> self-contained, printable HTML (Save as PDF from
// the browser/iOS print sheet). Pure function: same inputs => same document.
// Every number carries its provenance; limitations are always printed.
import { t, getLang } from '../i18n.js';
import { fmtLen } from './assistant/engine.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function histogramSVG(hist, { width = 520, height = 120, tolerance = null, color = '#0f766e' } = {}) {
  const max = Math.max(1, ...hist.bins);
  const bw = width / hist.bins.length;
  const bars = hist.bins.map((v, i) => {
    const h = (v / max) * (height - 18);
    return `<rect x="${(i * bw + 1).toFixed(1)}" y="${(height - 14 - h).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${h.toFixed(1)}" fill="${color}" rx="1.5"/>`;
  }).join('');
  const x = (v) => ((v - hist.min) / (hist.max - hist.min || 1)) * width;
  const tol = tolerance != null ? [tolerance, hist.min < 0 ? -tolerance : null].filter((v) => v != null && v >= hist.min && v <= hist.max)
    .map((v) => `<line x1="${x(v)}" x2="${x(v)}" y1="0" y2="${height - 14}" stroke="#b45309" stroke-dasharray="4 3"/>`).join('') : '';
  return `<svg viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="Deviation histogram">${bars}${tol}
<text x="0" y="${height - 2}" font-size="10" fill="#64748b">${hist.min.toFixed(4)}</text><text x="${width}" y="${height - 2}" font-size="10" fill="#64748b" text-anchor="end">${hist.max.toFixed(4)}</text></svg>`;
}

/**
 * data: { org, project, facility, area, asset, scan, reference, comparison, inspection, assessment,
 *         measurements(manual), author, generatedAt, audit (last entries), appVersion }
 */
export function buildReportHTML(d) {
  const lang = getLang();
  const u = d.scan?.units || 'unknown', uc = !!d.scan?.unitsConfirmed;
  const L = (v, digits = 4) => esc(fmtLen(v, u, uc, digits));
  const an = d.scan?.analysis;
  const rows = (pairs) => pairs.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join('');
  const sec = (title, body) => `<section><h2>${esc(title)}</h2>${body}</section>`;
  const parts = [];

  parts.push(sec(lang === 'ar' ? 'الأصل' : 'Asset', `<table>${rows([
    [t('common.tag'), `<bdi>${esc(d.asset.tag)}</bdi>`], [t('common.name'), esc(d.asset.name)],
    [t('common.type'), `${esc(t(`type.${d.asset.type || 'unknown'}`))} <span class="prov">${esc(d.asset.typeSource === 'suggested' || !d.asset.typeSource ? t('prov.suggested') : d.asset.typeSource)}</span>`],
    [lang === 'ar' ? 'الموقع' : 'Location', esc([d.project?.name, d.facility?.name, d.area?.name].filter(Boolean).join(' › '))],
  ])}</table>`));

  if (d.scan) {
    parts.push(sec(lang === 'ar' ? 'بيانات المسح' : 'Scan provenance', `<table>${rows([
      [t('common.name'), esc(d.scan.name)], [lang === 'ar' ? 'المصدر' : 'Source', esc(d.scan.source)],
      [t('common.date'), esc(d.scan.capturedAt || d.scan.importedAt)], ['SHA-256', `<code>${esc((d.scan.sha256 || '').slice(0, 32))}…</code>`],
      [t('units.label'), esc(u === 'unknown' ? t('units.unknown') : uc ? u : `${u} — ${t('units.unconfirmed')}`)],
      [lang === 'ar' ? 'النقاط' : 'Points', esc(d.scan.pointCount?.toLocaleString('en'))],
      ...(d.scan.synthetic ? [['⚠', esc(t('capture.synthetic'))]] : []),
    ])}</table>`));
  }
  if (an) {
    const q = an.quality;
    parts.push(sec(t('analyze.quality'), `<p class="verdict v-${q.verdict}">${esc(t(`analyze.verdict.${q.verdict}`))}</p>
<ul>${q.reasons.map((r) => `<li>${esc(t(r.key, r.vars))}</li>`).join('')}</ul>
<table>${rows([
      [lang === 'ar' ? 'التباعد الوسيط' : 'Median spacing', L(q.metrics.spacingMedian)], [lang === 'ar' ? 'الضوضاء الوسيطة' : 'Median noise', L(q.metrics.noiseMedian)],
      [lang === 'ar' ? 'التغطية الزاوية' : 'Angular coverage', q.metrics.angularCoverage == null ? '—' : `${Math.round(q.metrics.angularCoverage * 100)}%`],
    ])}</table>`));
    const ms = an.measurements.filter((m) => m.kind !== 'ratio').map((m) => `<tr><td>${esc(t(m.label))}</td><td>${Array.isArray(m.value) ? m.value.map((v) => L(v, 3)).join(' × ') : L(m.value, 4)}</td><td>±${L(m.uncertainty, 4)}</td><td>${esc(t(`conf.${m.confidence}`))}</td><td class="small">${esc(m.method)}</td></tr>`);
    const man = (d.measurements || []).map((m) => `<tr><td>${esc(m.label || t('measure.manual'))}</td><td>${L(m.distance, 4)}</td><td>±${L(m.uncertainty, 4)}</td><td>${esc(t('measure.manual'))}</td><td class="small">${esc(m.by || '')}</td></tr>`);
    parts.push(sec(t('measure.title'), `<table class="grid"><tr><th></th><th>${lang === 'ar' ? 'القيمة' : 'Value'}</th><th>±</th><th>${esc(t('measure.confidence'))}</th><th>${lang === 'ar' ? 'الطريقة' : 'Method'}</th></tr>${ms.join('')}${man.join('')}</table><p class="small">${esc(t('measure.disclaimer'))}</p>`));
  }
  if (d.comparison) {
    const c = d.comparison, dv = c.deviation;
    parts.push(sec(t('compare.title'), `<table>${rows([
      [t('compare.pick'), esc(d.reference?.name || '')], [t('compare.rmse'), L(c.registration.rmse)], [t('compare.overlap'), `${Math.round(c.registration.overlap * 100)}%`],
      [t('compare.coverage'), dv.coverage == null ? '—' : `${Math.round(dv.coverage * 100)}%`],
      [t('compare.p95'), L(dv.p95)], [t('compare.p99'), L(dv.p99)], [t('compare.max'), L(dv.maxAbs)], [t('compare.anomalies'), String(c.anomalies.length)],
    ])}</table>${c.registration.degenerate ? `<p class="warn">${esc(t('compare.degenerate'))}</p>` : c.registration.weaklyConstrained ? `<p class="warn">${esc(t('compare.weak'))}</p>` : ''}
${dv.histogram ? histogramSVG(dv.histogram, { tolerance: d.inspection?.criteria?.tolerance ?? null }) : ''}`));
  }
  if (d.inspection) {
    const a = d.assessment || { state: 'incomplete-setup', missing: [] };
    const ins = d.inspection;
    const label = t(`qa.state.${a.state}`) + (a.state === 'meets-criteria' || a.state === 'exceeds-criteria' ? (ins.status === 'approved' ? '' : ` (${t('qa.pending')})`) : '');
    parts.push(sec(t('qa.title'), `<table>${rows([
      [t('qa.criteria'), ins.criteria?.tolerance ? `${esc(t('qa.tolerance'))} ${L(ins.criteria.tolerance)} · ${esc(ins.criteria.statistic || 'p99')}` : '—'],
      [t('qa.basis'), esc(ins.criteria?.basis || '—')],
      [lang === 'ar' ? 'النتيجة' : 'Result', `<b>${esc(label)}</b>${a.value != null ? ` — ${esc(a.statistic)} = ${L(a.value)}` : ''}`],
      ...(a.missing?.length ? [[t('qa.missing'), esc(a.missing.map((m) => t(`missing.${m}`)).join(', '))]] : []),
      [t('qa.workflow'), esc(t(`qa.status.${ins.status}`))],
    ])}</table>
<h3>${esc(t('qa.observations'))}</h3>${(ins.observations || []).length ? `<table class="grid">${ins.observations.map((o) => `<tr><td>${esc(t(`qa.sev.${o.severity}`))}</td><td>${esc(o.text)}${o.photos?.length ? ` · 📷 ${o.photos.length}` : ''}</td><td class="small">${esc(o.by || '')} ${esc((o.at || '').slice(0, 10))}</td></tr>`).join('')}</table>` : '<p>—</p>'}
<h3>${esc(t('qa.workflow'))}</h3><ol>${(ins.history || []).map((h) => `<li>${esc(h.at.slice(0, 16).replace('T', ' '))} · ${esc(h.action)} ${esc(t('common.by'))} ${esc(h.byName || h.by)} (${esc(h.role)})${h.comment ? ` — “${esc(h.comment)}”` : ''}</li>`).join('')}</ol>`));
  }
  const limits = lang === 'ar'
    ? ['القياسات مشتقة من بيانات المسح؛ عدم اليقين تقديري وليس دقة معايَرة.', 'اقتراحات نوع الأصل قاعدية وتتطلب تأكيدًا بشريًا.', 'لا يصدر هذا التقرير حكم مطابقة؛ القبول يقرره المهندس المسؤول وفق معاييره.', 'تحقق من نظام الإحداثيات والوحدات قبل الاستخدام الهندسي.']
    : ['Measurements are derived from scan data; uncertainty is indicative, not a calibrated accuracy statement.', 'Asset-type suggestions are rule-based and require human confirmation.', 'This report makes no compliance determination; acceptance is decided by the responsible engineer against their stated criteria.', 'Verify coordinate system and units before engineering use.'];
  parts.push(sec(lang === 'ar' ? 'القيود' : 'Limitations', `<ul>${limits.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`));
  if (d.audit?.length) parts.push(sec(t('settings.audit'), `<table class="grid small">${d.audit.map((e) => `<tr><td>#${e.seq}</td><td>${esc(e.at.slice(0, 19).replace('T', ' '))}</td><td>${esc(e.action)}</td><td>${esc(e.actor)}</td><td><code>${esc(e.hash.slice(0, 12))}</code></td></tr>`).join('')}</table>`));

  return `<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${esc(d.asset.tag)} — ${esc(t('report.title'))}</title>
<style>
body{font:13px/1.5 -apple-system,"Segoe UI",Inter,"IBM Plex Sans Arabic",Arial,sans-serif;color:#0f172a;max-width:820px;margin:28px auto;padding:0 18px}
header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #0f172a;padding-bottom:10px;margin-bottom:6px}
h1{font-size:22px;margin:0}h2{font-size:15px;margin:22px 0 8px;padding-bottom:4px;border-bottom:1px solid #e2e8f0}h3{font-size:13px;margin:14px 0 6px}
table{border-collapse:collapse;width:100%}th,td{text-align:start;padding:5px 8px;vertical-align:top;border-bottom:1px solid #f1f5f9}th{width:34%;color:#475569;font-weight:600}
table.grid th{width:auto;background:#f8fafc}.small{font-size:11px;color:#64748b}.prov{font-size:11px;color:#b45309;border:1px dashed #b45309;border-radius:999px;padding:0 6px;margin-inline-start:6px}
.verdict{font-weight:700;font-size:14px}.v-good{color:#047857}.v-review{color:#b45309}.v-recapture{color:#b91c1c}.warn{color:#b45309;background:#fffbeb;padding:8px;border-radius:6px}
code{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:11px}footer{margin-top:28px;font-size:11px;color:#64748b;border-top:1px solid #e2e8f0;padding-top:8px}
@media print{body{margin:0}section{break-inside:avoid}}
</style></head><body>
<header><div><div class="small">${esc(d.org || '')}</div><h1>${esc(t('report.title'))} · <bdi>${esc(d.asset.tag)}</bdi></h1></div><div class="small">${esc(d.generatedAt.slice(0, 16).replace('T', ' '))}<br>${esc(d.author || '')}</div></header>
${parts.join('\n')}
<footer>RealityTwin AI ${esc(d.appVersion || '3.0')} · ${lang === 'ar' ? 'أُنشئ من بيانات المشروع المسجلة' : 'Generated from recorded project data'} · ${esc(d.generatedAt)}</footer>
</body></html>`;
}
