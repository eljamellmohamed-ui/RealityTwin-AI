// Asset-type SUGGESTION from geometry (+ optional tag-name hint).
// THIS IS NOT A TRAINED ML MODEL. It is a transparent rule-based scorer over
// measured geometric features (primitive fits, oriented bounding box, size).
// Every candidate carries its score, the evidence used, and requires human
// confirmation before it is written to the asset register.
// A Core ML / vision-model path is specified in docs/03_ARCHITECTURE.md §AI.
import { UNIT_TO_M } from '../pointcloud.js';

export const ASSET_TYPES = ['pump', 'vessel', 'tank', 'separator', 'pipe', 'valve', 'flange', 'motor', 'structural_steel', 'foundation', 'building', 'unknown'];

const TAG_HINTS = [
  [/^P[-_ ]?\d/i, 'pump'], [/^V[-_ ]?\d/i, 'vessel'], [/^T[-_ ]?\d/i, 'tank'], [/^S[-_ ]?\d/i, 'separator'],
  [/^(XV|HV|PV|FV|LV|MOV|V[A-Z]{1,2})[-_ ]?\d/i, 'valve'], [/^(M|PM|EM)[-_ ]?\d/i, 'motor'], [/^(L|PL|LN)[-_ ]?\d/i, 'pipe'],
];

export function tagHint(tag) {
  if (!tag) return null;
  for (const [re, type] of TAG_HINTS) if (re.test(tag.trim())) return type;
  return null;
}

/**
 * features: { obb:{extents}, cylinder?:{axis,diameter,length,inlierRatio,angularCoverage},
 *             planes?:{planes:[{normal,inlierRatio}], unexplainedRatio}, units, upAxisIndex }
 */
export function suggestAssetType(features, { tag = null } = {}) {
  const ev = [];
  const scores = Object.fromEntries(ASSET_TYPES.map((t) => [t, 0]));
  const toM = UNIT_TO_M[features.units] || null;
  const up = features.upAxisIndex ?? 1;
  const cyl = features.cylinder && features.cylinder.inlierRatio > 0.45 ? features.cylinder : null;
  const ext = features.obb?.extents || [0, 0, 0];
  const planeShare = (features.planes?.planes || []).reduce((s, p) => s + p.inlierRatio, 0);

  if (cyl) {
    const vertical = Math.abs(cyl.axis[up]) > 0.85;
    const horizontal = Math.abs(cyl.axis[up]) < 0.3;
    const slender = cyl.length / cyl.diameter;
    const D = toM ? cyl.diameter * toM : null;
    ev.push({ key: 'ev.cylinder', vars: { pct: Math.round(cyl.inlierRatio * 100), orient: vertical ? 'vertical' : horizontal ? 'horizontal' : 'inclined', ld: slender.toFixed(1) } });
    if (vertical) {
      if (D != null && D > 4) { scores.tank += 3; ev.push({ key: 'ev.largeD', vars: { d: D.toFixed(2) } }); }
      else if (slender > 1.5) { scores.vessel += 2.5; scores.tank += 1; scores.separator += 0.8; }
      else { scores.tank += 2; scores.vessel += 1; }
    } else if (horizontal) {
      if ((D != null && D < 0.75 && slender > 6) || (D == null && slender > 8)) { scores.pipe += 3; }
      else { scores.separator += 2.2; scores.vessel += 1.8; scores.tank += 0.6; }
    } else { scores.pipe += 1.5; }
  }
  if (!cyl && planeShare > 0.6) {
    const big = toM ? Math.max(...ext) * toM > 6 : false;
    ev.push({ key: 'ev.planar', vars: { pct: Math.round(planeShare * 100) } });
    if (big) { scores.building += 2.5; scores.structural_steel += 1; }
    else { scores.structural_steel += 1.5; scores.foundation += 1.5; }
  }
  if (!cyl && planeShare <= 0.6) {
    const compact = ext[0] > 0 && ext[2] / ext[0] > 0.3;
    if (compact) { scores.pump += 1.2; scores.motor += 1.0; scores.valve += 0.6; ev.push({ key: 'ev.compact', vars: {} }); }
  }
  const hint = tagHint(tag);
  if (hint) { scores[hint] += 1.5; ev.push({ key: 'ev.tag', vars: { tag, type: hint } }); }

  const entries = Object.entries(scores).filter(([t]) => t !== 'unknown');
  const total = entries.reduce((s, [, v]) => s + v, 0);
  if (total <= 0) return { candidates: [{ type: 'unknown', confidence: 0 }], evidence: ev, method: 'rule-based-geometry-v1', requiresConfirmation: true };
  // Confidence is a normalised score share, capped: rules cannot justify > 0.85.
  const candidates = entries
    .map(([type, v]) => ({ type, confidence: Math.min(0.85, v / (total + 1.5)) }))
    .filter((c) => c.confidence > 0.05)
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 3);
  return { candidates, evidence: ev, method: 'rule-based-geometry-v1', requiresConfirmation: true };
}
