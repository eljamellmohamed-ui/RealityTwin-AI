import test from 'node:test';
import assert from 'node:assert/strict';
import { readPLY, writePLY } from '../../web/src/core/formats/ply.js';
import { readOBJ, writeOBJ, readXYZ, writeXYZ } from '../../web/src/core/formats/text.js';
import { readLAS, writeLAS } from '../../web/src/core/formats/las.js';
import { writeUSDA, writeUSDZ } from '../../web/src/core/formats/usdz.js';
import { importCloud, detectFormat } from '../../web/src/core/formats/index.js';
import { createZip, readZip, crc32 } from '../../web/src/core/zip.js';
import { makeCloud } from '../../web/src/core/pointcloud.js';
import { appendAudit, verifyAudit, encryptBytes, decryptBytes, can, assertCan, canonical } from '../../web/src/core/security.js';
import { transition, assessCriteria, allowedActions } from '../../web/src/core/qa.js';
import { exportIFC, ifcGuid, stepString, stepReal } from '../../web/src/core/ifc.js';
import { twinFixture } from '../fixtures/twin.mjs';

const sample = () => makeCloud({
  positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1.5]),
  colors: Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]),
  faces: Uint32Array.from([0, 1, 2, 0, 2, 3]),
  meta: { units: 'm' },
});
const same = (a, b) => { assert.equal(a.length, b.length); for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-5, `idx ${i}: ${a[i]} vs ${b[i]}`); };

test('PLY binary + ascii round trip with colours, faces, units', () => {
  for (const format of ['binary_little_endian', 'ascii']) {
    const c = sample();
    const r = readPLY(writePLY(c, { format }));
    same(r.positions, c.positions); same(r.colors, c.colors); same(r.faces, c.faces);
    assert.equal(r.meta.units, 'm');
  }
});

test('PLY big-endian with list property and skipped element', () => {
  const head = 'ply\nformat binary_big_endian 1.0\nelement vertex 2\nproperty double x\nproperty double y\nproperty double z\nproperty uchar quality\nelement extra 1\nproperty list uchar int stuff\nend_header\n';
  const hb = new TextEncoder().encode(head);
  const buf = new Uint8Array(hb.length + 2 * 25 + 1 + 8);
  buf.set(hb);
  const dv = new DataView(buf.buffer);
  let o = hb.length;
  for (const v of [[1, 2, 3], [4, 5, 6]]) { for (const x of v) { dv.setFloat64(o, x, false); o += 8; } dv.setUint8(o++, 9); }
  dv.setUint8(o++, 2); dv.setInt32(o, 7, false); dv.setInt32(o + 4, 8, false);
  const r = readPLY(buf);
  same(r.positions, [1, 2, 3, 4, 5, 6]);
});

test('PLY rejects truncated binary and out-of-range faces', () => {
  const bytes = writePLY(sample());
  assert.throws(() => readPLY(bytes.slice(0, bytes.length - 20)), /truncated/);
  const bad = new TextEncoder().encode('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n3 0 1 2\n');
  assert.throws(() => readPLY(bad), /out of range/);
});

test('OBJ round trip, negative indices, quads triangulated', () => {
  const c = sample();
  const r = readOBJ(writeOBJ(c));
  same(r.positions, c.positions); same(r.faces, c.faces);
  const q = readOBJ('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf -4 -3 -2 -1\n');
  assert.deepEqual(Array.from(q.faces), [0, 1, 2, 0, 2, 3]);
});

test('XYZ/CSV: header skipped, delimiters, unit-range colours', () => {
  const r = readXYZ('x,y,z,r,g,b\n1,2,3,0.5,0.25,1\n4;5;6;0.1;0.2;0.3\n');
  same(r.positions, [1, 2, 3, 4, 5, 6]);
  assert.equal(r.colors[0], 128);
  assert.equal(r.meta.skippedRows, 1);
  const rt = readXYZ(writeXYZ(sample(), { delimiter: ',', header: true }));
  same(rt.positions, sample().positions);
});

