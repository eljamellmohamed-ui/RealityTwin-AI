// End-to-end analysis pipeline used by the worker (and by tests/CLI).
// Every step records what ran, its parameters and timing — this provenance is
// stored with the scan and printed in reports.
import { KDTree } from '../kdtree.js';
import { bounds, upIndex } from '../pointcloud.js';
import { voxelDownsample, statisticalOutlierRemoval, estimateNormals, orientedBoundingBox, nnSpacing } from './filters.js';
import { fitCylinder, extractPlanes } from './ransac.js';
import { assessQuality, pointToPointUncertainty } from './quality.js';
import { suggestAssetType } from '../recognition/classifier.js';
import { icp } from './icp.js';
import { cloudDeviation, anomalyClusters } from './deviation.js';
import { transformPositions } from '../linalg.js';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Choose a working voxel size from the cloud's own resolution. */
function autoVoxel(cloud, maxPoints) {
  const sp = nnSpacing(cloud, { sample: 1000 }).median;
  if (cloud.count <= maxPoints) return 0;
  // Area scales ~ with count * spacing^2 -> voxel to reach maxPoints.
  return Math.max(sp, sp * Math.sqrt(cloud.count / maxPoints));
}

export function analyzeScan(cloud, { tag = null, maxWorkingPoints = 150000, progress = () => {} } = {}) {
  const steps = [];
  const t0 = now();
  const step = (name, params, fn) => { const s = now(); progress(name); const r = fn(); steps.push({ name, params, ms: Math.round(now() - s) }); return r; };

  const b = bounds(cloud.positions);
  const voxel = autoVoxel(cloud, maxWorkingPoints);
  const work = voxel > 0 ? step('downsample', { voxel }, () => voxelDownsample(cloud, voxel)) : cloud;
  const sor = step('outlier_removal', { method: 'statistical', k: 16, alpha: 2.0 }, () => statisticalOutlierRemoval(work, { k: 16, alpha: 2.0 }));
  const clean = sor.cloud;
  const tree = new KDTree(clean.positions);
  const spacing = nnSpacing(clean, { tree });
  const { normals } = step('normals', { method: 'PCA', k: 12 }, () => estimateNormals(clean, { k: 12, tree }));
  const obb = step('oriented_bbox', { method: 'PCA' }, () => orientedBoundingBox(clean.positions));
  const diag = Math.hypot(...b.size);
  // RANSAC threshold from data: a few times local spacing, bounded by size.
  const thr = Math.max(spacing.median * 2.5, diag * 0.002);
  const cylinder = step('ransac_cylinder', { threshold: thr }, () => fitCylinder(clean.positions, normals, { threshold: thr, maxRadius: diag }));
  const planes = step('ransac_planes', { threshold: thr, maxPlanes: 4 }, () => extractPlanes(clean.positions, { threshold: thr, maxPlanes: 4 }));
  const quality = step('quality', {}, () => assessQuality(clean, { tree, outlierRatio: sor.removed / work.count, cylinder: cylinder && cylinder.inlierRatio > 0.45 ? cylinder : null }));
  const recognition = step('recognition', { method: 'rule-based-geometry-v1' }, () => suggestAssetType({ obb, cylinder, planes, units: cloud.meta.units, upAxisIndex: upIndex(cloud) }, { tag }));

  const strip = (c) => c && { ...c, inliers: undefined, inlierCount: c.inliers?.length };
  const measurements = [];
  const unc = pointToPointUncertainty(quality.metrics);
  measurements.push({ id: 'bbox', label: 'm.bbox', value: b.size, kind: 'vector', method: 'axis-aligned bounds of raw points', uncertainty: unc, confidence: 'computed' });
  measurements.push({ id: 'obb', label: 'm.obb', value: obb.extents, kind: 'vector', method: 'PCA oriented bounds of cleaned points', uncertainty: unc, confidence: 'computed' });
  if (cylinder && cylinder.inlierRatio > 0.45) {
    const rel = cylinder.rms / cylinder.radius;
    const conf = cylinder.inlierRatio > 0.8 && cylinder.angularCoverage >= 0.75 && rel < 0.02 ? 'high' : cylinder.inlierRatio > 0.6 ? 'medium' : 'low';
    // Uncertainty of a fitted diameter ~ 2*rms/sqrt(inliers) (statistical) — floor at spacing/4.
    const dUnc = Math.max((2 * cylinder.rms) / Math.sqrt(cylinder.inliers.length), spacing.median / 4);
    measurements.push({ id: 'cyl_d', label: 'm.diameter', value: cylinder.diameter, kind: 'scalar', method: 'RANSAC cylinder + LS circle refit', uncertainty: dUnc, confidence: conf, coverage: cylinder.angularCoverage });
    measurements.push({ id: 'cyl_l', label: 'm.length', value: cylinder.length, kind: 'scalar', method: 'extent of cylinder inliers along axis', uncertainty: unc, confidence: cylinder.angularCoverage > 0.5 ? conf : 'low' });
  }
  for (const [k, p] of planes.planes.entries()) {
    measurements.push({ id: `plane_${k}`, label: 'm.plane', value: p.inlierRatio, kind: 'ratio', normal: p.normal, method: 'sequential RANSAC plane', rms: p.rms, confidence: 'computed' });
  }
  return {
    version: 1,
    analyzedAt: new Date().toISOString(),
    durationMs: Math.round(now() - t0),
    input: { points: cloud.count, bounds: b, units: cloud.meta.units, unitsConfirmed: cloud.meta.unitsConfirmed },
    working: { points: clean.count, voxel, outliersRemoved: sor.removed },
    spacing, obb, cylinder: strip(cylinder), planes: { ...planes, planes: planes.planes.map(strip) },
    quality, recognition, measurements, steps,
  };
}

