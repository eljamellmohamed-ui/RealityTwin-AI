// OBJ and XYZ/CSV readers & writers.
// STATUS: production-candidate (round-trip tested). OBJ: geometry only
// (v, v-with-colour extension, f with negative indices, polygons fan-triangulated);
// materials/texture coordinates are ignored on import and not written.
import { makeCloud } from '../pointcloud.js';

const decode = (buf) => (typeof buf === 'string' ? buf : new TextDecoder().decode(buf));

export function readOBJ(buffer, meta = {}) {
  const text = decode(buffer);
  const pos = [], col = [], faces = [];
  let anyColor = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const p = line.split(/\s+/);
    if (p[0] === 'v') {
      const v = p.slice(1).map(Number);
      if (v.length < 3 || v.slice(0, 3).some((x) => !Number.isFinite(x))) throw new Error(`OBJ: bad vertex "${line}"`);
      pos.push(v[0], v[1], v[2]);
      if (v.length >= 6) { anyColor = true; col.push(...v.slice(3, 6).map((c) => Math.round((c <= 1 ? c * 255 : c)))); }
      else col.push(200, 200, 200);
    } else if (p[0] === 'f') {
      const nv = pos.length / 3;
      const ids = p.slice(1).map((t) => {
        const k = parseInt(t.split('/')[0], 10);
        return k < 0 ? nv + k : k - 1;
      });
      if (ids.some((k) => !(k >= 0 && k < nv))) throw new Error(`OBJ: face index out of range "${line}"`);
      for (let i = 1; i < ids.length - 1; i++) faces.push(ids[0], ids[i], ids[i + 1]);
    }
  }
  if (!pos.length) throw new Error('OBJ: no vertices');
  return makeCloud({
    positions: Float32Array.from(pos),
    colors: anyColor ? Uint8Array.from(col) : null,
    faces: faces.length ? Uint32Array.from(faces) : null,
    meta: { format: 'OBJ', ...meta },
  });
}

export function writeOBJ(cloud) {
  const out = ['# RealityTwin AI 3.0 OBJ export', `# units: ${cloud.meta.units}${cloud.meta.unitsConfirmed ? '' : ' (unconfirmed)'}`];
  for (let i = 0; i < cloud.count; i++) {
    const v = [cloud.positions[i * 3], cloud.positions[i * 3 + 1], cloud.positions[i * 3 + 2]];
    if (cloud.colors) v.push(...[0, 1, 2].map((a) => (cloud.colors[i * 3 + a] / 255).toFixed(4)));
    out.push('v ' + v.join(' '));
  }
  if (cloud.faces) for (let f = 0; f < cloud.faces.length; f += 3)
    out.push(`f ${cloud.faces[f] + 1} ${cloud.faces[f + 1] + 1} ${cloud.faces[f + 2] + 1}`);
  return new TextEncoder().encode(out.join('\n') + '\n');
}

/** XYZ / CSV / TXT: x y z [r g b] per line; delimiter comma, semicolon, tab or space; optional header. */
export function readXYZ(buffer, meta = {}) {
  const text = decode(buffer);
  const pos = [], col = [];
  let colorCols = null, skipped = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#' || line.startsWith('//')) continue;
    const a = line.split(/[,;\t ]+/).map(Number);
    if (a.length < 3 || !a.slice(0, 3).every(Number.isFinite)) { skipped++; continue; }
    pos.push(a[0], a[1], a[2]);
    if (colorCols === null) colorCols = a.length >= 6 && a.slice(3, 6).every(Number.isFinite);
    if (colorCols) {
      const c = a.slice(3, 6);
      const isUnit = c.every((v) => v >= 0 && v <= 1) && !c.every(Number.isInteger);
      col.push(...c.map((v) => Math.max(0, Math.min(255, Math.round(isUnit ? v * 255 : v)))));
    }
  }
  if (!pos.length) throw new Error('XYZ: no numeric x y z rows found');
  return makeCloud({
    positions: Float32Array.from(pos),
    colors: colorCols && col.length === pos.length ? Uint8Array.from(col) : null,
    meta: { format: 'XYZ', skippedRows: skipped, ...meta },
  });
}

export function writeXYZ(cloud, { delimiter = ' ', header = false } = {}) {
  const rows = [];
  if (header) rows.push(['x', 'y', 'z', ...(cloud.colors ? ['r', 'g', 'b'] : [])].join(delimiter));
  for (let i = 0; i < cloud.count; i++) {
    const r = [cloud.positions[i * 3], cloud.positions[i * 3 + 1], cloud.positions[i * 3 + 2]];
    if (cloud.colors) r.push(cloud.colors[i * 3], cloud.colors[i * 3 + 1], cloud.colors[i * 3 + 2]);
    rows.push(r.join(delimiter));
  }
  return new TextEncoder().encode(rows.join('\n') + '\n');
}
