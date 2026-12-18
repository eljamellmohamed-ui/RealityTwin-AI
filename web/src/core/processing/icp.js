// Rigid registration: point-to-point ICP with Horn's closed-form quaternion
// solution, trimmed correspondences, optional PCA/centroid pre-alignment.
// STATUS: production-candidate. Validated on synthetic transforms; like all ICP
// it needs a reasonable initial overlap — the result reports RMSE and overlap
// so poor convergence is visible, never hidden.
import { KDTree } from '../kdtree.js';
import { eigenSymmetric, rotationFromQuaternion, rigid, mul4, identity4, transformPositions, rotationAngleDeg, gauss } from '../linalg.js';

/** Best rigid transform mapping src[i] -> dst[i] (Horn 1987). Arrays of [x,y,z]. */
export function hornTransform(src, dst) {
  const n = src.length;
  const cs = [0, 0, 0], cd = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) { cs[a] += src[i][a]; cd[a] += dst[i][a]; }
  for (let a = 0; a < 3; a++) { cs[a] /= n; cd[a] /= n; }
  const S = new Array(9).fill(0);
  for (let i = 0; i < n; i++) {
    const p = [src[i][0] - cs[0], src[i][1] - cs[1], src[i][2] - cs[2]];
    const q = [dst[i][0] - cd[0], dst[i][1] - cd[1], dst[i][2] - cd[2]];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) S[r * 3 + c] += p[r] * q[c];
  }
  const [Sxx, Sxy, Sxz, Syx, Syy, Syz, Szx, Szy, Szz] = S;
  const N = [
    Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx,
    Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz,
    Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy,
    Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz,
  ];
  const e = eigenSymmetric(N, 4);
  const [w, x, y, z] = e.vectors[3];
  const R = rotationFromQuaternion(w, x, y, z);
  const t = [
    cd[0] - (R[0] * cs[0] + R[1] * cs[1] + R[2] * cs[2]),
    cd[1] - (R[3] * cs[0] + R[4] * cs[1] + R[5] * cs[2]),
    cd[2] - (R[6] * cs[0] + R[7] * cs[1] + R[8] * cs[2]),
  ];
  return rigid(R, t);
}

/**
 * One linearised point-to-plane step (Low 2004): minimise sum(((R p + t) - q) . n)^2
 * with small-angle R. Returns a proper rigid 4x4 (rotation re-orthonormalised via Rodrigues).
 */
export function pointToPlaneStep(pairs) {
  const A = new Array(36).fill(0), b = new Array(6).fill(0);
  for (const { p, q, n } of pairs) {
    const c = [p[1] * n[2] - p[2] * n[1], p[2] * n[0] - p[0] * n[2], p[0] * n[1] - p[1] * n[0]];
    const row = [c[0], c[1], c[2], n[0], n[1], n[2]];
    const r = (q[0] - p[0]) * n[0] + (q[1] - p[1]) * n[1] + (q[2] - p[2]) * n[2];
    for (let i = 0; i < 6; i++) { b[i] += row[i] * r; for (let j = 0; j < 6; j++) A[i * 6 + j] += row[i] * row[j]; }
  }
  for (let i = 0; i < 6; i++) A[i * 7] += 1e-12; // tiny ridge for degenerate (symmetric) geometry
  const x = gauss(A, b, 6);
  if (!x) return null;
  const th = Math.hypot(x[0], x[1], x[2]);
  let R = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (th > 1e-15) {
    const [ux, uy, uz] = [x[0] / th, x[1] / th, x[2] / th];
    const c = Math.cos(th), s = Math.sin(th), C = 1 - c;
    R = [c + ux * ux * C, ux * uy * C - uz * s, ux * uz * C + uy * s, uy * ux * C + uz * s, c + uy * uy * C, uy * uz * C - ux * s, uz * ux * C - uy * s, uz * uy * C + ux * s, c + uz * uz * C];
  }
  return rigid(R, [x[3], x[4], x[5]]);
}

/**
 * ICP aligning `source` onto `target` (both Float32Array xyz).
 * options: maxIterations, tolerance (RMSE change), trim (fraction of best pairs kept),
 * maxCorrespondence (absolute distance gate), sample (max source points used),
 * initial (4x4) or prealign:'centroid', targetNormals (enables point-to-plane, much faster
 * convergence on smooth industrial surfaces such as shells and pipes).
 * Returns { transform, rmse, overlap, iterations, converged, history }.
 */
