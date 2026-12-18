// RANSAC primitive fitting with least-squares refinement.
//  - Plane: 3-point hypothesis, PCA refit on inliers.
//  - Cylinder: 2 points + normals hypothesis (axis = n1 x n2), refined by
//    (a) axis = smallest-eigenvalue direction of inlier normals,
//    (b) algebraic (Kåsa) circle fit in the plane perpendicular to the axis.
//  - Sphere: 4-point algebraic hypothesis, algebraic LS refit.
// Every result reports inlier ratio and RMS residual so the UI can show
// confidence rather than a bare number.
// STATUS: production-candidate (validated on synthetic primitives with noise
// and outliers; accuracy on real LiDAR data must be validated per device).
import { covariance, eigenSymmetric, cross, dot, normalize, sub, rng, norm, gauss } from '../linalg.js';

function sampleDistinct(rand, n, k) {
  const s = new Set();
  while (s.size < k) s.add(Math.floor(rand() * n));
  return [...s];
}

function adaptiveIterations(inlierRatio, sampleSize, confidence = 0.99, cap = 5000) {
  const w = Math.max(1e-6, Math.min(1 - 1e-9, inlierRatio));
  return Math.min(cap, Math.ceil(Math.log(1 - confidence) / Math.log(1 - w ** sampleSize)));
}

