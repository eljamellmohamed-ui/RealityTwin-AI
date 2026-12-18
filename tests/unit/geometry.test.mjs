// Geometry core tests against known ground truth.
import test from 'node:test';
import assert from 'node:assert/strict';
import { KDTree } from '../../web/src/core/kdtree.js';
import { eigenSymmetric, rng, mul4, rotationAngleDeg } from '../../web/src/core/linalg.js';
import { voxelDownsample, statisticalOutlierRemoval, estimateNormals, orientedBoundingBox, nnSpacing } from '../../web/src/core/processing/filters.js';
import { fitPlane, fitCylinder, fitSphere, fitCircle2D, extractPlanes } from '../../web/src/core/processing/ransac.js';
import { icp, hornTransform } from '../../web/src/core/processing/icp.js';
import { cloudDeviation } from '../../web/src/core/processing/deviation.js';
import { assessQuality } from '../../web/src/core/processing/quality.js';
import { analyzeScan, compareScans } from '../../web/src/core/processing/pipeline.js';
import { syntheticCylinder, syntheticRoom, rigidlyMove, syntheticVesselAssembly } from '../../web/src/core/synthetic.js';
import { makeCloud } from '../../web/src/core/pointcloud.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);

test('k-d tree nearest/knn/radius match brute force', () => {
  const r = rng(3);
  const n = 3000, pos = new Float32Array(n * 3).map(() => r() * 10);
  const t = new KDTree(pos);
  for (let q = 0; q < 50; q++) {
    const x = r() * 10, y = r() * 10, z = r() * 10;
    const d = [...Array(n).keys()].map((i) => [(pos[i * 3] - x) ** 2 + (pos[i * 3 + 1] - y) ** 2 + (pos[i * 3 + 2] - z) ** 2, i]).sort((a, b) => a[0] - b[0]);
    assert.equal(t.nearest(x, y, z).index, d[0][1]);
    assert.deepEqual(t.knn(x, y, z, 8).indices, d.slice(0, 8).map((e) => e[1]));
    const rad = t.radius(x, y, z, 1.5).sort((a, b) => a - b);
    assert.deepEqual(rad, d.filter((e) => e[0] <= 2.25).map((e) => e[1]).sort((a, b) => a - b));
  }
});

test('Jacobi eigen-decomposition reconstructs symmetric matrix', () => {
  const A = [4, 1, 2, 1, 3, 0.5, 2, 0.5, 5];
  const { values, vectors } = eigenSymmetric(A, 3);
  for (let k = 0; k < 3; k++) {
    const v = vectors[k];
    const Av = [0, 1, 2].map((i) => A[i * 3] * v[0] + A[i * 3 + 1] * v[1] + A[i * 3 + 2] * v[2]);
    for (let i = 0; i < 3; i++) near(Av[i], values[k] * v[i], 1e-9, 'Av=λv');
  }
  assert.ok(values[0] <= values[1] && values[1] <= values[2]);
});

test('voxel downsample bounds point count and preserves extent', () => {
  const c = syntheticCylinder({ n: 20000, outliers: 0 });
  const d = voxelDownsample(c, 0.1);
  assert.ok(d.count < c.count && d.count > 500);
  const sp = nnSpacing(d);
  assert.ok(sp.median > 0.03 && sp.median < 0.12, `spacing ${sp.median}`);
});

test('statistical outlier removal removes injected outliers', () => {
  const c = syntheticCylinder({ n: 15000, outliers: 0.03, seed: 4 });
  const r = statisticalOutlierRemoval(c, { k: 16, alpha: 2 });
  const expected = 15000 * 0.03;
  assert.ok(r.removed > expected * 0.6, `removed ${r.removed}, expected ≈${expected}`);
  assert.ok(r.removed < expected * 3);
});

test('RANSAC plane recovers plane under noise + 30% outliers', () => {
  const r = rng(8);
  const n = 4000, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    if (i < n * 0.3) pos.set([r() * 4, r() * 4, r() * 4], i * 3);
    else { const x = r() * 4, z = r() * 4; pos.set([x, 1 + 0.2 * x + 0.001 * (r() - 0.5), z], i * 3); }
  }
  const pl = fitPlane(pos, { threshold: 0.01 });
  const nrm = [-0.2, 1, 0].map((v) => v / Math.hypot(0.2, 1));
  near(Math.abs(pl.normal[0] * nrm[0] + pl.normal[1] * nrm[1] + pl.normal[2] * nrm[2]), 1, 1e-4, 'normal alignment');
  near(pl.inlierRatio, 0.7, 0.03, 'inlier ratio');
});

test('circle fit exact on noiseless arc', () => {
  const pts = [...Array(50).keys()].map((k) => { const a = (k / 50) * Math.PI; return [3 + 2 * Math.cos(a), -1 + 2 * Math.sin(a)]; });
  const c = fitCircle2D(pts);
  near(c.r, 2, 1e-9, 'r'); near(c.cu, 3, 1e-9, 'cu'); near(c.cv, -1, 1e-9, 'cv');
});