/** Align `scan` to `reference`, then compute deviations + anomaly regions. */
export function compareScans(scan, reference, { tolerance = null, maxWorkingPoints = 120000, progress = () => {} } = {}) {
  const steps = [];
  const s0 = now();
  const ds = (c) => {
    if (c.count <= maxWorkingPoints) return c;
    const sp = nnSpacing(c, { sample: 800 }).median;
    return voxelDownsample(c, sp * Math.sqrt(c.count / maxWorkingPoints));
  };
  progress('prepare');
  const S = ds(scan), R = ds(reference);
  const rTree = new KDTree(R.positions);
  const spacing = nnSpacing(R, { tree: rTree }).median;
  progress('normals');
  let t = now();
  const { normals } = estimateNormals(R, { tree: rTree, k: 12, viewpoint: null });
  // Orient reference normals outward from the reference centroid for signed results.
  const c = bounds(R.positions).center;
  for (let i = 0; i < R.count; i++) {
    const v = [R.positions[i * 3] - c[0], R.positions[i * 3 + 1] - c[1], R.positions[i * 3 + 2] - c[2]];
    if (v[0] * normals[i * 3] + v[1] * normals[i * 3 + 1] + v[2] * normals[i * 3 + 2] < 0) for (let a = 0; a < 3; a++) normals[i * 3 + a] *= -1;
  }
  steps.push({ name: 'normals', params: { k: 12, orientation: 'outward from centroid' }, ms: Math.round(now() - t) });
  progress('icp');
  t = now();
  // Coarse: ungated point-to-plane (keeps distant constraining features such as
  // nozzles in play). Fine: gated to suppress non-overlapping regions.
  const coarse = icp(S.positions, R.positions, { targetTree: rTree, targetNormals: normals, trim: 0.8, maxIterations: 40 });
  const gate = Math.max(spacing * 6, coarse.rmse * 4);
  const fine = icp(S.positions, R.positions, { targetTree: rTree, targetNormals: normals, initial: coarse.transform, trim: 0.9, maxCorrespondence: gate, maxIterations: 60 });
  steps.push({ name: 'icp', params: { stages: ['point-to-plane, trimmed 0.8, ungated', 'point-to-plane, gated'], gate }, ms: Math.round(now() - t) });
  progress('deviation');
  t = now();
  const aligned = transformPositions(fine.transform, S.positions);
  const dev = cloudDeviation(aligned, R.positions, { referenceNormals: normals, tolerance, referenceTree: rTree, coverageGate: spacing * 3 });
  steps.push({ name: 'deviation', params: { method: 'point-to-plane (signed)', tolerance }, ms: Math.round(now() - t) });
  const thr = tolerance ?? Math.max(dev.p95, spacing * 2);
  const clusters = anomalyClusters(aligned, dev.distances, { threshold: thr, linkDistance: spacing * 3, minPoints: 15 });
  return {
    version: 1,
    comparedAt: new Date().toISOString(),
    durationMs: Math.round(now() - s0),
    working: { scanPoints: S.count, referencePoints: R.count, referenceSpacing: spacing },
    registration: { ...fine, history: undefined, coarseRmse: coarse.rmse },
    alignedPositions: aligned,
    deviation: { ...dev, distances: dev.distances },
    anomalies: clusters.map((c) => ({ ...c, pointIndices: undefined })),
    anomalyThreshold: thr,
    steps,
  };
}