test('LAS 1.2 round trip at 0.1 mm quantisation, RGB preserved', () => {
  const c = sample();
  const r = readLAS(writeLAS(c));
  same(r.positions, c.positions);
  assert.deepEqual(Array.from(r.colors), Array.from(c.colors));
  assert.equal(r.meta.upAxis, 'z');
  assert.equal(detectFormat('anything.bin', writeLAS(c)), 'las');
});

test('LAZ is detected and rejected with actionable message', () => {
  const las = writeLAS(sample());
  las[104] |= 0x80;
  assert.equal(detectFormat('x.laz', las), 'laz');
  assert.throws(() => importCloud('x.laz', las), /LAZ.*laszip/s);
});

test('USDZ: aligned uncompressed zip with valid usda', () => {
  const z = writeUSDZ(sample(), { name: 'P-101 scan' });
  const entries = readZip(z);
  assert.equal(entries[0].name, 'scene.usda');
  assert.equal(entries[0].dataOffset % 64, 0, 'USDZ requires 64-byte alignment');
  const usda = new TextDecoder().decode(entries[0].data);
  assert.match(usda, /def Mesh "P_101_scan"/);
  assert.match(usda, /metersPerUnit = 1/);
  const pts = writeUSDA(makeCloud({ positions: [0, 0, 0, 1, 1, 1] }));
  assert.match(pts, /def Points/);
  assert.doesNotMatch(pts, /metersPerUnit/, 'unknown units must not be asserted');
});

test('ZIP: CRC32 known value, round trip, corruption detected', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const z = createZip([{ name: 'a.json', data: '{"x":1}' }, { name: 'b/bin.dat', data: new Uint8Array([1, 2, 3]) }]);
  const e = readZip(z);
  assert.deepEqual(e.map((x) => x.name), ['a.json', 'b/bin.dat']);
  z[e[1].dataOffset] ^= 0xff;
  assert.throws(() => readZip(z), /CRC/);
});

test('RBAC hierarchy and denial', () => {
  const tech = { id: 'u1', role: 'technician' }, rev = { id: 'u2', role: 'reviewer' };
  assert.ok(can(tech, 'scan.capture'));
  assert.ok(!can(tech, 'inspection.review'));
  assert.ok(can(rev, 'scan.capture') && can(rev, 'inspection.review') && !can(rev, 'users.manage'));
  assert.throws(() => assertCan(tech, 'data.delete'), /Permission denied/);
});

test('audit chain verifies and detects tampering / deletion', async () => {
  const chain = [];
  for (let i = 0; i < 5; i++) chain.push(await appendAudit(chain, { actor: 'u1', role: 'engineer', action: 'asset.update', entity: `A-${i}`, details: { i } }));
  assert.deepEqual((await verifyAudit(chain)).ok, true);
  const tampered = chain.map((e) => ({ ...e }));
  tampered[2].details = { i: 99 };
  assert.equal((await verifyAudit(tampered)).brokenAt, 3);
  const deleted = chain.filter((_, i) => i !== 1);
  assert.equal((await verifyAudit(deleted)).ok, false);
  assert.equal(canonical({ b: 1, a: [2, { d: 1, c: 0 }] }), '{"a":[2,{"c":0,"d":1}],"b":1}');
});

test('AES-GCM backup encryption round trip; wrong passphrase fails', async () => {
  const data = new TextEncoder().encode('confidential plant data');
  const enc = await encryptBytes('correct horse battery', data, { iterations: 1000 });
  assert.deepEqual(await decryptBytes('correct horse battery', enc), data);
  await assert.rejects(decryptBytes('wrong passphrase!!', enc), /Decryption failed/);
  await assert.rejects(encryptBytes('short', data), /at least 10/);
});

const goodCmp = { registration: { rmse: 0.001, degenerate: false, weaklyConstrained: false }, deviation: { p95: 0.004, p99: 0.006, maxAbs: 0.02, coverage: 0.95 } };
const author = { id: 'eng1', role: 'engineer' }, reviewer = { id: 'rev1', role: 'reviewer' };

