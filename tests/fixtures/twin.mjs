// Shared digital-twin fixture for IFC tests.
export function twinFixture() {
  return {
    project: { id: 'p1', name: 'North Field Expansion' },
    facilities: [{ id: 'f1', name: 'CPF-1', location: 'Block 7' }],
    areas: [{ id: 'a1', facilityId: 'f1', name: 'Separation Area' }],
    systems: [{ id: 's1', areaId: 'a1', name: 'Separation train', code: 'SEP' }],
    assets: [
      { id: 'x1', systemId: 's1', tag: 'V-201', name: 'Pressure Vessel', type: 'vessel', typeSource: 'ai-confirmed', geometry: { units: 'm', cylinder: { center: [0, 2, 0], axis: [0, 1, 0], radius: 1.0, length: 4 } }, evidence: { FitRMS_m: 0.0018, AngularCoverage: 0.92 } },
      { id: 'x2', systemId: 's1', tag: 'P-101', name: 'مضخة العملية', type: 'pump', geometry: { units: 'm', obb: { center: [3, 0.5, 1], axes: [[1, 0, 0], [0, 0, 1], [0, 1, 0]], extents: [1.2, 0.6, 1.0] } } },
      { id: 'x3', systemId: 's1', tag: 'T-301', name: 'Tank', type: 'tank', geometry: { units: 'unknown', cylinder: { center: [0, 0, 0], axis: [0, 1, 0], radius: 5, length: 8 } } },
    ],
  };
}