test('RANSAC cylinder: vertical vessel D=2.4 m within 2 mm (σ=2 mm noise)', () => {
  const c = syntheticCylinder({ radius: 1.2, length: 4, n: 30000, noise: 0.002, outliers: 0.02 });
  const { normals } = estimateNormals(c, { k: 12 });
  const cyl = fitCylinder(c.positions, normals, { threshold: 0.008 });
  near(cyl.diameter, 2.4, 0.002, 'diameter');
  near(cyl.length, 4, 0.05, 'length');
  assert.ok(Math.abs(cyl.axis[1]) > 0.999, 'axis vertical');
  assert.ok(cyl.angularCoverage > 0.97);
});

test('RANSAC cylinder reports partial angular coverage honestly (180° arc)', () => {
  const c = syntheticCylinder({ radius: 0.5, length: 3, arcDeg: 180, axis: 'x', n: 15000, noise: 0.001, outliers: 0 });
  const { normals } = estimateNormals(c, { k: 12 });
  const cyl = fitCylinder(c.positions, normals, { threshold: 0.004 });
  near(cyl.radius, 0.5, 0.003, 'radius');
  near(cyl.angularCoverage, 0.5, 0.06, 'coverage');
  assert.ok(Math.abs(cyl.axis[0]) > 0.999, 'axis horizontal along x');
});

test('RANSAC sphere', () => {
  const r = rng(2), n = 3000, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const u = r() * 2 - 1, th = r() * 2 * Math.PI, s = Math.sqrt(1 - u * u);
    pos.set([1 + 0.7 * s * Math.cos(th), 2 + 0.7 * s * Math.sin(th), -1 + 0.7 * u], i * 3);
  }
  const sp = fitSphere(pos, { threshold: 0.005 });
  near(sp.radius, 0.7, 1e-4, 'radius');
});

test('sequential plane extraction finds floor + 2 walls', () => {
  const room = syntheticRoom();
  const r = extractPlanes(room.positions, { threshold: 0.012, maxPlanes: 5 });
  assert.ok(r.planes.length >= 3);
  assert.ok(r.unexplainedRatio < 0.05);
});

test('Horn transform recovers exact rigid motion', () => {
  const c = syntheticCylinder({ n: 200, outliers: 0, noise: 0 });
  const { cloud: moved, t } = rigidlyMove(c, { angleDeg: 33, axis: [1, 2, 3], t: [1, 2, 3] });
  const src = [], dst = [];
  for (let i = 0; i < 200; i++) { src.push([...c.positions.subarray(i * 3, i * 3 + 3)]); dst.push([...moved.positions.subarray(i * 3, i * 3 + 3)]); }
  const T = hornTransform(src, dst);
  near(rotationAngleDeg(T), 33, 1e-3, 'angle');
  near(T[3], t[0], 1e-4, 'tx'); near(T[7], t[1], 1e-4, 'ty'); near(T[11], t[2], 1e-4, 'tz');
});

test('ICP recovers ground-truth motion (8°, 15 cm) on asymmetric vessel assembly', () => {
  const ref = syntheticVesselAssembly({ n: 30000, seed: 1 });
  const scan0 = syntheticVesselAssembly({ n: 20000, seed: 2 });
  const { cloud: scan, R: Rm, t: tm } = rigidlyMove(scan0, { angleDeg: 8, axis: [0.2, 1, 0.1], t: [0.15, 0.05, -0.1] });
  const motion = [Rm[0], Rm[1], Rm[2], tm[0], Rm[3], Rm[4], Rm[5], tm[1], Rm[6], Rm[7], Rm[8], tm[2], 0, 0, 0, 1];
  const { normals } = estimateNormals(ref, { k: 12 });
  const coarse = icp(scan.positions, ref.positions, { targetNormals: normals, trim: 0.8 });
  const r = icp(scan.positions, ref.positions, { initial: coarse.transform, targetNormals: normals, trim: 0.9, maxCorrespondence: 0.05 });
  assert.equal(r.method, 'point-to-plane');
  assert.equal(r.degenerate, false);
  assert.equal(r.weaklyConstrained, false);
  assert.ok(r.rmse < 0.004, `rmse ${r.rmse}`);
  assert.ok(r.overlap > 0.9, `overlap ${r.overlap}`);
  // Ground truth: T must undo the applied motion.
  const E = mul4(r.transform, motion);
  assert.ok(rotationAngleDeg(E) < 0.1, `residual rotation ${rotationAngleDeg(E)}°`);
  assert.ok(Math.hypot(E[3], E[7], E[11]) < 0.003, `residual translation ${Math.hypot(E[3], E[7], E[11])}`);
});

test('ICP: tight gate that drops the only rotational cue is flagged weakly constrained', () => {
  const ref = syntheticVesselAssembly({ n: 30000, seed: 1 });
  const { cloud: scan } = rigidlyMove(syntheticVesselAssembly({ n: 20000, seed: 2 }), { angleDeg: 8, axis: [0.2, 1, 0.1], t: [0.15, 0.05, -0.1] });
  const { normals } = estimateNormals(ref, { k: 12 });
  const p2p = icp(scan.positions, ref.positions, { trim: 0.8 });
  const r = icp(scan.positions, ref.positions, { initial: p2p.transform, targetNormals: normals, trim: 0.9, maxCorrespondence: 0.05 });
  assert.equal(r.weaklyConstrained, true, 'must not silently report a wrong-but-tight fit');
});

