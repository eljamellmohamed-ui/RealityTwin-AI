// ASPRS LAS reader (1.0–1.4, uncompressed, point formats 0–10) and LAS 1.2 writer
// (point format 2: XYZ + RGB). LAZ (compressed) is DETECTED and rejected with a
// clear message: decompression requires the LASzip/laz-perf WASM module, which is
// not bundled in this build (see docs/04_CAPABILITY_STATUS.md).
// STATUS: production-candidate — cross-validated against Python `laspy`.
import { makeCloud, bounds } from '../pointcloud.js';

const RGB_OFFSET = { 2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30 };

export function isLAZ(bytes) {
  if (bytes.length < 106) return false;
  const pdf = bytes[104];
  return (pdf & 0x80) !== 0 || (pdf & 0x40) !== 0;
}

export function readLAS(buffer, meta = {}) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const sig = String.fromCharCode(...bytes.subarray(0, 4));
  if (sig !== 'LASF') throw new Error('LAS: missing LASF signature');
  if (isLAZ(bytes)) throw new Error('LAZ (compressed LAS) detected. Decompress to LAS first (e.g. `laszip -i in.laz -o out.las` or PDAL), or use the native/desktop pipeline. LAZ decoding is not bundled in this build.');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vMajor = bytes[24], vMinor = bytes[25];
  const offsetToPoints = dv.getUint32(96, true);
  const pdf = bytes[104] & 0x3f;
  const recLen = dv.getUint16(105, true);
  let count = dv.getUint32(107, true);
  if (vMajor === 1 && vMinor >= 4 && count === 0) count = Number(dv.getBigUint64(247, true));
  const scale = [dv.getFloat64(131, true), dv.getFloat64(139, true), dv.getFloat64(147, true)];
  const offset = [dv.getFloat64(155, true), dv.getFloat64(163, true), dv.getFloat64(171, true)];
  if (pdf > 10) throw new Error(`LAS: unsupported point data format ${pdf}`);
  if (offsetToPoints + count * recLen > bytes.byteLength) throw new Error('LAS: file truncated');

  // Keep coordinates in float32 relative to a local origin to avoid precision loss
  // with large projected (e.g. UTM) coordinates. The origin is stored in meta.
  const origin = [offset[0], offset[1], offset[2]];
  const positions = new Float32Array(count * 3);
  const rgbOff = RGB_OFFSET[pdf];
  const colors = rgbOff !== undefined ? new Uint8Array(count * 3) : null;
  let maxRGB = 0;
  const raw16 = colors ? new Uint16Array(count * 3) : null;
  for (let i = 0; i < count; i++) {
    const o = offsetToPoints + i * recLen;
    positions[i * 3] = dv.getInt32(o, true) * scale[0] + offset[0] - origin[0];
    positions[i * 3 + 1] = dv.getInt32(o + 4, true) * scale[1] + offset[1] - origin[1];
    positions[i * 3 + 2] = dv.getInt32(o + 8, true) * scale[2] + offset[2] - origin[2];
    if (raw16) for (let a = 0; a < 3; a++) {
      const v = dv.getUint16(o + rgbOff + a * 2, true);
      raw16[i * 3 + a] = v;
      if (v > maxRGB) maxRGB = v;
    }
  }
  // LAS spec says RGB is 16-bit; many writers store 8-bit values. Detect.
  if (colors) { const sh = maxRGB > 255 ? 8 : 0; for (let i = 0; i < raw16.length; i++) colors[i] = raw16[i] >> sh; }
  return makeCloud({
    positions, colors,
    meta: {
      format: 'LAS', lasVersion: `${vMajor}.${vMinor}`, pointFormat: pdf,
      origin, upAxis: 'z', units: meta.units || 'unknown',
      note: 'LAS linear units are defined by the CRS in VLRs (not parsed); confirm units before measuring.',
      ...meta,
    },
  });
}

/** LAS 1.2, point format 2. `origin` is added back to coordinates if present in meta. */
export function writeLAS(cloud, { scale = 0.0001 } = {}) {
  const n = cloud.count;
  const headerSize = 227, recLen = 26;
  const out = new Uint8Array(headerSize + n * recLen);
  const dv = new DataView(out.buffer);
  const origin = cloud.meta.origin || [0, 0, 0];
  const b = bounds(cloud.positions);
  out.set([76, 65, 83, 70], 0); // LASF
  out[24] = 1; out[25] = 2;
  const ascii = (s, at, len) => { for (let i = 0; i < len; i++) out[at + i] = i < s.length ? s.charCodeAt(i) : 0; };
  ascii('RealityTwin AI', 26, 32);
  ascii('RealityTwin AI 3.0', 58, 32);
  const now = new Date();
  const doy = Math.floor((now - new Date(now.getFullYear(), 0, 0)) / 864e5);
  dv.setUint16(90, doy, true); dv.setUint16(92, now.getFullYear(), true);
  dv.setUint16(94, headerSize, true);
  dv.setUint32(96, headerSize, true);
  dv.setUint32(100, 0, true);
  out[104] = 2; dv.setUint16(105, recLen, true);
  dv.setUint32(107, n, true);
  dv.setUint32(111, n, true); // returns by number: all first returns
  for (let a = 0; a < 3; a++) { dv.setFloat64(131 + a * 8, scale, true); dv.setFloat64(155 + a * 8, origin[a], true); }
  dv.setFloat64(179, b.max[0] + origin[0], true); dv.setFloat64(187, b.min[0] + origin[0], true);
  dv.setFloat64(195, b.max[1] + origin[1], true); dv.setFloat64(203, b.min[1] + origin[1], true);
  dv.setFloat64(211, b.max[2] + origin[2], true); dv.setFloat64(219, b.min[2] + origin[2], true);
  for (let i = 0; i < n; i++) {
    const o = headerSize + i * recLen;
    for (let a = 0; a < 3; a++) dv.setInt32(o + a * 4, Math.round(cloud.positions[i * 3 + a] / scale), true);
    out[o + 14] = 0b00001001; // return 1 of 1
    if (cloud.colors) for (let a = 0; a < 3; a++) dv.setUint16(o + 20 + a * 2, cloud.colors[i * 3 + a] * 257, true);
  }
  return out;
}
