// RealityTwin Core — small, dependency-free linear algebra.
// Matrices are row-major flat arrays. 4x4 transforms act on column vectors.
// STATUS: production-candidate (unit tested in tests/unit/linalg.test.mjs)

export const identity4 = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function mul4(a, b) {
  const r = new Array(16).fill(0);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[i * 4 + k] * b[k * 4 + j];
      r[i * 4 + j] = s;
    }
  return r;
}

export function applyTransform(m, x, y, z) {
  return [
    m[0] * x + m[1] * y + m[2] * z + m[3],
    m[4] * x + m[5] * y + m[6] * z + m[7],
    m[8] * x + m[9] * y + m[10] * z + m[11],
  ];
}

/** Apply a 4x4 rigid transform to a packed xyz Float32Array, returning a new array. */
export function transformPositions(m, pos) {
  const out = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    out[i] = m[0] * x + m[1] * y + m[2] * z + m[3];
    out[i + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
    out[i + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
  }
  return out;
}

export function rotationFromQuaternion(w, x, y, z) {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ];
}

export function rigid(R3, t) {
  return [R3[0], R3[1], R3[2], t[0], R3[3], R3[4], R3[5], t[1], R3[6], R3[7], R3[8], t[2], 0, 0, 0, 1];
}

/** Rotation angle (degrees) of the 3x3 part of a rigid 4x4 transform. */
export function rotationAngleDeg(m) {
  const tr = m[0] + m[5] + m[10];
  return (Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) * 180) / Math.PI;
}

/**
 * Cyclic Jacobi eigen-decomposition for small symmetric matrices (n<=6).
 * a: flat n*n row-major. Returns { values, vectors } with vectors[k] the k-th
 * eigenvector, sorted by ascending eigenvalue.
 */
export function eigenSymmetric(a, n) {
  const A = a.slice();
  const V = new Array(n * n).fill(0);
  for (let i = 0; i < n; i++) V[i * n + i] = 1;
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += A[p * n + q] ** 2;
    if (off < 1e-22) break;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        const apq = A[p * n + q];
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (A[q * n + q] - A[p * n + p]) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = A[k * n + p], akq = A[k * n + q];
          A[k * n + p] = c * akp - s * akq;
          A[k * n + q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = A[p * n + k], aqk = A[q * n + k];
          A[p * n + k] = c * apk - s * aqk;
          A[q * n + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = V[k * n + p], vkq = V[k * n + q];
          V[k * n + p] = c * vkp - s * vkq;
          V[k * n + q] = s * vkp + c * vkq;
        }
      }
  }
  const order = [...Array(n).keys()].sort((i, j) => A[i * n + i] - A[j * n + j]);
  return {
    values: order.map((i) => A[i * n + i]),
    vectors: order.map((i) => Array.from({ length: n }, (_, k) => V[k * n + i])),
  };
}

/** Mean and 3x3 covariance of selected points (indices optional). */
export function covariance(pos, indices) {
  const n = indices ? indices.length : pos.length / 3;
  let mx = 0, my = 0, mz = 0;
  for (let k = 0; k < n; k++) {
    const i = (indices ? indices[k] : k) * 3;
    mx += pos[i]; my += pos[i + 1]; mz += pos[i + 2];
  }
  mx /= n; my /= n; mz /= n;
  const c = new Array(9).fill(0);
  for (let k = 0; k < n; k++) {
    const i = (indices ? indices[k] : k) * 3;
    const dx = pos[i] - mx, dy = pos[i + 1] - my, dz = pos[i + 2] - mz;
    c[0] += dx * dx; c[1] += dx * dy; c[2] += dx * dz;
    c[4] += dy * dy; c[5] += dy * dz; c[8] += dz * dz;
  }
  c[3] = c[1]; c[6] = c[2]; c[7] = c[5];
  for (let i = 0; i < 9; i++) c[i] /= Math.max(1, n);
  return { mean: [mx, my, mz], cov: c };
}

export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const norm = (a) => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a) => { const l = norm(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Deterministic PRNG (mulberry32) so RANSAC / tests are reproducible. */
export function rng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal sample from a uniform PRNG (Box–Muller). */
export function gaussian(rand) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** Solve n x n linear system by Gaussian elimination with partial pivoting. Returns null if singular. */
export function gauss(M, b, n) {
  const A = M.slice(), x = b.slice();
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r * n + c]) > Math.abs(A[piv * n + c])) piv = r;
    if (Math.abs(A[piv * n + c]) < 1e-15) return null;
    for (let k = 0; k < n; k++) [A[c * n + k], A[piv * n + k]] = [A[piv * n + k], A[c * n + k]];
    [x[c], x[piv]] = [x[piv], x[c]];
    for (let r = 0; r < n; r++) if (r !== c) {
      const f = A[r * n + c] / A[c * n + c];
      for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k];
      x[r] -= f * x[c];
    }
  }
  return x.map((v, i) => v / A[i * n + i]);
}
