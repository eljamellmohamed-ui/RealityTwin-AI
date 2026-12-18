// Format registry: detection by extension + magic bytes, import and export.
import { readPLY, writePLY } from './ply.js';
import { readOBJ, writeOBJ, readXYZ, writeXYZ } from './text.js';
import { readLAS, writeLAS, isLAZ } from './las.js';
import { writeUSDZ } from './usdz.js';

/** Tested support matrix (kept in sync with docs/04_CAPABILITY_STATUS.md). */
export const FORMATS = {
  ply: { import: true, export: true, note: 'ASCII + binary LE/BE; colours, normals, faces' },
  obj: { import: true, export: true, note: 'Geometry only (v, f); materials ignored' },
  xyz: { import: true, export: true, note: 'x y z [r g b]; space/comma/semicolon/tab' },
  csv: { import: true, export: true, note: 'Same parser as XYZ; header rows skipped' },
  txt: { import: true, export: false, note: 'Parsed as XYZ' },
  las: { import: true, export: true, note: 'LAS 1.0–1.4 formats 0–10 import; LAS 1.2 PDF2 export' },
  laz: { import: false, export: false, note: 'Detected; decompression not bundled (needs LASzip WASM)' },
  usdz: { import: false, export: true, note: 'Mesh or Points; validated with pxr.Usd' },
  ifc: { import: false, export: true, note: 'IFC4 asset/hierarchy export (see core/ifc.js)' },
};

export function detectFormat(name, bytes) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (bytes && bytes.length > 4) {
    const head = String.fromCharCode(...bytes.subarray(0, 4));
    if (head === 'LASF') return isLAZ(bytes) ? 'laz' : 'las';
    if (head.startsWith('ply')) return 'ply';
  }
  return ext;
}

export function importCloud(name, bytes, meta = {}) {
  const fmt = detectFormat(name, bytes);
  const m = { source: name, ...meta };
  switch (fmt) {
    case 'ply': return readPLY(bytes, m);
    case 'obj': return readOBJ(bytes, m);
    case 'xyz': case 'csv': case 'txt': case 'pts': return readXYZ(bytes, m);
    case 'las': return readLAS(bytes, m);
    case 'laz': return readLAS(bytes, m); // throws a descriptive LAZ error
    default: throw new Error(`Unsupported format ".${fmt}". Supported: PLY, OBJ, XYZ, CSV, TXT, LAS.`);
  }
}

export function exportCloud(cloud, fmt, opts = {}) {
  switch (fmt) {
    case 'ply': return { bytes: writePLY(cloud, opts), mime: 'application/octet-stream' };
    case 'ply-ascii': return { bytes: writePLY(cloud, { ...opts, format: 'ascii' }), mime: 'text/plain' };
    case 'obj': return { bytes: writeOBJ(cloud), mime: 'text/plain' };
    case 'xyz': return { bytes: writeXYZ(cloud), mime: 'text/plain' };
    case 'csv': return { bytes: writeXYZ(cloud, { delimiter: ',', header: true }), mime: 'text/csv' };
    case 'las': return { bytes: writeLAS(cloud), mime: 'application/octet-stream' };
    case 'usdz': return { bytes: writeUSDZ(cloud, opts), mime: 'model/vnd.usdz+zip' };
    default: throw new Error(`Export format ${fmt} not supported`);
  }
}
