// On-device engineering assistant. Deterministic, grounded ONLY in the
// structured project context it is given; every answer lists its sources and
// says what is missing instead of guessing. No network access.
// Optional external-model escalation is handled by assistant/remote.js under
// explicit, per-project consent.
// STATUS: production-candidate for the listed intents; free-form reasoning
// beyond them requires the (optional) external model relay.
import { t } from '../../i18n.js';

const INTENTS = [
  ['identify', /(what (equipment|is this|am i)|identify|which asset|ما (هذه|هذا|المعدة|نوع)|تعرّف|تعرف)/i],
  ['incomplete', /(incomplete|missing|coverage|gaps?|holes?|complete\b|ناقص|الناقصة|تغطية|اكتمال)/i],
  ['measurable', /(dimension|measur|reliabl|size|diameter|length|أبعاد|قياس|يقاس|القطر|الطول)/i],
  ['diff', /(differ|deviat|reference|compar|changed?|الفروق|فرق|انحراف|المرجع|مقارنة)/i],
  ['capture', /(capture|what else|additional|next scan|recapture|ماذا أصو|التقاط|إضافي|أصور)/i],
  ['report', /(report|تقرير)/i],
  ['anomaly', /(anomal|significan|dent|bulge|damage|شذوذ|أهمية|انبعاج|ضرر)/i],
  ['summary', /(summar|progress|status|overview|ملخص|لخّص|لخص|تقدم|حالة)/i],
];

export function detectIntent(q) {
  for (const [name, re] of INTENTS) if (re.test(q)) return name;
  return 'fallback';
}

export function fmtLen(v, units, confirmed, digits = 3) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const u = units && units !== 'unknown' ? ` ${units}` : ' (source units)';
  return `${v.toFixed(digits)}${u}${units !== 'unknown' && !confirmed ? '*' : ''}`;
}

const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);

export function answer(question, ctx = {}) {
  const intent = detectIntent(question);
  const sources = [];
  const { asset, scan, comparison, inspection, journey } = ctx;
  const out = (text, extra = {}) => ({ intent, text, sources, grounded: true, ...extra });

  if (intent === 'fallback') return out(t('a.fallback'));
  if (!asset) return out(t('a.noAsset'), { missing: ['asset'] });
  sources.push({ kind: 'asset', label: t('a.src.asset'), ref: asset.tag });

  if (intent === 'summary') {
    const done = (journey || []).filter((s) => s.status === 'done').length;
    const next = (journey || []).find((s) => s.status !== 'done');
    const attn = (journey || []).filter((s) => s.status === 'attention').map((s) => t(`journey.${s.step}`));
    return out(t('a.summary', { asset: asset.tag, done, next: next ? t(`journey.${next.step}`) : '—', attention: attn.length ? `${t('status.attention')}: ${attn.join(', ')}.` : '' }));
  }
  if (intent === 'report') return out(t('a.report'), { action: 'report' });

  if (intent === 'identify' && asset.typeSource && asset.typeSource !== 'suggested' && asset.type && asset.type !== 'unknown')
    return out(t('a.identify.confirmed', { asset: asset.tag, type: t(`type.${asset.type}`) }));
  if (!scan) return out(t('a.noScan', { asset: asset.tag }), { missing: ['scan'] });
  const an = scan.analysis;
  if (!an && intent !== 'diff') return out(t('a.noAnalysis', { scan: scan.name }), { missing: ['analysis'] });
  if (an) sources.push({ kind: 'analysis', label: t('a.src.analysis'), ref: scan.name });
  const units = scan.units || 'unknown';

  switch (intent) {
    case 'identify': {
      const c = an.recognition.candidates;
      if (!c.length || c[0].type === 'unknown') return out(t('a.identify.unknown'));
      return out(t('a.identify.suggest', {
        type: t(`type.${c[0].type}`), pct: Math.round(c[0].confidence * 100),
        alts: c.slice(1).map((x) => `${t(`type.${x.type}`)} ${Math.round(x.confidence * 100)}%`).join(', ') || '—',
      }), { requiresConfirmation: true });
    }
    case 'incomplete': {
      const q = an.quality;
      const issues = q.reasons.map((r) => t(r.key, r.vars));
      if (!q.flags.length) return out(t('a.incomplete.none', { extra: q.completenessKnown ? '' : t('q.completenessUnknown') }));
      return out(t('a.incomplete.list', { verdict: t(`analyze.verdict.${q.verdict}`), list: issues.join(' ') }));
    }
    case 'measurable': {
      const lines = [t('a.measurable.head', { units: units === 'unknown' ? t('units.unknown') : scan.unitsConfirmed ? units : `${units} (${t('units.unconfirmed')})` })];
      for (const m of an.measurements.filter((x) => x.kind === 'scalar')) {
        lines.push('• ' + t('a.measurable.item', {
          label: t(m.label), value: fmtLen(m.value, units, scan.unitsConfirmed), conf: t(`conf.${m.confidence}`),
          unc: t('measure.uncertainty', { u: fmtLen(m.uncertainty, units, scan.unitsConfirmed, 4) }),
        }));
      }
      for (const m of an.measurements.filter((x) => x.kind === 'vector' && x.id === 'obb'))
        lines.push('• ' + `${t(m.label)}: ${m.value.map((v) => fmtLen(v, units, scan.unitsConfirmed, 2)).join(' × ')} (${t('conf.computed')})`);
      lines.push(t('measure.disclaimer'));
      return out(lines.join('\n'));
    }
    case 'diff': {
      if (!comparison) return out(t('a.diff.none'), { missing: ['comparison'] });
      sources.push({ kind: 'comparison', label: t('a.src.comparison'), ref: comparison.referenceName || '' });
      const d = comparison.deviation;
      let text = t('a.diff.summary', {
        rmse: fmtLen(comparison.registration.rmse, units, scan.unitsConfirmed, 4), p95: fmtLen(d.p95, units, scan.unitsConfirmed, 4),
        max: fmtLen(d.maxAbs, units, scan.unitsConfirmed, 4), n: comparison.anomalies.length,
        thr: fmtLen(comparison.anomalyThreshold, units, scan.unitsConfirmed, 4), cov: pct(d.coverage),
      });
      if (comparison.registration.degenerate) text += '\n⚠ ' + t('compare.degenerate');
      else if (comparison.registration.weaklyConstrained) text += '\n⚠ ' + t('compare.weak');
      return out(text);
    }
    case 'capture': {
      const q = an.quality;
      const tips = [];
      if (q.metrics.angularCoverage != null && q.flags.includes('incomplete')) tips.push(t('a.capture.angular', { p: Math.round((1 - q.metrics.angularCoverage) * 100) }));
      if (q.flags.includes('sparse')) tips.push(t('a.capture.sparse'));
      if (q.flags.includes('noisy')) tips.push(t('a.capture.noisy'));
      if (!q.completenessKnown && !comparison) tips.push(t('a.capture.ref'));
      if (!scan.unitsConfirmed) tips.push(t('a.capture.units'));
      if ((comparison?.anomalies || []).length && !(ctx.photosCount > 0)) tips.push(t('a.capture.photo'));
      return out([t('a.capture.head'), ...tips.map((s) => '• ' + s)].join('\n'));
    }
    case 'anomaly': {
      const a = comparison?.anomalies?.[0];
      if (!a) return out(t('a.anomaly.none'));
      sources.push({ kind: 'comparison', label: t('a.src.comparison'), ref: comparison.referenceName || '' });
      return out(t('a.anomaly', {
        sign: a.peakDeviation < 0 ? t('a.sign.dent') : t('a.sign.bulge'), peak: fmtLen(Math.abs(a.peakDeviation), units, scan.unitsConfirmed, 4),
        n: a.points, x: a.centroid[0].toFixed(2), y: a.centroid[1].toFixed(2), z: a.centroid[2].toFixed(2),
      }), { generalGuidance: true });
    }
    default:
      if (inspection) sources.push({ kind: 'inspection', label: t('a.src.inspection'), ref: inspection.title });
      return out(t('a.fallback'));
  }
}

