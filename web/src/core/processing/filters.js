// Point-cloud cleaning: voxel downsampling, statistical & radius outlier removal,
// normal estimation (PCA), PCA oriented bounding box, nearest-neighbour spacing.
// STATUS: production-candidate (unit tested with synthetic ground truth).
import { KDTree } from '../kdtree.js';
import { makeCloud, subset, bounds } from '../pointcloud.js';
import { covariance, eigenSymmetric } from '../linalg.js';

/** Voxel-grid downsample: one centroid (and mean colour) per occupied voxel. */
export function voxelDownsample(cloud, voxel) {
  if (!(voxel > 0)) throw new Error('voxel size must be > 0');
  const b = bounds(cloud.positions);
  const dims = b.size.map((s) => Math.floor(s / voxel) + 1);
  const useNumeric = dims[0] * dims[1] * dims[2] < Number.MAX_SAFE_INTEGER;
  const acc = new Map();
  const p = cloud.positions, c = cloud.colors;
  for (let i = 0; i < cloud.count; i++) {
    const ix = Math.floor((p[i * 3] - b.min[0]) / voxel);
    const iy = Math.floor((p[i * 3 + 1] - b.min[1]) / voxel);
    const iz = Math.floor((p[i * 3 + 2] - b.min[2]) / voxel);
    const key = useNumeric ? ix + dims[0] * (iy + dims[1] * iz) : `${ix},${iy},${iz}`;
    let a = acc.get(key);
    if (!a) { a = [0, 0, 0, 0, 0, 0, 0]; acc.set(key, a); }
    a[0] += p[i * 3]; a[1] += p[i * 3 + 1]; a[2] += p[i * 3 + 2];
    if (c) { a[3] += c[i * 3]; a[4] += c[i * 3 + 1]; a[5] += c[i * 3 + 2]; }
    a[6]++;
  }
  const n = acc.size;
  const pos = new Float32Array(n * 3);
  const col = c ? new Uint8Array(n * 3) : null;
  let k = 0;
  for (const a of acc.values()) {
    pos[k * 3] = a[0] / a[6]; pos[k * 3 + 1] = a[1] / a[6]; pos[k * 3 + 2] = a[2] / a[6];
    if (col) { col[k * 3] = a[3] / a[6]; col[k * 3 + 1] = a[4] / a[6]; col[k * 3 + 2] = a[5] / a[6]; }
    k++;
  }
  return makeCloud({ positions: pos, colors: col, meta: { ...cloud.meta, downsampledVoxel: voxel } });
}

/** Statistical outlier removal (PCL-style): mean kNN distance > mu + alpha*sigma -> outlier. */
export function statisticalOutlierRemoval(cloud, { k = 16, alpha = 2.0, tree = null } = {}) {
  const t = tree || new KDTree(cloud.positions);
  const p = cloud.positions;
  const md = new Float64Array(cloud.count);
  for (let i = 0; i < cloud.count; i++) {
    const r = t.knn(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], k, i);
    let s = 0;
    for (const d2 of r.dist2) s += Math.sqrt(d2);
    md[i] = s / Math.max(1, r.dist2.length);
  }
  let mu = 0; for (const v of md) mu += v; mu /= cloud.count;
  let s2 = 0; for (const v of md) s2 += (v - mu) ** 2;
  const sigma = Math.sqrt(s2 / cloud.count);
  const thr = mu + alpha * sigma;
  const keep = [];
  for (let i = 0; i < cloud.count; i++) if (md[i] <= thr) keep.push(i);
  const out = subset(cloud, keep);
  return { cloud: out, removed: cloud.count - keep.length, threshold: thr, meanKnnDistance: mu, sigma };
}

/** Radius outlier removal: fewer than minNeighbours within r -> outlier. */
export function radiusOutlierRemoval(cloud, { radius, minNeighbours = 4 }) {
  const t = new KDTree(cloud.positions);
  const p = cloud.positions;
  const keep = [];
  for (let i = 0; i < cloud.count; i++)
    if (t.radius(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], radius).length - 1 >= minNeighbours) keep.push(i);
  return { cloud: subset(cloud, keep), removed: cloud.count - keep.length };
}

/** PCA normals from k nearest neighbours. Orientation is made consistent toward `viewpoint` if given. */
export function estimateNormals(cloud, { k = 12, tree = null, viewpoint = null } = {}) {
  const t = tree || new KDTree(cloud.positions);
  const p = cloud.positions;
  const normals = new Float32Array(cloud.count * 3);
  const curvature = new Float32Array(cloud.count);
  for (let i = 0; i < cloud.count; i++) {
    const r = t.knn(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], k);
    if (r.indices.length < 3) { normals[i * 3 + 2] = 1; continue; }
    const { cov } = covariance(p, r.indices);
    const e = eigenSymmetric(cov, 3);
    let nrm = e.vectors[0];
    if (viewpoint) {
      const v = [viewpoint[0] - p[i * 3], viewpoint[1] - p[i * 3 + 1], viewpoint[2] - p[i * 3 + 2]];
      if (nrm[0] * v[0] + nrm[1] * v[1] + nrm[2] * v[2] < 0) nrm = nrm.map((x) => -x);
    }
    normals.set(nrm, i * 3);
    const sum = e.values[0] + e.values[1] + e.values[2];
    curvature[i] = sum > 0 ? e.values[0] / sum : 0;
  }
  return { normals, curvature };
}

/** PCA-oriented bounding box. axes[k] are unit vectors sorted by DESCENDING extent. */
export function orientedBoundingBox(positions) {
  const { mean, cov } = covariance(positions);
  const e = eigenSymmetric(cov, 3);
  const axes = [e.vectors[2], e.vectors[1], e.vectors[0]];
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    const d = [positions[i] - mean[0], positions[i + 1] - mean[1], positions[i + 2] - mean[2]];
    for (let a = 0; a < 3; a++) {
      const s = d[0] * axes[a][0] + d[1] * axes[a][1] + d[2] * axes[a][2];
      if (s < mn[a]) mn[a] = s;
      if (s > mx[a]) mx[a] = s;
    }
  }
  const extents = mx.map((v, a) => v - mn[a]);
  const center = [0, 1, 2].map((c) => mean[c] + axes.reduce((s, ax, a) => s + ax[c] * (mn[a] + mx[a]) / 2, 0));
  return { center, axes, extents, eigenvalues: [e.values[2], e.values[1], e.values[0]] };
}

/** Median & mean nearest-neighbour spacing on a random sample (scan resolution). */
export function nnSpacing(cloud, { sample = 2000, tree = null, seed = 7 } = {}) {
  const t = tree || new KDTree(cloud.positions);
  const p = cloud.positions;
  const n = cloud.count;
  const ds = [];
  let s = seed;
  const m = Math.min(sample, n);
  for (let j = 0; j < m; j++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const i = n <= sample ? j : s % n;
    const r = t.nearest(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], i);
    if (r.index >= 0) ds.push(Math.sqrt(r.dist2));
  }
  ds.sort((a, b) => a - b);
  const mean = ds.reduce((a, b) => a + b, 0) / Math.max(1, ds.length);
  return { median: ds[ds.length >> 1] || 0, mean, p95: ds[Math.floor(ds.length * 0.95)] || 0 };
}