export function fitPlane(positions, { threshold, maxIterations = 2000, seed = 1, indices = null } = {}) {
  const idx = indices || [...Array(positions.length / 3).keys()];
  const n = idx.length;
  if (n < 3) return null;
  const rand = rng(seed);
  const P = (i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  let best = null, bestCount = 0, iters = maxIterations;
  for (let it = 0; it < iters; it++) {
    const [a, b, c] = sampleDistinct(rand, n, 3).map((k) => P(idx[k]));
    const nrm = cross(sub(b, a), sub(c, a));
    if (norm(nrm) < 1e-12) continue;
    const u = normalize(nrm), d = -dot(u, a);
    let cnt = 0;
    for (const i of idx) if (Math.abs(u[0] * positions[i * 3] + u[1] * positions[i * 3 + 1] + u[2] * positions[i * 3 + 2] + d) < threshold) cnt++;
    if (cnt > bestCount) { bestCount = cnt; best = { normal: u, d }; iters = Math.min(iters, adaptiveIterations(cnt / n, 3)); }
  }
  if (!best) return null;
  let inliers = idx.filter((i) => Math.abs(dot(best.normal, P(i)) + best.d) < threshold);
  const { mean, cov } = covariance(positions, inliers);
  const normal = eigenSymmetric(cov, 3).vectors[0];
  const d = -dot(normal, mean);
  inliers = idx.filter((i) => Math.abs(dot(normal, P(i)) + d) < threshold);
  let ss = 0;
  for (const i of inliers) ss += (dot(normal, P(i)) + d) ** 2;
  return { type: 'plane', normal, d, centroid: mean, inliers, inlierRatio: inliers.length / n, rms: Math.sqrt(ss / Math.max(1, inliers.length)) };
}

/** Kåsa algebraic circle fit on 2D points [[u,v],...]. */
export function fitCircle2D(pts) {
  // Solve min sum (u^2+v^2 + D u + E v + F)^2
  let suu = 0, suv = 0, svv = 0, su = 0, sv = 0, n = pts.length, suz = 0, svz = 0, sz = 0;
  for (const [u, v] of pts) {
    const z = u * u + v * v;
    suu += u * u; suv += u * v; svv += v * v; su += u; sv += v;
    suz += u * z; svz += v * z; sz += z;
  }
  // Normal equations: [suu suv su; suv svv sv; su sv n] [D E F]^T = -[suz svz sz]
  const A = [suu, suv, su, suv, svv, sv, su, sv, n];
  const bvec = [-suz, -svz, -sz];
  const sol = solve3(A, bvec);
  if (!sol) return null;
  const [D, E, F] = sol;
  const cu = -D / 2, cv = -E / 2;
  const r2 = cu * cu + cv * cv - F;
  if (!(r2 > 0)) return null;
  return { cu, cv, r: Math.sqrt(r2) };
}

function solve3(A, b) {
  const det = (m) => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
  const D = det(A);
  if (Math.abs(D) < 1e-18) return null;
  const col = (k) => A.map((v, i) => (i % 3 === k ? b[Math.floor(i / 3)] : v));
  return [det(col(0)) / D, det(col(1)) / D, det(col(2)) / D];
}

function perpBasis(a) {
  const t = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize(cross(a, t));
  return [u, cross(a, u)];
}

function cylinderResidual(p, c, a, r) {
  const d = sub(p, c);
  const along = dot(d, a);
  const radial = norm([d[0] - along * a[0], d[1] - along * a[1], d[2] - along * a[2]]);
  return radial - r;
}

/**
 * Cylinder RANSAC. Requires normals (estimateNormals). Returns axis (unit),
 * point on axis, radius, length (extent along axis of inliers), angularCoverage
 * (fraction of 10° sectors that contain inliers — a direct completeness metric).
 */
export function fitCylinder(positions, normals, { threshold, maxIterations = 3000, seed = 3, minRadius = 0, maxRadius = Infinity, normalAngleDeg = 25 } = {}) {
  const n = positions.length / 3;
  if (n < 10) return null;
  const rand = rng(seed);
  const P = (i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  const N = (i) => [normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]];
  const cosTol = Math.cos((normalAngleDeg * Math.PI) / 180);
  const evalModel = (c, a, r, collect) => {
    let cnt = 0; const ins = collect ? [] : null;
    for (let i = 0; i < n; i++) {
      const p = P(i);
      if (Math.abs(cylinderResidual(p, c, a, r)) >= threshold) continue;
      // normal should be perpendicular to axis
      const nn = N(i);
      if (Math.abs(dot(nn, a)) > Math.sqrt(1 - cosTol * cosTol) + 0.05) continue;
      cnt++; if (ins) ins.push(i);
    }
    return collect ? ins : cnt;
  };
  let best = null, bestCount = 0, iters = maxIterations;
  for (let it = 0; it < iters; it++) {
    const [i1, i2] = sampleDistinct(rand, n, 2);
    const n1 = N(i1), n2 = N(i2);
    const ax = cross(n1, n2);
    if (norm(ax) < 0.05) continue;
    const a = normalize(ax);
    const [u, v] = perpBasis(a);
    const p1 = P(i1), p2 = P(i2);
    // Project into plane ⟂ a; intersect lines p1 + t n1', p2 + s n2'.
    const q1 = [dot(p1, u), dot(p1, v)], q2 = [dot(p2, u), dot(p2, v)];
    const m1 = [dot(n1, u), dot(n1, v)], m2 = [dot(n2, u), dot(n2, v)];
    const den = m1[0] * m2[1] - m1[1] * m2[0];
    if (Math.abs(den) < 1e-9) continue;
    const t = ((q2[0] - q1[0]) * m2[1] - (q2[1] - q1[1]) * m2[0]) / den;
    const cu = q1[0] + t * m1[0], cv = q1[1] + t * m1[1];
    const r = Math.hypot(q1[0] - cu, q1[1] - cv);
    if (!(r > minRadius && r < maxRadius)) continue;
    const c = [u[0] * cu + v[0] * cv, u[1] * cu + v[1] * cv, u[2] * cu + v[2] * cv];
    const cnt = evalModel(c, a, r, false);
    if (cnt > bestCount) { bestCount = cnt; best = { c, a, r }; iters = Math.min(iters, adaptiveIterations(cnt / n, 2)); }
  }
  if (!best || bestCount < 10) return null;
  // Refinement (2 rounds)
  let { c, a, r } = best;
  let inliers = evalModel(c, a, r, true);
  for (let round = 0; round < 3; round++) {
    // axis from inlier normals: direction with least normal variance
    const nn = new Float32Array(inliers.length * 3);
    inliers.forEach((i, k) => { nn[k * 3] = normals[i * 3]; nn[k * 3 + 1] = normals[i * 3 + 1]; nn[k * 3 + 2] = normals[i * 3 + 2]; });
    // second-moment (not centred) of normals
    const M = new Array(9).fill(0);
    for (let k = 0; k < inliers.length; k++) for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) M[x * 3 + y] += nn[k * 3 + x] * nn[k * 3 + y];
    let na = eigenSymmetric(M, 3).vectors[0];
    if (dot(na, a) < 0) na = na.map((x) => -x);
    a = normalize(na);
    const [u, v] = perpBasis(a);
    const circ = fitCircle2D(inliers.map((i) => { const p = P(i); return [dot(p, u), dot(p, v)]; }));
    if (!circ) break;
    r = circ.r;
    c = [u[0] * circ.cu + v[0] * circ.cv, u[1] * circ.cu + v[1] * circ.cv, u[2] * circ.cu + v[2] * circ.cv];
    inliers = evalModel(c, a, r, true);
  }
  // Extent along axis, residuals, angular coverage
  let tmin = Infinity, tmax = -Infinity, ss = 0;
  const [u, v] = perpBasis(a);
  const sectors = new Uint8Array(36);
  for (const i of inliers) {
    const p = P(i);
    const d = sub(p, c);
    const t = dot(d, a);
    if (t < tmin) tmin = t;
    if (t > tmax) tmax = t;
    ss += cylinderResidual(p, c, a, r) ** 2;
    const ang = Math.atan2(dot(d, v), dot(d, u));
    sectors[Math.floor(((ang + Math.PI) / (2 * Math.PI)) * 36) % 36] = 1;
  }
  const covered = sectors.reduce((s, x) => s + x, 0) / 36;
  const centre = [c[0] + a[0] * (tmin + tmax) / 2, c[1] + a[1] * (tmin + tmax) / 2, c[2] + a[2] * (tmin + tmax) / 2];
  return {
    type: 'cylinder', axis: a, center: centre, radius: r, diameter: 2 * r, length: tmax - tmin,
    inliers, inlierRatio: inliers.length / n, rms: Math.sqrt(ss / Math.max(1, inliers.length)),
    angularCoverage: covered,
  };
}

