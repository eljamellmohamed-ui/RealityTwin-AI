// PLY reader/writer: ascii, binary_little_endian, binary_big_endian.
// Reads vertex x/y/z, optional colour (red/green/blue or r/g/b, uchar or float)
// and normals (nx/ny/nz), and triangulated faces (vertex_indices|vertex_index).
// Unknown elements/properties are skipped correctly, including list properties.
// STATUS: production-candidate — round-trip tested and cross-validated against
// the Python `plyfile` library (tests/interop/test_interop.py).
import { makeCloud } from '../pointcloud.js';

const TYPES = {
  char: ['Int8', 1], int8: ['Int8', 1], uchar: ['Uint8', 1], uint8: ['Uint8', 1],
  short: ['Int16', 2], int16: ['Int16', 2], ushort: ['Uint16', 2], uint16: ['Uint16', 2],
  int: ['Int32', 4], int32: ['Int32', 4], uint: ['Uint32', 4], uint32: ['Uint32', 4],
  float: ['Float32', 4], float32: ['Float32', 4], double: ['Float64', 8], float64: ['Float64', 8],
};

function parseHeader(bytes) {
  // Header is ASCII and ends with "end_header" followed by \n or \r\n.
  const limit = Math.min(bytes.length, 1 << 20);
  let text = '';
  for (let i = 0; i < limit; i++) {
    text += String.fromCharCode(bytes[i]);
    if (bytes[i] === 10 && text.endsWith('end_header\n')) return { text, offset: i + 1 };
    if (bytes[i] === 10 && text.endsWith('end_header\r\n')) return { text, offset: i + 1 };
  }
  throw new Error('PLY: end_header not found');
}

export function parsePLYHeader(bytes) {
  const { text, offset } = parseHeader(bytes);
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (lines[0] !== 'ply') throw new Error('PLY: missing magic "ply"');
  let format = null;
  const elements = [];
  const comments = [];
  for (const l of lines.slice(1)) {
    const p = l.split(/\s+/);
    if (p[0] === 'format') format = p[1];
    else if (p[0] === 'comment' || p[0] === 'obj_info') comments.push(l.slice(p[0].length + 1));
    else if (p[0] === 'element') elements.push({ name: p[1], count: parseInt(p[2], 10), props: [] });
    else if (p[0] === 'property') {
      const el = elements[elements.length - 1];
      if (!el) throw new Error('PLY: property before element');
      if (p[1] === 'list') el.props.push({ list: true, countType: p[2], type: p[3], name: p[4] });
      else el.props.push({ list: false, type: p[1], name: p[2] });
    }
  }
  if (!['ascii', 'binary_little_endian', 'binary_big_endian'].includes(format)) throw new Error(`PLY: unsupported format ${format}`);
  for (const el of elements) for (const pr of el.props) {
    if (!TYPES[pr.type] || (pr.list && !TYPES[pr.countType])) throw new Error(`PLY: unknown type in ${el.name}.${pr.name}`);
  }
  return { format, elements, comments, offset };
}

