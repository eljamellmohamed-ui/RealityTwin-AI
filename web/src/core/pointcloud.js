// RealityTwin Core — canonical point-cloud / mesh container.
// positions: Float32Array xyz; colors: Uint8Array rgb (optional);
// normals: Float32Array (optional); faces: Uint32Array triangle indices (optional).
// meta.units is 'm' | 'mm' | 'ft' | 'in' | 'unknown'. Measurements are only
// reported in engineering units when units are known AND confirmed.

export const UNIT_TO_M = { m: 1, mm: 0.001, cm: 0.01, ft: 0.3048, in: 0.0254 };

export function makeCloud({ positions, colors = null, normals = null, faces = null, meta = {} }) {
  if (!(positions instanceof Float32Array)) positions = Float32Array.from(positions);
  if (positions.length % 3) throw new Error('positions length must be a multiple of 3');
  return {
    positions,
    colors,
    normals,
    faces,
    count: positions.length / 3,
    meta: {
      units: 'unknown',
      unitsConfirmed: false,
      upAxis: 'y',
      source: 'unknown',
      ...meta,
    },
  };
}

export function bounds(positions) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3)
    for (let a = 0; a < 3; a++) {
      const v = positions[i + a];
      if (v < min[a]) min[a] = v;
      if (v > max[a]) max[a] = v;
    }
  const size = max.map((v, a) => v - min[a]);
  const center = max.map((v, a) => (v + min[a]) / 2);
  return { min, max, size, center };
}

export function subset(cloud, indices) {
  const n = indices.length;
  const pos = new Float32Array(n * 3);
  const col = cloud.colors ? new Uint8Array(n * 3) : null;
  const nor = cloud.normals ? new Float32Array(n * 3) : null;
  for (let k = 0; k < n; k++) {
    const i = indices[k] * 3, o = k * 3;
    pos[o] = cloud.positions[i]; pos[o + 1] = cloud.positions[i + 1]; pos[o + 2] = cloud.positions[i + 2];
    if (col) { col[o] = cloud.colors[i]; col[o + 1] = cloud.colors[i + 1]; col[o + 2] = cloud.colors[i + 2]; }
    if (nor) { nor[o] = cloud.normals[i]; nor[o + 1] = cloud.normals[i + 1]; nor[o + 2] = cloud.normals[i + 2]; }
  }
  return makeCloud({ positions: pos, colors: col, normals: nor, meta: { ...cloud.meta } });
}

/** Index of the up axis (0,1,2) */
export const upIndex = (cloud) => ({ x: 0, y: 1, z: 2 }[cloud.meta.upAxis] ?? 1);

/** Format a length with honest unit labelling. */
export function formatLength(value, cloud, digits = 3) {
  const u = cloud.meta.units;
  if (u === 'unknown') return `${value.toFixed(digits)} (source units — unconfirmed)`;
  const label = cloud.meta.unitsConfirmed ? u : `${u}, unconfirmed`;
  return `${value.toFixed(digits)} ${label}`;
}

/** Convert a value in cloud units to metres, or null if units unknown. */
export function toMetres(value, cloud) {
  const f = UNIT_TO_M[cloud.meta.units];
  return f ? value * f : null;
}
