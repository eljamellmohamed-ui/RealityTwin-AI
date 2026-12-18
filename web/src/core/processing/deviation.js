// Cloud-to-cloud deviation (scan vs reference, or scan vs earlier scan).
// Unsigned nearest-neighbour distance; signed when reference normals exist
// (positive = outward along reference normal, e.g. bulge; negative = dent/loss).
// Also computes reference COVERAGE: share of reference points with a scan point
// within the coverage gate — a measurable completeness metric.
// STATUS: production-candidate. Assumes both clouds are registered (run ICP first)
// and in the same units; the caller must surface alignment RMSE alongside results.
import { KDTree } from '../kdtree.js';

export function cloudDeviation(test, reference, { referenceNormals = null, tolerance = null, bins = 24, coverageGate = null, referenceTree = null } = {}) {
  const tree = referenceTree || new KDTree(reference);
  const n = test.length / 3;
  const d = new Float32Array(n);
  let sum = 0, sum2 = 0, max = 0, within = 0;
  for (let i = 0; i < n; i++) {
    const x = test[i * 3], y = test[i * 3 + 1], z = test[i * 3 + 2];
    const nn = tree.nearest(x, y, z);
    let v = Math.sqrt(nn.dist2);
    if (referenceNormals) {
      const j = nn.index * 3;
      const s = (x - reference[j]) * referenceNormals[j] + (y - reference[j + 1]) * referenceNormals[j + 1] + (z - reference[j + 2]) * referenceNormals[j + 2];
      v = s; // point-to-plane signed distance (better than |p-q| for dense refs)
    }
    d[i] = v;
    const a = Math.abs(v);
    sum += v; sum2 += v * v; if (a > max) max = a;
    if (tolerance != null && a <= tolerance) within++;
  }
  const abs = Array.from(d, Math.abs).sort((a, b) => a - b);
  const q = (p) => abs[Math.min(abs.length - 1, Math.floor(p * abs.length))];
  const lo = referenceNormals ? -q(0.99) : 0, hi = q(0.99) || 1e-9;
  const hist = new Array(bins).fill(0);
  for (const v of d) { const b = Math.floor(((v - lo) / (hi - lo || 1)) * bins); hist[Math.max(0, Math.min(bins - 1, b))]++; }
  let coverage = null;
  if (coverageGate) {
    const tt = new KDTree(test);
    let hit = 0;
    const m = reference.length / 3;
    const step = Math.max(1, Math.floor(m / 20000));
    let tot = 0;
    for (let i = 0; i < m; i += step) { tot++; if (Math.sqrt(tt.nearest(reference[i * 3], reference[i * 3 + 1], reference[i * 3 + 2]).dist2) <= coverageGate) hit++; }
    coverage = hit / tot;
  }
  return {
    distances: d, signed: !!referenceNormals,
    mean: sum / n, rms: Math.sqrt(sum2 / n), std: Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2)),
    maxAbs: max, p50: q(0.5), p95: q(0.95), p99: q(0.99),
    withinTolerance: tolerance != null ? within / n : null, tolerance,
    histogram: { bins: hist, min: lo, max: hi }, coverage, coverageGate,
  };
}

/** Group points exceeding a threshold into spatial clusters (anomaly regions). */
export function anomalyClusters(positions, distances, { threshold, linkDistance, minPoints = 20 }) {
  const idx = [];
  for (let i = 0; i < distances.length; i++) if (Math.abs(distances[i]) > threshold) idx.push(i);
  if (!idx.length) return [];
  const sub = new Float32Array(idx.length * 3);
  idx.forEach((i, k) => { sub[k * 3] = positions[i * 3]; sub[k * 3 + 1] = positions[i * 3 + 1]; sub[k * 3 + 2] = positions[i * 3 + 2]; });
  const tree = new KDTree(sub);
  const label = new Int32Array(idx.length).fill(-1);
  const clusters = [];
  for (let s = 0; s < idx.length; s++) {
    if (label[s] >= 0) continue;
    const members = [s]; label[s] = clusters.length;
    for (let h = 0; h < members.length; h++) {
      const m = members[h];
      for (const nb of tree.radius(sub[m * 3], sub[m * 3 + 1], sub[m * 3 + 2], linkDistance))
        if (label[nb] < 0) { label[nb] = clusters.length; members.push(nb); }
    }
    clusters.push(members);
  }
  return clusters.filter((c) => c.length >= minPoints).map((c, id) => {
    const cen = [0, 0, 0]; let peak = 0, signedPeak = 0;
    for (const k of c) {
      for (let a = 0; a < 3; a++) cen[a] += sub[k * 3 + a];
      const v = distances[idx[k]];
      if (Math.abs(v) > peak) { peak = Math.abs(v); signedPeak = v; }
    }
    return { id: id + 1, points: c.length, centroid: cen.map((v) => v / c.length), peakDeviation: signedPeak, pointIndices: c.map((k) => idx[k]) };
  }).sort((a, b) => Math.abs(b.peakDeviation) - Math.abs(a.peakDeviation));
}
