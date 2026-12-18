// IFC4 (ISO 16739-1:2018) STEP-file export of the digital-twin hierarchy.
//   Project -> IfcProject; Facility -> IfcSite; Area -> IfcBuilding (ObjectType
//   'Process Area'); one IfcBuildingStorey 'Grade' per area; Asset ->
//   IfcBuildingElementProxy (ObjectType = asset type) contained in the storey;
//   System -> IfcSystem via IfcRelAssignsToGroup; metadata -> Pset 'RT_AssetData'
//   + 'RT_ScanEvidence'.
// Geometry: fitted cylinder -> IfcExtrudedAreaSolid of IfcCircleProfileDef;
// otherwise oriented box -> IfcRectangleProfileDef extrusion. Geometry is ONLY
// written when the scan's units are known (converted to metres); otherwise the
// element is exported without a body and a property says why.
// Coordinates: RealityTwin scans are Y-up (ARKit); IFC is Z-up. (x,y,z)->(x,-z,y).
// STATUS: production-candidate for asset-register exchange; validated by parsing
// with IfcOpenShell (schema check, psets, geometry tessellation) in tests/interop.
// It is NOT a substitute for authored BIM objects (no MEP connectivity/ports).
import { UNIT_TO_M } from './pointcloud.js';

const B64 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';

/** Deterministic 128-bit hash (two FNV-1a 64 variants) -> IFC compressed GUID. */
export function ifcGuid(seed) {
  const bytes = new Uint8Array(16);
  let h1 = 0xcbf29ce484222325n, h2 = 0x84222325cbf29ce4n;
  const P = 0x100000001b3n, M = (1n << 64n) - 1n;
  for (const ch of String(seed)) {
    const c = BigInt(ch.codePointAt(0));
    h1 = ((h1 ^ c) * P) & M;
    h2 = ((h2 ^ (c + 0x9en)) * P) & M;
  }
  for (let i = 0; i < 8; i++) { bytes[i] = Number((h1 >> BigInt(i * 8)) & 0xffn); bytes[8 + i] = Number((h2 >> BigInt(i * 8)) & 0xffn); }
  bytes[6] = (bytes[6] & 0x0f) | 0x40; bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 v4 layout
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = '';
  for (let i = 0; i < 22; i++) { out = B64[Number(n & 63n)] + out; n >>= 6n; }
  return out;
}

/** STEP string literal with ISO 10303-21 escaping (\X2\ for non-ASCII). */
export function stepString(s) {
  if (s === null || s === undefined || s === '') return '$';
  let out = '';
  for (const ch of String(s)) {
    const cp = ch.codePointAt(0);
    if (ch === "'") out += "''";
    else if (ch === '\\') out += '\\\\';
    else if (cp >= 32 && cp <= 126) out += ch;
    else if (cp <= 0xffff) out += `\\X2\\${cp.toString(16).toUpperCase().padStart(4, '0')}\\X0\\`;
    else out += `\\X4\\${cp.toString(16).toUpperCase().padStart(8, '0')}\\X0\\`;
  }
  return `'${out}'`;
}

export function stepReal(v) {
  if (!Number.isFinite(v)) throw new Error('IFC: non-finite real');
  const s = (+v.toPrecision(12)).toString().toUpperCase();
  if (s.includes('E')) { const [m, e] = s.split('E'); return (m.includes('.') ? m : m + '.') + 'E' + e; }
  return s.includes('.') ? s : s + '.';
}

const toIfc = (p) => [p[0], -p[2], p[1]]; // Y-up -> Z-up

class Writer {
  constructor() { this.lines = []; this.n = 0; }
  add(entity) { this.n += 1; this.lines.push(`#${this.n}=${entity};`); return `#${this.n}`; }
}

const pt = (w, c) => w.add(`IFCCARTESIANPOINT((${c.map(stepReal).join(',')}))`);
const dir = (w, c) => w.add(`IFCDIRECTION((${c.map(stepReal).join(',')}))`);

/**
 * twin: { project, facilities[], areas[], systems[], assets[], scans[] }
 * asset.geometry (optional): from scan analysis — { cylinder:{center,axis,radius,length} | obb:{center,axes,extents}, units }
 */
