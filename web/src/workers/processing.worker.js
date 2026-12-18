// Module worker: all heavy geometry runs off the UI thread.
import { importCloud, exportCloud } from '../core/formats/index.js';
import { analyzeScan, compareScans } from '../core/processing/pipeline.js';
import { syntheticCylinder, syntheticVesselAssembly, syntheticRoom, rigidlyMove } from '../core/synthetic.js';
import { makeCloud } from '../core/pointcloud.js';

const revive = (c) => makeCloud({ positions: c.positions, colors: c.colors || null, normals: c.normals || null, faces: c.faces || null, meta: c.meta || {} });
const pack = (c) => ({ positions: c.positions, colors: c.colors, normals: c.normals, faces: c.faces, meta: c.meta, count: c.count });
const transfers = (...arrs) => arrs.filter((a) => a && a.buffer).map((a) => a.buffer);

const SYNTH = {
  vessel: () => syntheticVesselAssembly({ n: 60000, noise: 0.0015, seed: 101 }),
  'vessel-dented': () => rigidlyMove(syntheticVesselAssembly({ n: 55000, noise: 0.0015, seed: 102, dent: { depth: 0.025, theta: 2.2, h: -0.4, sigma: 0.14 } }), { angleDeg: 3, t: [0.04, 0.0, -0.03] }).cloud,
  'vessel-partial': () => syntheticCylinder({ radius: 1.0, length: 3, n: 25000, arcDeg: 200, noise: 0.002, seed: 103, center: [0, 1.5, 0] }),
  room: () => syntheticRoom({ n: 40000 }),
};

self.onmessage = async (e) => {
  const { id, type, payload } = e.data;
  const progress = (stage) => self.postMessage({ id, progress: stage });
  try {
    let result, transfer = [];
    if (type === 'import') {
      const c = importCloud(payload.name, new Uint8Array(payload.bytes), payload.meta || {});
      result = pack(c); transfer = transfers(c.positions, c.colors, c.normals, c.faces);
    } else if (type === 'analyze') {
      result = analyzeScan(revive(payload.cloud), { tag: payload.tag, progress });
    } else if (type === 'compare') {
      const r = compareScans(revive(payload.scan), revive(payload.reference), { tolerance: payload.tolerance, progress });
      result = r; transfer = transfers(r.alignedPositions, r.deviation.distances);
    } else if (type === 'export') {
      const { bytes, mime } = exportCloud(revive(payload.cloud), payload.fmt, payload.opts || {});
      result = { bytes, mime }; transfer = [bytes.buffer];
    } else if (type === 'synthetic') {
      const c = SYNTH[payload.kind]();
      result = pack(c); transfer = transfers(c.positions);
    } else throw new Error(`unknown job ${type}`);
    self.postMessage({ id, result }, transfer);
  } catch (err) {
    self.postMessage({ id, error: err.message || String(err) });
  }
};
