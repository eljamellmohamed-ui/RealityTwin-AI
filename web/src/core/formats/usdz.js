// USDZ export (ASCII USD layer packaged in an aligned, uncompressed zip).
// Meshes -> UsdGeomMesh with displayColor; point clouds -> UsdGeomPoints.
// metersPerUnit is written only when units are known.
// STATUS: production-candidate — validated by opening the output with Pixar's
// `usd-core` (pxr.Usd) in tests/interop. Apple Quick Look renders UsdGeomMesh;
// it does NOT render UsdGeomPoints, so point clouds are viewable in USD tools
// (usdview, Blender, Omniverse) but not in Quick Look.
import { createZip } from '../zip.js';
import { UNIT_TO_M } from '../pointcloud.js';

const f = (v) => (Number.isFinite(v) ? +v.toPrecision(7) : 0);

export function writeUSDA(cloud, { name = 'RealityTwinScan', pointWidth = 0.005 } = {}) {
  const safe = name.replace(/[^A-Za-z0-9_]/g, '_').replace(/^([0-9])/, '_$1') || 'Scan';
  const mpu = UNIT_TO_M[cloud.meta.units];
  const up = (cloud.meta.upAxis || 'y').toUpperCase() === 'Z' ? 'Z' : 'Y';
  const pts = [];
  for (let i = 0; i < cloud.count; i++) pts.push(`(${f(cloud.positions[i * 3])}, ${f(cloud.positions[i * 3 + 1])}, ${f(cloud.positions[i * 3 + 2])})`);
  const cols = [];
  if (cloud.colors) for (let i = 0; i < cloud.count; i++)
    cols.push(`(${f(cloud.colors[i * 3] / 255)}, ${f(cloud.colors[i * 3 + 1] / 255)}, ${f(cloud.colors[i * 3 + 2] / 255)})`);
  const head = [
    '#usda 1.0', '(',
    `    defaultPrim = "${safe}"`,
    mpu ? `    metersPerUnit = ${mpu}` : null,
    `    upAxis = "${up}"`,
    '    doc = "Exported by RealityTwin AI 3.0"',
    ')', '',
  ].filter((l) => l !== null);
  const body = [];
  if (cloud.faces && cloud.faces.length) {
    const nf = cloud.faces.length / 3;
    body.push(
      `def Mesh "${safe}"`, '{',
      `    int[] faceVertexCounts = [${new Array(nf).fill(3).join(', ')}]`,
      `    int[] faceVertexIndices = [${Array.from(cloud.faces).join(', ')}]`,
      `    point3f[] points = [${pts.join(', ')}]`,
      '    uniform token subdivisionScheme = "none"',
      '    uniform bool doubleSided = 1',
    );
    if (cols.length) body.push(`    color3f[] primvars:displayColor = [${cols.join(', ')}] (`, '        interpolation = "vertex"', '    )');
    body.push('}');
  } else {
    body.push(
      `def Points "${safe}"`, '{',
      `    point3f[] points = [${pts.join(', ')}]`,
      `    float[] widths = [${pointWidth}] (`, '        interpolation = "constant"', '    )',
    );
    if (cols.length) body.push(`    color3f[] primvars:displayColor = [${cols.join(', ')}] (`, '        interpolation = "vertex"', '    )');
    body.push('}');
  }
  return head.join('\n') + '\n' + body.join('\n') + '\n';
}

export function writeUSDZ(cloud, opts = {}) {
  const usda = writeUSDA(cloud, opts);
  return createZip([{ name: 'scene.usda', data: usda }], { align: 64 });
}