export function readPLY(buffer, meta = {}) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const h = parsePLYHeader(bytes);
  const vEl = h.elements.find((e) => e.name === 'vertex');
  if (!vEl) throw new Error('PLY: no vertex element');
  const pi = (n) => vEl.props.findIndex((p) => p.name === n && !p.list);
  const ix = ['x', 'y', 'z'].map(pi);
  if (ix.some((i) => i < 0)) throw new Error('PLY: vertex lacks x/y/z');
  let ic = ['red', 'green', 'blue'].map(pi);
  if (ic.some((i) => i < 0)) ic = ['r', 'g', 'b'].map(pi);
  const hasColor = ic.every((i) => i >= 0);
  const colorIsFloat = hasColor && vEl.props[ic[0]].type.startsWith('float');
  const inrm = ['nx', 'ny', 'nz'].map(pi);
  const hasNormals = inrm.every((i) => i >= 0);

  const n = vEl.count;
  const positions = new Float32Array(n * 3);
  const colors = hasColor ? new Uint8Array(n * 3) : null;
  const normals = hasNormals ? new Float32Array(n * 3) : null;
  const faces = [];
  const toByte = (v) => (colorIsFloat ? Math.max(0, Math.min(255, Math.round(v * 255))) : v);

  const storeVertex = (k, vals) => {
    positions[k * 3] = vals[ix[0]]; positions[k * 3 + 1] = vals[ix[1]]; positions[k * 3 + 2] = vals[ix[2]];
    if (colors) for (let a = 0; a < 3; a++) colors[k * 3 + a] = toByte(vals[ic[a]]);
    if (normals) for (let a = 0; a < 3; a++) normals[k * 3 + a] = vals[inrm[a]];
  };
  const storeFace = (ids) => { for (let i = 1; i < ids.length - 1; i++) faces.push(ids[0], ids[i], ids[i + 1]); };

  if (h.format === 'ascii') {
    const body = new TextDecoder().decode(bytes.subarray(h.offset));
    const tokens = body.split(/\s+/).filter(Boolean);
    let t = 0;
    for (const el of h.elements) {
      for (let k = 0; k < el.count; k++) {
        const vals = [];
        let faceIds = null;
        for (const pr of el.props) {
          if (pr.list) {
            const c = parseInt(tokens[t++], 10);
            const ids = tokens.slice(t, t + c).map(Number);
            t += c;
            if (pr.name === 'vertex_indices' || pr.name === 'vertex_index') faceIds = ids;
            vals.push(null);
          } else vals.push(Number(tokens[t++]));
        }
        if (t > tokens.length) throw new Error('PLY: truncated ascii body');
        if (el === vEl) storeVertex(k, vals);
        else if (el.name === 'face' && faceIds) storeFace(faceIds);
      }
    }
  } else {
    const le = h.format === 'binary_little_endian';
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let o = h.offset;
    const read = (type) => {
      const [fn, size] = TYPES[type];
      if (o + size > bytes.byteLength) throw new Error('PLY: truncated binary body');
      const v = dv['get' + fn](o, le);
      o += size;
      return v;
    };
    for (const el of h.elements) {
      // Fast path: fixed-size element we don't need -> skip in one step.
      const fixed = el.props.every((p) => !p.list);
      if (el !== vEl && el.name !== 'face' && fixed) {
        o += el.count * el.props.reduce((s, p) => s + TYPES[p.type][1], 0);
        continue;
      }
      for (let k = 0; k < el.count; k++) {
        const vals = [];
        let faceIds = null;
        for (const pr of el.props) {
          if (pr.list) {
            const c = read(pr.countType);
            const ids = new Array(c);
            for (let q = 0; q < c; q++) ids[q] = read(pr.type);
            if (pr.name === 'vertex_indices' || pr.name === 'vertex_index') faceIds = ids;
            vals.push(null);
          } else vals.push(read(pr.type));
        }
        if (el === vEl) storeVertex(k, vals);
        else if (el.name === 'face' && faceIds) storeFace(faceIds);
      }
    }
  }
  for (let i = 0; i < faces.length; i++) if (faces[i] >= n) throw new Error('PLY: face index out of range');
  // Units: honour a "comment units <u>" header written by RealityTwin or other tools.
  const unitComment = h.comments.find((c) => /^units?\s+/i.test(c));
  const units = unitComment ? unitComment.split(/\s+/)[1].toLowerCase() : meta.units || 'unknown';
  return makeCloud({
    positions, colors, normals,
    faces: faces.length ? Uint32Array.from(faces) : null,
    meta: { format: 'PLY', plyFormat: h.format, comments: h.comments, ...meta, units },
  });
}

/** Write PLY. options.format: 'binary_little_endian' (default) | 'ascii'. */
export function writePLY(cloud, { format = 'binary_little_endian', comments = [] } = {}) {
  const n = cloud.count;
  const faces = cloud.faces;
  const nf = faces ? faces.length / 3 : 0;
  const head = ['ply', `format ${format} 1.0`, 'comment RealityTwin AI 3.0'];
  if (cloud.meta.units && cloud.meta.units !== 'unknown') head.push(`comment units ${cloud.meta.units}`);
  for (const c of comments) head.push(`comment ${c}`);
  head.push(`element vertex ${n}`, 'property float x', 'property float y', 'property float z');
  if (cloud.normals) head.push('property float nx', 'property float ny', 'property float nz');
  if (cloud.colors) head.push('property uchar red', 'property uchar green', 'property uchar blue');
  if (nf) head.push(`element face ${nf}`, 'property list uchar int vertex_indices');
  head.push('end_header');
  const header = head.join('\n') + '\n';

  if (format === 'ascii') {
    const lines = [];
    for (let i = 0; i < n; i++) {
      const row = [cloud.positions[i * 3], cloud.positions[i * 3 + 1], cloud.positions[i * 3 + 2]];
      if (cloud.normals) row.push(cloud.normals[i * 3], cloud.normals[i * 3 + 1], cloud.normals[i * 3 + 2]);
      if (cloud.colors) row.push(cloud.colors[i * 3], cloud.colors[i * 3 + 1], cloud.colors[i * 3 + 2]);
      lines.push(row.join(' '));
    }
    for (let f = 0; f < nf; f++) lines.push(`3 ${faces[f * 3]} ${faces[f * 3 + 1]} ${faces[f * 3 + 2]}`);
    return new TextEncoder().encode(header + lines.join('\n') + '\n');
  }
  if (format !== 'binary_little_endian') throw new Error('writePLY: format must be ascii or binary_little_endian');
  const stride = 12 + (cloud.normals ? 12 : 0) + (cloud.colors ? 3 : 0);
  const hb = new TextEncoder().encode(header);
  const out = new Uint8Array(hb.length + n * stride + nf * 13);
  out.set(hb, 0);
  const dv = new DataView(out.buffer);
  let o = hb.length;
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++, o += 4) dv.setFloat32(o, cloud.positions[i * 3 + a], true);
    if (cloud.normals) for (let a = 0; a < 3; a++, o += 4) dv.setFloat32(o, cloud.normals[i * 3 + a], true);
    if (cloud.colors) for (let a = 0; a < 3; a++, o++) dv.setUint8(o, cloud.colors[i * 3 + a]);
  }
  for (let f = 0; f < nf; f++) {
    dv.setUint8(o++, 3);
    for (let a = 0; a < 3; a++, o += 4) dv.setInt32(o, faces[f * 3 + a], true);
  }
  return out;
}