export function icp(source, target, opts = {}) {
  const { maxIterations = 60, tolerance = 1e-7, trim = 0.9, maxCorrespondence = Infinity, sample = 5000, prealign = 'centroid', targetTree = null, targetNormals = null } = opts;
  const tree = targetTree || new KDTree(target);
  const ns = source.length / 3;
  const step = Math.max(1, Math.floor(ns / sample));
  const src = [];
  for (let i = 0; i < ns; i += step) src.push(i);

  let T = opts.initial ? opts.initial.slice() : identity4();
  if (!opts.initial && prealign === 'centroid') {
    const c = (arr) => { const s = [0, 0, 0]; for (let i = 0; i < arr.length; i += 3) { s[0] += arr[i]; s[1] += arr[i + 1]; s[2] += arr[i + 2]; } return s.map((v) => v / (arr.length / 3)); };
    const cs = c(source), ct = c(target);
    T = [1, 0, 0, ct[0] - cs[0], 0, 1, 0, ct[1] - cs[1], 0, 0, 1, ct[2] - cs[2], 0, 0, 0, 1];
  }
  const history = [];
  let lastPairs = [];
  let prev = Infinity, rmse = Infinity, overlap = 0, converged = false, it = 0;
  for (; it < maxIterations; it++) {
    const pairs = [];
    for (const i of src) {
      const x = source[i * 3], y = source[i * 3 + 1], z = source[i * 3 + 2];
      const p = [T[0] * x + T[1] * y + T[2] * z + T[3], T[4] * x + T[5] * y + T[6] * z + T[7], T[8] * x + T[9] * y + T[10] * z + T[11]];
      const nn = tree.nearest(p[0], p[1], p[2]);
      if (nn.index < 0 || nn.dist2 > maxCorrespondence * maxCorrespondence) continue;
      const j = nn.index * 3;
      pairs.push({ p, q: [target[j], target[j + 1], target[j + 2]], d2: nn.dist2, n: targetNormals ? [targetNormals[j], targetNormals[j + 1], targetNormals[j + 2]] : null });
    }
    if (pairs.length < 6) break;
    pairs.sort((a, b) => a.d2 - b.d2);
    const kept = pairs.slice(0, Math.max(6, Math.floor(pairs.length * trim)));
    lastPairs = kept;
    // With normals, report the point-to-plane residual: nearest-point distance is
    // dominated by sampling density (≈ spacing/2) and says little about alignment.
    rmse = Math.sqrt(kept.reduce((s, k) => s + (k.n ? ((k.p[0] - k.q[0]) * k.n[0] + (k.p[1] - k.q[1]) * k.n[1] + (k.p[2] - k.q[2]) * k.n[2]) ** 2 : k.d2), 0) / kept.length);
    overlap = kept.length / src.length;
    history.push(rmse);
    if (Math.abs(prev - rmse) < tolerance) { converged = true; break; }
    prev = rmse;
    const dT = targetNormals ? pointToPlaneStep(kept) : hornTransform(kept.map((k) => k.p), kept.map((k) => k.q));
    if (!dT) break;
    T = mul4(dT, T);
  }
  // Observability: eigen-analysis of the point-to-plane normal matrix. Symmetric
  // geometry (cylinders about their axis, planes, long pipes) leaves some motions
  // unconstrained; registration along them is arbitrary and must be flagged.
  let conditioning = null;
  if (targetNormals && lastPairs.length) conditioning = observability(lastPairs);
  // Final full evaluation on all sampled points (untrimmed) for honest reporting.
  const moved = transformPositions(T, source);
  let all = 0, within = 0, cnt = 0;
  const gate = Number.isFinite(maxCorrespondence) ? maxCorrespondence : 3 * (rmse || 0);
  for (const i of src) {
    const nn = tree.nearest(moved[i * 3], moved[i * 3 + 1], moved[i * 3 + 2]);
    all += nn.dist2; cnt++;
    if (Math.sqrt(nn.dist2) <= gate) within++;
  }
  return {
    transform: T, rmse, rmseKind: targetNormals ? 'point-to-plane residual' : 'nearest-point distance', fullRmse: Math.sqrt(all / Math.max(1, cnt)), overlap: within / Math.max(1, cnt),
    iterations: it + 1, converged, history, method: targetNormals ? 'point-to-plane' : 'point-to-point',
    rotationDeg: rotationAngleDeg(T), translation: [T[3], T[7], T[11]],
    conditioning, degenerate: !!(conditioning && conditioning.degenerate), weaklyConstrained: !!(conditioning && conditioning.weak),
  };
}

/**
 * Ratio of smallest to largest eigenvalue for the rotational and translational
 * blocks of the point-to-plane system (rotation block scaled by RMS lever arm).
 * ratio < 0.01 => motion along the weakest eigenvector is effectively unobservable;
 * ratio < 0.05 => weakly constrained (validated case: a vessel whose only
 * rotational cue is a nozzle that a tight correspondence gate excluded gave 0.03
 * and converged 8° wrong with a low residual). Both are surfaced to the user.
 */
export function observability(pairs) {
  const cen = [0, 0, 0];
  for (const { q } of pairs) for (let a = 0; a < 3; a++) cen[a] += q[a] / pairs.length;
  let lever2 = 0;
  const Rb = new Array(9).fill(0), Tb = new Array(9).fill(0);
  for (const { q, n } of pairs) {
    const p = [q[0] - cen[0], q[1] - cen[1], q[2] - cen[2]];
    lever2 += (p[0] ** 2 + p[1] ** 2 + p[2] ** 2) / pairs.length;
    const c = [p[1] * n[2] - p[2] * n[1], p[2] * n[0] - p[0] * n[2], p[0] * n[1] - p[1] * n[0]];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { Rb[i * 3 + j] += c[i] * c[j]; Tb[i * 3 + j] += n[i] * n[j]; }
  }
  const er = eigenSymmetric(Rb.map((v) => v / Math.max(lever2, 1e-12)), 3), et = eigenSymmetric(Tb, 3);
  const rotRatio = er.values[0] / Math.max(er.values[2], 1e-30);
  const transRatio = et.values[0] / Math.max(et.values[2], 1e-30);
  return {
    rotationRatio: rotRatio, translationRatio: transRatio,
    weakRotationAxis: rotRatio < 0.01 ? er.vectors[0] : null,
    weakTranslationAxis: transRatio < 0.01 ? et.vectors[0] : null,
    degenerate: rotRatio < 0.01 || transRatio < 0.01,
    weak: rotRatio < 0.05 || transRatio < 0.05,
  };
}