/** Sphere RANSAC (algebraic). */
export function fitSphere(positions, { threshold, maxIterations = 2000, seed = 5 } = {}) {
  const n = positions.length / 3;
  if (n < 4) return null;
  const rand = rng(seed);
  const P = (i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  const lsq = (ids) => {
    // x^2+y^2+z^2 + Dx + Ey + Fz + G = 0  -> 4x4 normal equations
    const M = new Array(16).fill(0), b = [0, 0, 0, 0];
    for (const i of ids) {
      const [x, y, z] = P(i); const row = [x, y, z, 1]; const w = -(x * x + y * y + z * z);
      for (let r = 0; r < 4; r++) { b[r] += row[r] * w; for (let s = 0; s < 4; s++) M[r * 4 + s] += row[r] * row[s]; }
    }
    const sol = gauss(M, b, 4);
    if (!sol) return null;
    const c = [-sol[0] / 2, -sol[1] / 2, -sol[2] / 2];
    const r2 = dot(c, c) - sol[3];
    return r2 > 0 ? { c, r: Math.sqrt(r2) } : null;
  };
  let best = null, bestCount = 0, iters = maxIterations;
  for (let it = 0; it < iters; it++) {
    const m = lsq(sampleDistinct(rand, n, 4));
    if (!m) continue;
    let cnt = 0;
    for (let i = 0; i < n; i++) if (Math.abs(norm(sub(P(i), m.c)) - m.r) < threshold) cnt++;
    if (cnt > bestCount) { bestCount = cnt; best = m; iters = Math.min(iters, adaptiveIterations(cnt / n, 4)); }
  }
  if (!best) return null;
  let inliers = [];
  for (let i = 0; i < n; i++) if (Math.abs(norm(sub(P(i), best.c)) - best.r) < threshold) inliers.push(i);
  const ref = lsq(inliers) || best;
  inliers = [];
  let ss = 0;
  for (let i = 0; i < n; i++) { const e = norm(sub(P(i), ref.c)) - ref.r; if (Math.abs(e) < threshold) { inliers.push(i); ss += e * e; } }
  return { type: 'sphere', center: ref.c, radius: ref.r, inliers, inlierRatio: inliers.length / n, rms: Math.sqrt(ss / Math.max(1, inliers.length)) };
}

/** Sequential plane extraction (e.g. floor, walls, steel faces). */
export function extractPlanes(positions, { threshold, maxPlanes = 5, minRatio = 0.05, seed = 11 } = {}) {
  let remaining = [...Array(positions.length / 3).keys()];
  const total = remaining.length;
  const planes = [];
  for (let k = 0; k < maxPlanes && remaining.length > 50; k++) {
    const pl = fitPlane(positions, { threshold, indices: remaining, seed: seed + k });
    if (!pl || pl.inliers.length / total < minRatio) break;
    planes.push({ ...pl, inlierRatio: pl.inliers.length / total });
    const s = new Set(pl.inliers);
    remaining = remaining.filter((i) => !s.has(i));
  }
  return { planes, unexplainedRatio: remaining.length / total };
}
