// Writes RealityTwin exports to <dir> for validation by reference libraries,
// and (mode "read") reads files produced by those libraries back.
import fs from 'node:fs';
import path from 'node:path';
import { writePLY } from '../../web/src/core/formats/ply.js';
import { writeLAS } from '../../web/src/core/formats/las.js';
import { writeUSDZ } from '../../web/src/core/formats/usdz.js';
import { writeOBJ } from '../../web/src/core/formats/text.js';
import { importCloud } from '../../web/src/core/formats/index.js';
import { createZip } from '../../web/src/core/zip.js';
import { exportIFC } from '../../web/src/core/ifc.js';
import { syntheticCylinder } from '../../web/src/core/synthetic.js';
import { twinFixture } from '../fixtures/twin.mjs';

const [mode, dir] = process.argv.slice(2);
if (mode === 'write') {
  const c = syntheticCylinder({ n: 5000, seed: 77 });
  c.colors = new Uint8Array(c.count * 3).map((_, i) => (i * 37) % 256);
  const mesh = { ...c, faces: Uint32Array.from([0, 1, 2, 2, 3, 4]) };
  fs.writeFileSync(path.join(dir, 'rt_binary.ply'), writePLY(mesh));
  fs.writeFileSync(path.join(dir, 'rt_ascii.ply'), writePLY(mesh, { format: 'ascii' }));
  fs.writeFileSync(path.join(dir, 'rt.las'), writeLAS(c));
  fs.writeFileSync(path.join(dir, 'rt.obj'), writeOBJ(mesh));
  fs.writeFileSync(path.join(dir, 'rt_points.usdz'), writeUSDZ(c, { name: 'Points' }));
  fs.writeFileSync(path.join(dir, 'rt_mesh.usdz'), writeUSDZ(mesh, { name: 'Mesh' }));
  fs.writeFileSync(path.join(dir, 'rt.zip'), createZip([{ name: 'workspace.json', data: '{"ok":true}' }, { name: 'blobs/a.bin', data: new Uint8Array([1, 2, 3]) }]));
  fs.writeFileSync(path.join(dir, 'rt.ifc'), exportIFC(twinFixture(), { timestamp: '2026-01-01T00:00:00Z' }).text);
  fs.writeFileSync(path.join(dir, 'expected.json'), JSON.stringify({
    count: c.count, first: Array.from(c.positions.slice(0, 6)), sum: c.positions.reduce((s, v) => s + v, 0), colors: Array.from(c.colors.slice(0, 6)),
  }));
  console.log('fixtures written');
} else if (mode === 'read') {
  const exp = JSON.parse(fs.readFileSync(path.join(dir, 'py_expected.json'), 'utf8'));
  for (const f of ['py_binary.ply', 'py_bigendian.ply', 'py_ascii.ply', 'py_14_pf7.las', 'py_12_pf0.las']) {
    const cl = importCloud(f, new Uint8Array(fs.readFileSync(path.join(dir, f))));
    if (cl.count !== exp.count) throw new Error(`${f}: count ${cl.count} != ${exp.count}`);
    const origin = cl.meta.origin || [0, 0, 0];
    for (let i = 0; i < 6; i++) {
      const v = cl.positions[i] + origin[i % 3];
      const want = f.endsWith('.las') ? exp.first_las[i] : exp.first[i];
      if (Math.abs(v - want) > 1e-3) throw new Error(`${f}: coord ${i} ${v} != ${want}`);
    }
    if (f.includes('pf7') && cl.colors[0] !== exp.colors[0]) throw new Error(`${f}: colour mismatch ${cl.colors[0]} vs ${exp.colors[0]}`);
    console.log(`read OK ${f} (${cl.count} pts${cl.colors ? ', rgb' : ''})`);
  }
}