export function exportIFC(twin, { author = 'RealityTwin AI', organization = 'RealityTwin', timestamp = new Date().toISOString() } = {}) {
  const w = new Writer();
  const gid = (k) => stepString(ifcGuid(k));
  const origin = pt(w, [0, 0, 0]);
  const zDir = dir(w, [0, 0, 1]), xDir = dir(w, [1, 0, 0]);
  const worldAxis = w.add(`IFCAXIS2PLACEMENT3D(${origin},${zDir},${xDir})`);
  const ctx = w.add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${worldAxis},$)`);
  const body = w.add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${ctx},$,.MODEL_VIEW.,$)`);
  const lenU = w.add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)');
  const angU = w.add('IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)');
  const areaU = w.add('IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)');
  const volU = w.add('IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)');
  const units = w.add(`IFCUNITASSIGNMENT((${lenU},${angU},${areaU},${volU}))`);
  const P = twin.project;
  const project = w.add(`IFCPROJECT(${gid('project:' + P.id)},$,${stepString(P.name)},${stepString(P.description || '')},$,$,$,(${ctx}),${units})`);

  const placement = (rel) => w.add(`IFCLOCALPLACEMENT(${rel || '$'},${worldAxis})`);
  const sitePl = placement(null);
  const storeyOf = new Map();
  const sites = [];
  for (const f of twin.facilities) {
    const site = w.add(`IFCSITE(${gid('site:' + f.id)},$,${stepString(f.name)},${stepString(f.location || '')},$,${sitePl},$,$,.ELEMENT.,$,$,$,$,$)`);
    sites.push(site);
    const bldgs = [];
    for (const a of twin.areas.filter((x) => x.facilityId === f.id)) {
      const bpl = placement(sitePl);
      const b = w.add(`IFCBUILDING(${gid('area:' + a.id)},$,${stepString(a.name)},$,'Process Area',${bpl},$,$,.ELEMENT.,$,$,$)`);
      const spl = placement(bpl);
      const s = w.add(`IFCBUILDINGSTOREY(${gid('storey:' + a.id)},$,'Grade',$,$,${spl},$,$,.ELEMENT.,0.)`);
      w.add(`IFCRELAGGREGATES(${gid('agg-b:' + a.id)},$,$,$,${b},(${s}))`);
      storeyOf.set(a.id, { storey: s, placement: spl });
      bldgs.push(b);
    }
    if (bldgs.length) w.add(`IFCRELAGGREGATES(${gid('agg-s:' + f.id)},$,$,$,${site},(${bldgs.join(',')}))`);
  }
  if (sites.length) w.add(`IFCRELAGGREGATES(${gid('agg-p:' + P.id)},$,$,$,${project},(${sites.join(',')}))`);

  const systemArea = new Map(twin.systems.map((s) => [s.id, s.areaId]));
  const containment = new Map();
  const systemMembers = new Map();
  const skipped = [];
  for (const a of twin.assets) {
    const areaId = a.areaId || systemArea.get(a.systemId);
    const st = storeyOf.get(areaId);
    if (!st) { skipped.push({ tag: a.tag, reason: 'no area' }); continue; }
    const pl = placement(st.placement);
    let shape = '$';
    let geomNote = 'No geometry: no analysed scan linked';
    const g = a.geometry;
    const f = g ? UNIT_TO_M[g.units] : null;
    if (g && !f) geomNote = 'No geometry: scan units unknown — confirm units to export geometry';
    if (g && f && g.cylinder) {
      const c = g.cylinder;
      const ax = toIfc(c.axis);
      const base = toIfc(c.center.map((v, i) => (v - (c.axis[i] * c.length) / 2) * f));
      const ref = Math.abs(ax[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const rx = [ref[1] * ax[2] - ref[2] * ax[1], ref[2] * ax[0] - ref[0] * ax[2], ref[0] * ax[1] - ref[1] * ax[0]];
      const l = Math.hypot(...rx);
      const pos3 = w.add(`IFCAXIS2PLACEMENT3D(${pt(w, base)},${dir(w, ax)},${dir(w, rx.map((v) => v / l))})`);
      const prof = w.add(`IFCCIRCLEPROFILEDEF(.AREA.,'Fitted shell',${w.add(`IFCAXIS2PLACEMENT2D(${w.add('IFCCARTESIANPOINT((0.,0.))')},$)`)},${stepReal(c.radius * f)})`);
      const solid = w.add(`IFCEXTRUDEDAREASOLID(${prof},${pos3},${dir(w, [0, 0, 1])},${stepReal(c.length * f)})`);
      const rep = w.add(`IFCSHAPEREPRESENTATION(${body},'Body','SweptSolid',(${solid}))`);
      shape = w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${rep}))`);
      geomNote = 'Cylinder fitted to scan (RANSAC); indicative as-built envelope';
    } else if (g && f && g.obb) {
      const o = g.obb;
      const ax = o.axes.map(toIfc);
      const zAx = ax[2], xAx = ax[0];
      const base = toIfc(o.center.map((v, i) => (v - (o.axes[2][i] * o.extents[2]) / 2) * f));
      const pos3 = w.add(`IFCAXIS2PLACEMENT3D(${pt(w, base)},${dir(w, zAx)},${dir(w, xAx)})`);
      const prof = w.add(`IFCRECTANGLEPROFILEDEF(.AREA.,'Oriented bounds',${w.add(`IFCAXIS2PLACEMENT2D(${w.add('IFCCARTESIANPOINT((0.,0.))')},$)`)},${stepReal(o.extents[0] * f)},${stepReal(o.extents[1] * f)})`);
      const solid = w.add(`IFCEXTRUDEDAREASOLID(${prof},${pos3},${dir(w, [0, 0, 1])},${stepReal(Math.max(o.extents[2] * f, 1e-4))})`);
      const rep = w.add(`IFCSHAPEREPRESENTATION(${body},'Body','SweptSolid',(${solid}))`);
      shape = w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${rep}))`);
      geomNote = 'Oriented bounding box of scan; indicative envelope only';
    }
    const el = w.add(`IFCBUILDINGELEMENTPROXY(${gid('asset:' + a.id)},$,${stepString(a.name)},${stepString(a.description || '')},${stepString(a.type || 'unknown')},${pl},${shape},${stepString(a.tag)},.NOTDEFINED.)`);
    if (!containment.has(st.storey)) containment.set(st.storey, []);
    containment.get(st.storey).push(el);
    if (a.systemId) { if (!systemMembers.has(a.systemId)) systemMembers.set(a.systemId, []); systemMembers.get(a.systemId).push(el); }

    const props = [
      ['Tag', 'IFCIDENTIFIER', a.tag], ['AssetType', 'IFCLABEL', a.type || 'unknown'],
      ['AssetTypeSource', 'IFCLABEL', a.typeSource || 'user'], ['Status', 'IFCLABEL', a.status || ''],
      ['GeometrySource', 'IFCTEXT', geomNote],
    ].filter((p) => p[2] !== undefined && p[2] !== null && p[2] !== '');
    const propRefs = props.map(([n, t, v]) => w.add(`IFCPROPERTYSINGLEVALUE(${stepString(n)},$,${t}(${stepString(v)}),$)`));
    const ps = w.add(`IFCPROPERTYSET(${gid('pset:' + a.id)},$,'RT_AssetData',$,(${propRefs.join(',')}))`);
    w.add(`IFCRELDEFINESBYPROPERTIES(${gid('relps:' + a.id)},$,$,$,(${el}),${ps})`);
    if (a.evidence) {
      const ev = Object.entries(a.evidence).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) =>
        typeof v === 'number' ? w.add(`IFCPROPERTYSINGLEVALUE(${stepString(k)},$,IFCREAL(${stepReal(v)}),$)`) : w.add(`IFCPROPERTYSINGLEVALUE(${stepString(k)},$,IFCTEXT(${stepString(String(v))}),$)`));
      if (ev.length) {
        const ps2 = w.add(`IFCPROPERTYSET(${gid('pset-ev:' + a.id)},$,'RT_ScanEvidence',$,(${ev.join(',')}))`);
        w.add(`IFCRELDEFINESBYPROPERTIES(${gid('relps-ev:' + a.id)},$,$,$,(${el}),${ps2})`);
      }
    }
  }
  for (const [storey, els] of containment) w.add(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${gid('contain:' + storey)},$,$,$,(${els.join(',')}),${storey})`);
  for (const s of twin.systems) {
    const els = systemMembers.get(s.id);
    const sys = w.add(`IFCSYSTEM(${gid('system:' + s.id)},$,${stepString(s.name)},${stepString(s.code || '')},$)`);
    if (els && els.length) w.add(`IFCRELASSIGNSTOGROUP(${gid('grp:' + s.id)},$,$,$,(${els.join(',')}),$,${sys})`);
  }
  const header = [
    'ISO-10303-21;', 'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');",
    `FILE_NAME(${stepString(`${P.name}.ifc`)},${stepString(timestamp.slice(0, 19))},(${stepString(author)}),(${stepString(organization)}),'RealityTwin AI 3.0','RealityTwin AI 3.0','');`,
    "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  ];
  return { text: header.join('\n') + '\n' + w.lines.join('\n') + '\nENDSEC;\nEND-ISO-10303-21;\n', skipped };
}