/**
 * Minimal, summarised context for an external model. Never includes raw points.
 * With redact=true, tags/names/locations become stable placeholders.
 */
export function buildContextPacket(ctx, { redact = true } = {}) {
  const r = (s, p) => (redact ? p : s);
  const an = ctx.scan?.analysis;
  return {
    schema: 'realitytwin.assistant-context/1',
    asset: ctx.asset ? { tag: r(ctx.asset.tag, 'ASSET-1'), name: r(ctx.asset.name, 'Asset'), type: ctx.asset.type, typeSource: ctx.asset.typeSource } : null,
    scan: ctx.scan ? {
      name: r(ctx.scan.name, 'SCAN-1'), units: ctx.scan.units, unitsConfirmed: !!ctx.scan.unitsConfirmed,
      analysis: an ? {
        points: an.input.points, quality: { verdict: an.quality.verdict, flags: an.quality.flags, metrics: an.quality.metrics },
        recognition: an.recognition.candidates, measurements: an.measurements.map(({ id, value, uncertainty, confidence, method }) => ({ id, value, uncertainty, confidence, method })),
      } : null,
    } : null,
    comparison: ctx.comparison ? {
      registration: { rmse: ctx.comparison.registration.rmse, degenerate: ctx.comparison.registration.degenerate, weaklyConstrained: ctx.comparison.registration.weaklyConstrained },
      deviation: (({ mean, rms, p50, p95, p99, maxAbs, coverage, signed }) => ({ mean, rms, p50, p95, p99, maxAbs, coverage, signed }))(ctx.comparison.deviation),
      anomalies: ctx.comparison.anomalies.slice(0, 10).map(({ points, peakDeviation }) => ({ points, peakDeviation })),
    } : null,
    inspection: ctx.inspection ? { status: ctx.inspection.status, assessment: ctx.inspection.assessment, criteria: ctx.inspection.criteria && { tolerance: ctx.inspection.criteria.tolerance, statistic: ctx.inspection.criteria.statistic } } : null,
    journey: ctx.journey || [],
  };
}