test('QA: no criteria -> incomplete-setup; never "compliant" by default', () => {
  assert.equal(assessCriteria({ comparison: goodCmp, unitsConfirmed: true }).state, 'incomplete-setup');
  assert.equal(assessCriteria({ criteria: { tolerance: 0.01 }, comparison: goodCmp, unitsConfirmed: true }).missing[0], 'criteria.basis');
});

test('QA: evidence gaps are listed (units, registration, coverage, photo)', () => {
  const ins = { criteria: { tolerance: 0.002, basis: 'Client spec X rev B', requiredEvidence: ['photo'] }, comparison: { ...goodCmp, deviation: { ...goodCmp.deviation, coverage: 0.5 }, registration: { rmse: 0.001, weaklyConstrained: true } }, unitsConfirmed: false, observations: [] };
  const a = assessCriteria(ins);
  assert.equal(a.state, 'insufficient-evidence');
  for (const m of ['evidence.unitsConfirmed', 'evidence.registrationAcknowledged', 'evidence.registrationAccuracy', 'evidence.coverage', 'evidence.photo']) assert.ok(a.missing.includes(m), m);
});

test('QA: meets / exceeds stated criteria, pending review until approved', () => {
  const base = { criteria: { tolerance: 0.01, basis: 'Client spec', statistic: 'p99' }, comparison: goodCmp, unitsConfirmed: true, status: 'submitted' };
  const a = assessCriteria(base);
  assert.equal(a.state, 'meets-criteria'); assert.equal(a.pendingReview, true);
  assert.equal(assessCriteria({ ...base, criteria: { ...base.criteria, statistic: 'maxAbs' } }).state, 'exceeds-criteria');
});

test('QA workflow: separation of duties, rejection comment, role checks', () => {
  let ins = { id: 'I1', status: 'draft', createdBy: 'eng1', criteria: { tolerance: 0.01, basis: 'spec' } };
  assert.throws(() => transition(ins, 'submit', { id: 't', role: 'technician' }), /cannot submit/);
  ins = transition(ins, 'submit', author);
  assert.equal(ins.status, 'submitted');
  assert.throws(() => transition(ins, 'approve', { id: 'eng1', role: 'admin' }), /Separation of duties/);
  assert.throws(() => transition(ins, 'reject', reviewer), /requires a comment/);
  assert.deepEqual(allowedActions(ins, reviewer).sort(), ['approve', 'reject']);
  ins = transition(ins, 'approve', reviewer);
  assert.equal(ins.status, 'approved');
  assert.equal(ins.history.length, 2);
  assert.throws(() => transition({ status: 'draft', createdBy: 'eng1' }, 'submit', author), /criteria/);
});

test('IFC: GUIDs, STEP strings (Arabic), reals, hierarchy', () => {
  const g = ifcGuid('asset:1');
  assert.equal(g.length, 22); assert.match(g, /^[0-3][0-9A-Za-z_$]{21}$/);
  assert.equal(ifcGuid('asset:1'), g); assert.notEqual(ifcGuid('asset:2'), g);
  assert.equal(stepString("O'Neil"), "'O''Neil'");
  assert.equal(stepString('مضخة'), "'\\X2\\0645\\X0\\\\X2\\0636\\X0\\\\X2\\062E\\X0\\\\X2\\0629\\X0\\'");
  assert.equal(stepReal(1), '1.'); assert.equal(stepReal(1e-5), '0.00001'); assert.equal(stepReal(1e-7), '1.E-7'); assert.equal(stepReal(-2.5e21), '-2.5E+21');
  const { text } = exportIFC(twinFixture());
  assert.match(text, /FILE_SCHEMA\(\('IFC4'\)\);/);
  assert.equal((text.match(/IFCBUILDINGELEMENTPROXY\(/g) || []).length, 3);
  assert.match(text, /IFCCIRCLEPROFILEDEF/);
  assert.match(text, /scan units unknown/);
});
