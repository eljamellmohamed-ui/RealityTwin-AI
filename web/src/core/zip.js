// Minimal ZIP writer/reader (STORE method, no compression) with CRC-32.
// Used for workspace backups and for USDZ packaging (USDZ requires uncompressed
// entries whose data starts on a 64-byte boundary — supported via `align`).
// Replaces the CDN-loaded JSZip dependency of 2.0 so backups work offline.
// STATUS: production-candidate (tested against Python's zipfile module).

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();

/** entries: [{name, data: Uint8Array|string}] -> Uint8Array zip. */
export function createZip(entries, { align = 0 } = {}) {
  const parts = [];
  const central = [];
  let offset = 0;
  const dosTime = (() => {
    const d = new Date();
    return {
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
      date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    };
  })();
  for (const e of entries) {
    const name = enc.encode(e.name);
    const data = typeof e.data === 'string' ? enc.encode(e.data) : e.data;
    const crc = crc32(data);
    let extraLen = 0;
    if (align) {
      const dataStart = offset + 30 + name.length;
      extraLen = (align - (dataStart % align)) % align;
      if (extraLen > 0 && extraLen < 4) extraLen += align; // extra field needs >=4 bytes header
    }
    const lh = new Uint8Array(30 + name.length + extraLen);
    const dv = new DataView(lh.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true); dv.setUint16(8, 0, true);
    dv.setUint16(10, dosTime.time, true); dv.setUint16(12, dosTime.date, true);
    dv.setUint32(14, crc, true); dv.setUint32(18, data.length, true); dv.setUint32(22, data.length, true);
    dv.setUint16(26, name.length, true); dv.setUint16(28, extraLen, true);
    lh.set(name, 30);
    if (extraLen) { dv.setUint16(30 + name.length, 0x1986, true); dv.setUint16(32 + name.length, extraLen - 4, true); }
    parts.push(lh, data);
    central.push({ name, crc, size: data.length, offset, time: dosTime });
    offset += lh.length + data.length;
  }
  const cdStart = offset;
  for (const c of central) {
    const ch = new Uint8Array(46 + c.name.length);
    const dv = new DataView(ch.buffer);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, 20, true); dv.setUint16(6, 20, true); dv.setUint16(8, 0x0800, true); dv.setUint16(10, 0, true);
    dv.setUint16(12, c.time.time, true); dv.setUint16(14, c.time.date, true);
    dv.setUint32(16, c.crc, true); dv.setUint32(20, c.size, true); dv.setUint32(24, c.size, true);
    dv.setUint16(28, c.name.length, true);
    dv.setUint32(42, c.offset, true);
    ch.set(c.name, 46);
    parts.push(ch);
    offset += ch.length;
  }
  const eocd = new Uint8Array(22);
  const dv = new DataView(eocd.buffer);
  dv.setUint32(0, 0x06054b50, true);
  dv.setUint16(8, central.length, true); dv.setUint16(10, central.length, true);
  dv.setUint32(12, offset - cdStart, true); dv.setUint32(16, cdStart, true);
  parts.push(eocd);
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Read STORE-method zips (as produced by createZip). Verifies CRC. */
export function readZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let e = bytes.length - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('ZIP: end of central directory not found');
  const n = dv.getUint16(e + 10, true);
  let p = dv.getUint32(e + 16, true);
  const out = [];
  const dec = new TextDecoder();
  for (let i = 0; i < n; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('ZIP: bad central header');
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commLen = dv.getUint16(p + 32, true);
    const lho = dv.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    if (method !== 0) throw new Error(`ZIP: entry ${name} is compressed (method ${method}); only STORE is supported`);
    const lnl = dv.getUint16(lho + 26, true), lel = dv.getUint16(lho + 28, true);
    const start = lho + 30 + lnl + lel;
    const data = bytes.slice(start, start + size);
    if (crc32(data) !== crc) throw new Error(`ZIP: CRC mismatch in ${name}`);
    out.push({ name, data, dataOffset: start });
    p += 46 + nameLen + extraLen + commLen;
  }
  return out;
}
