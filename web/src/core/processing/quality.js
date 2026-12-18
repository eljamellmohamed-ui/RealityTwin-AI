// Scan quality assessment. Produces measurable metrics + a verdict with reasons.
// Verdicts never claim accuracy: "accuracy" requires comparison against a
// calibrated reference (see validation in docs/04_CAPABILITY_STATUS.md).
// STATUS: production-candidate metrics; the thresholds are DEFAULTS meant to be
// tuned per device/asset class and are shown to the user with every verdict.
import { KDTree } from '../kdtree.js';
import { covariance, eigenSymmetric } from '../linalg.js';
import { nnSpacing } from './filters.js';

export const QUALITY_DEFAULTS = {
  minPoints: 5000,
  maxNoiseToSpacing: 0.6, // local-plane residual RMS relative to point spacing
  maxOutlierRatio: 0.05,
  minAngularCoverage: 0.8, // cylinders: fraction of 10° sectors observed
  minReferenceCoverage: 0.9,
};

/** Local planarity residual on a sample of neighbourhoods: a noise estimate. */
export function noiseEstimate(positions, { k = 16, sample = 800, tree = null } = {}) {
  const t = tree || new KDTree(positions);
  const n = positions.length / 3;
  const step = Math.max(1, Math.floor(n / sample));
  const res = [];
  for (let i = 0; i < n; i += step) {
    const r = t.knn(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2], k);
    if (r.indices.length < 5) continue;
    const { cov } = covariance(positions, r.indices);
    const e = eigenSymmetric(cov, 3);
    res.push(Math.sqrt(Math.max(0, e.values[0])));
  }
  res.sort((a, b) => a - b);
  return { median: res[res.length >> 1] || 0, p90: res[Math.floor(res.length * 0.9)] || 0 };
}

/**
 * assessQuality(cloud, context) context: { outlierRatio?, cylinder?, referenceCoverage?, thresholds? }
 * returns { metrics, verdict: 'good'|'review'|'recapture', status: [...flags], reasons: [...], thresholds }
 */
export function assessQuality(cloud, ctx = {}) {
  const th = { ...QUALITY_DEFAULTS, ...(ctx.thresholds || {}) };
  const tree = ctx.tree || new KDTree(cloud.positions);
  const spacing = nnSpacing(cloud, { tree });
  const noise = noiseEstimate(cloud.positions, { tree });
  const metrics = {
    points: cloud.count,
    spacingMedian: spacing.median,
    spacingP95: spacing.p95,
    noiseMedian: noise.median,
    noiseToSpacing: spacing.median > 0 ? noise.median / spacing.median : null,
    outlierRatio: ctx.outlierRatio ?? null,
    angularCoverage: ctx.cylinder ? ctx.cylinder.angularCoverage : null,
    referenceCoverage: ctx.referenceCoverage ?? null,
    densityUniformity: spacing.median > 0 ? spacing.p95 / spacing.median : null,
  };
  const reasons = [], flags = new Set();
  if (metrics.points < th.minPoints) { flags.add('sparse'); reasons.push({ key: 'q.sparse', vars: { n: metrics.points, min: th.minPoints } }); }
  if (metrics.noiseToSpacing != null && metrics.noiseToSpacing > th.maxNoiseToSpacing) { flags.add('noisy'); reasons.push({ key: 'q.noisy', vars: { r: metrics.noiseToSpacing.toFixed(2), max: th.maxNoiseToSpacing } }); }
  if (metrics.outlierRatio != null && metrics.outlierRatio > th.maxOutlierRatio) { flags.add('noisy'); reasons.push({ key: 'q.outliers', vars: { p: (metrics.outlierRatio * 100).toFixed(1), max: th.maxOutlierRatio * 100 } }); }
  if (metrics.angularCoverage != null && metrics.angularCoverage < th.minAngularCoverage) { flags.add('incomplete'); reasons.push({ key: 'q.angular', vars: { p: Math.round(metrics.angularCoverage * 100), min: th.minAngularCoverage * 100 } }); }
  if (metrics.referenceCoverage != null && metrics.referenceCoverage < th.minReferenceCoverage) { flags.add('incomplete'); reasons.push({ key: 'q.refcov', vars: { p: Math.round(metrics.referenceCoverage * 100), min: th.minReferenceCoverage * 100 } }); }
  if (metrics.densityUniformity != null && metrics.densityUniformity > 4) { flags.add('uneven'); reasons.push({ key: 'q.uneven', vars: { r: metrics.densityUniformity.toFixed(1) } }); }
  const completenessKnown = metrics.angularCoverage != null || metrics.referenceCoverage != null;
  if (!completenessKnown) reasons.push({ key: 'q.completenessUnknown', vars: {} });
  let verdict = 'good';
  if (flags.has('sparse') || flags.has('incomplete')) verdict = 'recapture';
  else if (flags.size || !completenessKnown) verdict = 'review';
  return { metrics, verdict, flags: [...flags], reasons, thresholds: th, completenessKnown };
}

/**
 * Indicative measurement uncertainty for a point-to-point distance:
 * each endpoint is uncertain by ~ (noise + spacing/2); combined in quadrature.
 * This is a data-derived lower bound, NOT a calibrated accuracy statement.
 */
export function pointToPointUncertainty(metrics) {
  const e = (metrics.noiseMedian || 0) + (metrics.spacingMedian || 0) / 2;
  return Math.SQRT2 * e;
}
