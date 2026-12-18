// SYNTHETIC validation datasets with known ground truth.
// These are used ONLY for algorithm validation, tests and the in-app
// "Validation Lab". They are labelled synthetic everywhere they appear and are
// never presented as LiDAR captures.
import { makeCloud } from './pointcloud.js';
import { rng, gaussian } from './linalg.js';

/**
 * Cylindrical shell (vessel/tank/pipe) with noise, outliers and partial coverage.
 * axis: 'y' (vertical in ARKit frame) | 'x' (horizontal).
 */
export function syntheticCylinder({ radius = 1.2, length = 4, axis = 'y', n = 40000, noise = 0.002, outliers = 0.01, arcDeg = 360, seed = 42, dent = null, center = [0, 0, 0] } = {}) {
  const r = rng(seed);
  const pos = new Float32Array(n * 3);
  const arc = (arcDeg * Math.PI) / 180;
  for (let i = 0; i < n; i++) {
    let x, y, z;
    if (r() < outliers) {
      x = (r() - 0.5) * radius * 4; y = (r() - 0.5) * length * 1.5; z = (r() - 0.5) * radius * 4;
    } else {
      const th = r() * arc, h = (r() - 0.5) * length;
      let rr = radius + gaussian(r) * noise;
      if (dent) {
        // Gaussian dent of depth `dent.depth` centred at angle dent.theta, height dent.h
        const dTh = Math.atan2(Math.sin(th - dent.theta), Math.cos(th - dent.theta)) * radius;
        const dH = h - dent.h;
        rr -= dent.depth * Math.exp(-(dTh * dTh + dH * dH) / (2 * dent.sigma * dent.sigma));
      }
      x = rr * Math.cos(th); y = h; z = rr * Math.sin(th);
    }
    if (axis === 'x') [x, y] = [y, x];
    pos[i * 3] = x + center[0]; pos[i * 3 + 1] = y + center[1]; pos[i * 3 + 2] = z + center[2];
  }
  return makeCloud({ positions: pos, meta: { units: 'm', unitsConfirmed: false, upAxis: 'y', source: 'synthetic', synthetic: true, groundTruth: { radius, length, axis } } });
}

/** Box-like structure: floor plane + two walls. */
export function syntheticRoom({ size = [6, 3, 5], n = 30000, noise = 0.003, seed = 9 } = {}) {
  const r = rng(seed);
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const s = r();
    let p;
    if (s < 0.5) p = [r() * size[0], 0, r() * size[2]];
    else if (s < 0.75) p = [r() * size[0], r() * size[1], 0];
    else p = [0, r() * size[1], r() * size[2]];
    pos.set([p[0] + gaussian(r) * noise, p[1] + gaussian(r) * noise, p[2] + gaussian(r) * noise], i * 3);
  }
  return makeCloud({ positions: pos, meta: { units: 'm', upAxis: 'y', source: 'synthetic', synthetic: true } });
}

/** Apply a known rigid motion (for registration tests). */
export function rigidlyMove(cloud, { angleDeg = 10, axis = [0, 1, 0], t = [0.3, -0.1, 0.2] } = {}) {
  const a = (angleDeg * Math.PI) / 180;
  const l = Math.hypot(...axis);
  const [ux, uy, uz] = axis.map((v) => v / l);
  const c = Math.cos(a), s = Math.sin(a), C = 1 - c;
  const R = [c + ux * ux * C, ux * uy * C - uz * s, ux * uz * C + uy * s, uy * ux * C + uz * s, c + uy * uy * C, uy * uz * C - ux * s, uz * ux * C - uy * s, uz * uy * C + ux * s, c + uz * uz * C];
  const p = cloud.positions, out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    out[i] = R[0] * p[i] + R[1] * p[i + 1] + R[2] * p[i + 2] + t[0];
    out[i + 1] = R[3] * p[i] + R[4] * p[i + 1] + R[5] * p[i + 2] + t[1];
    out[i + 2] = R[6] * p[i] + R[7] * p[i + 1] + R[8] * p[i + 2] + t[2];
  }
  return { cloud: makeCloud({ positions: out, meta: { ...cloud.meta } }), R, t };
}

/** Vertical vessel with a horizontal nozzle standing on a floor slab: asymmetric, so all 6 DOF are observable. */
export function syntheticVesselAssembly({ n = 40000, noise = 0.002, seed = 31, dent = null } = {}) {
  const shell = syntheticCylinder({ radius: 1.0, length: 3, n: Math.round(n * 0.6), noise, outliers: 0, seed, dent, center: [0, 1.5, 0] });
  const nozzle = syntheticCylinder({ radius: 0.15, length: 0.8, axis: 'x', n: Math.round(n * 0.1), noise, outliers: 0, seed: seed + 1, center: [1.3, 2.2, 0] });
  const r = rng(seed + 2);
  const nf = n - shell.count - nozzle.count;
  const floor = new Float32Array(nf * 3);
  for (let i = 0; i < nf; i++) floor.set([(r() - 0.5) * 4, gaussian(r) * noise, (r() - 0.3) * 3], i * 3);
  const pos = new Float32Array((shell.count + nozzle.count + nf) * 3);
  pos.set(shell.positions, 0); pos.set(nozzle.positions, shell.positions.length); pos.set(floor, shell.positions.length + nozzle.positions.length);
  return makeCloud({ positions: pos, meta: { units: 'm', upAxis: 'y', source: 'synthetic', synthetic: true, groundTruth: { shellDiameter: 2.0, nozzleDiameter: 0.3 } } });
}
