// Printable documents for project controls: progress report, daily report, payment application.
// Pure functions (inputs → self-contained HTML). Print / "Save as PDF" from the browser or iOS.
import { t, getLang, num } from '../i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (v) => `${num(v, 1)}%`;
export const fmtMoney = (v, cur = '') => (v == null || !Number.isFinite(v) ? '—' : `${v.toLocaleString(getLang() === 'ar' ? 'ar-u-nu-latn' : 'en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${cur ? ` ${cur}` : ''}`);

/** S-curve: planned line for every day plus the actual point at the as-of day. */
export function sCurveSVG(curve, { asOfIndex = null, actual = null, width = 520, height = 150, line = '#6a5cff', point = '#ff7a59', grid = '#cbd5e1' } = {}) {
  if (!curve.length) return '';
  const pad = 22, W = width - pad * 2, H = height - pad * 2;
  const x = (i) => pad + (curve.length === 1 ? W : (i / (curve.length - 1)) * W);
  const y = (p) => pad + H - (p / 100) * H;
  const path = curve.map((c, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(c.planned).toFixed(1)}`).join('');
  const gl = [0, 50, 100].map((p) => `<line x1="${pad}" x2="${pad + W}" y1="${y(p)}" y2="${y(p)}" stroke="${grid}" stroke-width=".6"/><text x="${pad - 4}" y="${y(p) + 3}" font-size="9" text-anchor="end" fill="#64748b">${p}</text>`).join('');
  let mark = '';
  if (asOfIndex != null && asOfIndex >= 0 && asOfIndex < curve.length) {
    mark = `<line x1="${x(asOfIndex)}" x2="${x(asOfIndex)}" y1="${pad}" y2="${pad + H}" stroke="${point}" stroke-dasharray="3 3"/>`;
    if (actual != null) mark += `<circle cx="${x(asOfIndex)}" cy="${y(actual)}" r="4.5" fill="${point}"/>`;
  }
  return `<svg viewBox="0 0 ${width} ${height}" width="100%" direction="ltr" style="direction:ltr" role="img" aria-label="S-curve">${gl}<path d="${path}" fill="none" stroke="${line}" stroke-width="2"/>${mark}
<text x="${pad}" y="${height - 4}" font-size="9" fill="#64748b">${esc(curve[0].date)}</text><text x="${pad + W}" y="${height - 4}" font-size="9" fill="#64748b" text-anchor="end">${esc(curve[curve.length - 1].date)}</text></svg>`;
}

function page(title, sub, body, d) {
  const lang = getLang();
  return `<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
body{font:13px/1.5 -apple-system,"Segoe UI",Inter,"IBM Plex Sans Arabic",Arial,sans-serif;color:#1e1530;max-width:860px;margin:28px auto;padding:0 18px}
header{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;border-bottom:3px solid #5b3cf5;padding-bottom:10px;margin-bottom:6px}
h1{font-size:21px;margin:0}h2{font-size:15px;margin:22px 0 8px;padding-bottom:4px;border-bottom:1px solid #e2e8f0}
table{border-collapse:collapse;width:100%}th,td{text-align:start;padding:5px 8px;vertical-align:top;border-bottom:1px solid #eef0f4}th{color:#475569;font-weight:600}
table.kv th{width:38%}table.grid th{background:#f6f4fb}.num{font-variant-numeric:tabular-nums;text-align:end;white-space:nowrap}
.small{font-size:11px;color:#64748b}.tag{display:inline-block;border-radius:999px;padding:0 7px;font-size:11px;font-weight:700}
.verified{background:#d8f5ee;color:#0e7a63}.claimed{border:1px dashed #c2611a;color:#c2611a}.behind{background:#fde2e8;color:#b8233f}.crit{color:#b8233f;font-weight:700}
.total td{font-weight:700;border-top:2px solid #1e1530}.note{background:#fff7ed;color:#9a4a12;padding:8px 10px;border-radius:6px;margin:10px 0}
.photos{display:flex;flex-wrap:wrap;gap:8px}.photos img{width:180px;height:135px;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0}
.sign{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:34px}.sign div{border-top:1px solid #94a3b8;padding-top:6px;font-size:12px;color:#475569}
footer{margin-top:28px;font-size:11px;color:#64748b;border-top:1px solid #e2e8f0;padding-top:8px}
@media print{body{margin:0}section{break-inside:avoid}}
</style></head><body>
<header><div><div class="small">${esc(d.org || '')}${d.org ? ' · ' : ''}${esc(d.project?.name || '')}${d.project?.code ? ` (${esc(d.project.code)})` : ''}</div><h1>${esc(title)}</h1>${sub ? `<div class="small">${sub}</div>` : ''}</div><div class="small">${esc((d.generatedAt || '').slice(0, 16).replace('T', ' '))}<br>${esc(d.author || '')}</div></header>
${body}
<footer>RealityTwin AI ${esc(d.appVersion || '3.0')} · ${esc(t('works.limits'))}</footer>
</body></html>`;
}

const progressTag = (r) => (r.progress.source === 'verified' ? `<span class="tag verified">${esc(t('works.verified'))}</span>` : r.progress.source === 'claimed' ? `<span class="tag claimed">${esc(t('works.claimedShort'))} ${num(r.progress.claimed.value, 0)}%</span>` : '');

/** d: {project, org, asOf, status, ev, curve, currency, daily:[{date,status,authorName,manpower}], byCategory, author, generatedAt, appVersion} */
export function buildProgressReportHTML(d) {
  const st = d.status, cur = d.currency || '';
  const idx = d.curve.findIndex((c) => c.date === d.asOf);
  const kv = [[t('works.asOf'), esc(d.asOf)], [t('works.start'), esc(d.project.startDate)], [t('works.finish'), esc(st.finishDate)],
    [t('works.planned'), pct(st.planned)], [t('works.actual'), pct(st.actual)], [t('works.behind'), String(st.rows.filter((r) => r.status === 'behind').length)],
    ...(d.ev?.budgetComplete ? [[t('works.bac'), fmtMoney(d.ev.bac, cur)], [t('works.pv'), fmtMoney(d.ev.pv, cur)], [t('works.ev'), fmtMoney(d.ev.ev, cur)], [t('works.ac'), fmtMoney(d.ev.ac, cur)], [t('works.spi'), d.ev.spi == null ? '—' : num(d.ev.spi, 2)], [t('works.cpi'), d.ev.cpi == null ? '—' : num(d.ev.cpi, 2)]] : [])];
  const body = `
<section><table class="kv">${kv.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join('')}</table><p class="small">${esc(t(`works.weighting.${st.weighting}`))}</p></section>
<section><h2>${esc(t('works.scurve'))}</h2>${sCurveSVG(d.curve, { asOfIndex: idx >= 0 ? idx : d.asOf > (d.curve.at(-1)?.date || '') ? d.curve.length - 1 : null, actual: st.actual })}</section>
<section><h2>${esc(t('works.tab.schedule'))}</h2><table class="grid"><tr><th>${esc(t('works.task'))}</th><th>${esc(t('works.start'))}</th><th>${esc(t('works.finish'))}</th><th class="num">${esc(t('works.planned'))}</th><th class="num">${esc(t('works.actual'))}</th><th></th></tr>
${st.rows.map((r) => `<tr><td>${r.critical ? `<span class="crit" title="${esc(t('works.critical'))}">◆</span> ` : ''}${esc(r.name)}</td><td class="small">${esc(r.startDate)}</td><td class="small">${esc(r.finishDate)}</td><td class="num">${pct(r.planned)}</td><td class="num">${pct(r.actual)}</td><td>${r.status === 'behind' ? `<span class="tag behind">${esc(t('works.st.behind'))}</span> ` : ''}${progressTag(r)}</td></tr>`).join('')}</table>
<p class="small"><span class="crit">◆</span> ${esc(t('works.critical'))}</p></section>
${d.byCategory?.length ? `<section><h2>${esc(t('works.byCategory'))}</h2><table class="grid">${d.byCategory.map((c) => `<tr><td>${esc(t(`works.cat.${c.key}`))}</td><td class="num">${fmtMoney(c.amount, cur)}</td></tr>`).join('')}</table></section>` : ''}
${d.daily?.length ? `<section><h2>${esc(t('works.tab.daily'))}</h2><table class="grid">${d.daily.map((r) => `<tr><td>${esc(r.date)}</td><td>${esc(t(`works.ds.${r.status}`))}</td><td>${esc(r.authorName)}</td><td class="num">${r.workers} ${esc(t('works.workers'))}</td></tr>`).join('')}</table></section>` : ''}`;
  return page(`${t('works.progressReport')} · ${d.asOf}`, '', body, d);
}

/** d: {project, report, taskName(id), authorName, approverName, photos:[dataURL], scans:[{name}], org, generatedAt, appVersion} */
export function buildDailyReportHTML(d) {
  const r = d.report;
  const mp = r.manpower || [];
  const body = `
<section><table class="kv"><tr><th>${esc(t('works.date'))}</th><td>${esc(r.date)}</td></tr><tr><th>${esc(t('works.weather'))}</th><td>${esc(t(`works.weather.${r.weather || 'other'}`))}</td></tr>
<tr><th>${esc(t('works.status'))}</th><td>${esc(t(`works.ds.${r.status || 'draft'}`))}</td></tr></table></section>
<section><h2>${esc(t('works.manpower').split('(')[0].trim())}</h2>${mp.length ? `<table class="grid">${mp.map((m) => `<tr><td>${esc(m.trade)}</td><td class="num">${m.count}</td></tr>`).join('')}<tr class="total"><td></td><td class="num">${mp.reduce((s, m) => s + m.count, 0)}</td></tr></table>` : '<p>—</p>'}
${r.equipment ? `<p><b>${esc(t('works.equipment'))}:</b> ${esc(r.equipment)}</p>` : ''}</section>
<section><h2>${esc(t('works.workDone'))}</h2>${(r.entries || []).length ? `<table class="grid">${r.entries.map((e) => `<tr><td>${esc(d.taskName(e.taskId))}</td><td class="num">${num(Number(e.progress), 0)}%</td><td>${esc(e.note || '')}</td></tr>`).join('')}</table>` : '<p>—</p>'}</section>
${r.issues ? `<section><h2>${esc(t('works.issues'))}</h2><p>${esc(r.issues)}</p></section>` : ''}
${d.scans?.length ? `<section><h2>${esc(t('works.scans'))}</h2><ul>${d.scans.map((s) => `<li>${esc(s.name)}</li>`).join('')}</ul></section>` : ''}
${d.photos?.length ? `<section><h2>${esc(t('works.photos'))}</h2><div class="photos">${d.photos.map((p) => `<img src="${p}" alt="">`).join('')}</div></section>` : ''}
${(r.history || []).length ? `<section><h2>${esc(t('qa.workflow'))}</h2><ol class="small">${r.history.map((h) => `<li>${esc(h.at.slice(0, 16).replace('T', ' '))} · ${esc(t(`works.${h.action}`))} · ${esc(h.byName || h.by)}${h.note ? ` — “${esc(h.note)}”` : ''}</li>`).join('')}</ol></section>` : ''}
<div class="sign"><div>${esc(d.authorName || '')}</div><div>${esc(d.approverName || '')}</div></div>`;
  return page(`${t('works.daily')} · ${r.date}`, '', body, d);
}

/** d: {project, payment, currency, preparedBy, certifiedBy, org, generatedAt, appVersion} */
export function buildPaymentHTML(d) {
  const p = d.payment, c = d.currency || '';
  const body = `
<p class="note">${esc(t('works.notTaxInvoice'))}</p>
<section><table class="grid"><tr><th>${esc(t('works.task'))}</th><th class="num">${esc(t('works.budget'))}</th><th class="num">${esc(t('works.verified'))}</th><th class="num">${esc(t('works.cumulative'))}</th></tr>
${p.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="num">${fmtMoney(l.budget, c)}</td><td class="num">${num(l.verifiedPct, 1)}%</td><td class="num">${fmtMoney(l.value, c)}</td></tr>`).join('')}
<tr class="total"><td colspan="3">${esc(t('works.cumulative'))}</td><td class="num">${fmtMoney(p.cumulativeGross, c)}</td></tr></table></section>
<section><table class="kv">
<tr><th>${esc(t('works.previous'))}</th><td class="num">− ${fmtMoney(p.previousGross, c)}</td></tr>
<tr><th>${esc(t('works.thisPeriod'))}</th><td class="num">${fmtMoney(p.thisPeriodGross, c)}</td></tr>
<tr><th>${esc(t('works.retention'))} (${num(p.retentionPct, 2)}%)</th><td class="num">− ${fmtMoney(p.retention, c)}</td></tr>
<tr><th>${esc(t('works.advance'))} (${num(p.advanceRecoveryPct, 2)}%)</th><td class="num">− ${fmtMoney(p.advanceRecovery, c)}</td></tr>
<tr class="total"><td>${esc(t('works.net'))}</td><td class="num">${fmtMoney(p.netThisPeriod, c)}</td></tr></table>
${p.pendingClaims ? `<p class="small">${esc(t('works.pendingClaims', { n: p.pendingClaims }))}</p>` : ''}</section>
<div class="sign"><div>${esc(t('works.ps.prepared'))}: ${esc(d.preparedBy || '')}</div><div>${esc(t('works.ps.certified'))}: ${esc(d.certifiedBy || '')}</div></div>`;
  return page(t('works.payment', { n: p.no }), `${esc(t('works.asOf'))} ${esc(p.asOf)}`, body, d);
}