test('ICP flags unobservable rotation about a bare cylinder axis', () => {
  const ref = syntheticCylinder({ n: 15000, outliers: 0, noise: 0.002, seed: 1 });
  const scan = syntheticCylinder({ n: 10000, outliers: 0, noise: 0.002, seed: 2 });
  const { normals } = estimateNormals(ref, { k: 12 });
  const r = icp(scan.positions, ref.positions, { targetNormals: normals, maxCorrespondence: 0.05 });
  assert.equal(r.degenerate, true);
  assert.ok(Math.abs(r.conditioning.weakRotationAxis[1]) > 0.95, 'weak axis = cylinder axis (y)');
});

test('deviation detects a 15 mm dent and stays near zero elsewhere', () => {
  const ref = syntheticCylinder({ n: 30000, outliers: 0, noise: 0.0005, seed: 10 });
  const dented = syntheticCylinder({ n: 30000, outliers: 0, noise: 0.0005, seed: 11, dent: { depth: 0.015, theta: 1.0, h: 0.5, sigma: 0.12 } });
  const { normals } = estimateNormals(ref, { k: 12 });
  // orient outward
  for (let i = 0; i < ref.count; i++) { const x = ref.positions[i * 3], z = ref.positions[i * 3 + 2]; if (x * normals[i * 3] + z * normals[i * 3 + 2] < 0) for (let a = 0; a < 3; a++) normals[i * 3 + a] *= -1; }
  const d = cloudDeviation(dented.positions, ref.positions, { referenceNormals: normals, tolerance: 0.005 });
  const minSigned = Math.min(...d.distances);
  near(minSigned, -0.015, 0.003, 'dent depth (signed)');
  assert.ok(d.p50 < 0.001, `median ${d.p50}`);
  assert.ok(d.withinTolerance > 0.95);
});

test('quality: sparse/partial scan flagged for recapture, complete scan not', () => {
  const partial = syntheticCylinder({ n: 3000, arcDeg: 120, outliers: 0 });
  const { normals } = estimateNormals(partial);
  const cyl = fitCylinder(partial.positions, normals, { threshold: 0.008 });
  const q = assessQuality(partial, { cylinder: cyl });
  assert.equal(q.verdict, 'recapture');
  assert.ok(q.flags.includes('incomplete') && q.flags.includes('sparse'));
  const noRef = assessQuality(syntheticRoom(), {});
  assert.equal(noRef.completenessKnown, false);
  assert.notEqual(noRef.verdict, 'good', 'never "good" when completeness cannot be measured');
});

test('pipeline: analyzeScan suggests vessel for vertical cylinder, with evidence and confirmation required', () => {
  const c = syntheticCylinder({ radius: 1.0, length: 4, n: 40000, noise: 0.002 });
  c.meta.unitsConfirmed = true;
  const a = analyzeScan(c, { tag: 'V-201' });
  assert.equal(a.recognition.candidates[0].type, 'vessel');
  assert.ok(a.recognition.candidates[0].confidence <= 0.85);
  assert.equal(a.recognition.requiresConfirmation, true);
  const d = a.measurements.find((m) => m.id === 'cyl_d');
  near(d.value, 2.0, 0.005, 'diameter');
  assert.ok(d.uncertainty > 0);
  assert.ok(a.steps.length >= 6);
});

test('pipeline: compareScans registers and finds dent anomaly', () => {
  const ref = syntheticVesselAssembly({ n: 40000, noise: 0.001, seed: 20 });
  const cur0 = syntheticVesselAssembly({ n: 35000, noise: 0.001, seed: 21, dent: { depth: 0.03, theta: 2.0, h: -0.5, sigma: 0.15 } });
  const { cloud: cur, R: Rm, t: tm } = rigidlyMove(cur0, { angleDeg: 4, t: [0.05, 0.02, 0] });
  const r = compareScans(cur, ref, { tolerance: 0.01 });
  assert.ok(r.registration.rmse < 0.005, `rmse ${r.registration.rmse}`);
  const E = mul4(r.registration.transform, [Rm[0], Rm[1], Rm[2], tm[0], Rm[3], Rm[4], Rm[5], tm[1], Rm[6], Rm[7], Rm[8], tm[2], 0, 0, 0, 1]);
  assert.ok(rotationAngleDeg(E) < 0.15 && Math.hypot(E[3], E[7], E[11]) < 0.005, 'registration matches ground truth');
  assert.ok(r.anomalies.length >= 1);
  near(r.anomalies[0].peakDeviation, -0.03, 0.008, 'peak');
});

test('makeCloud rejects malformed positions', () => {
  assert.throws(() => makeCloud({ positions: [1, 2] }));
});
