#!/usr/bin/env bash
# Cross-implementation check: PLY written by the Swift core (iOS app) must be read
# identically by the web reader and by Python plyfile. Requires Docker (swift:6.0-jammy).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$(mktemp -d)"
docker run --rm -e RT_INTEROP_OUT=/out -v "$ROOT/ios/Packages/RealityTwinCore":/pkg -v "$OUT":/out -w /pkg swift:6.0-jammy \
  swift test --filter InteropFixtureTests >/dev/null
node --input-type=module -e "
import { readFileSync } from 'node:fs';
import { readPLY } from '$ROOT/web/src/core/formats/ply.js';
const c = readPLY(new Uint8Array(readFileSync('$OUT/swift_written.ply')));
const ok = c.count === 4 && c.positions[7] === 2.25 && c.colors[3*3+2] === 30 && c.faces.length === 6 && c.meta.units === 'm';
if (!ok) { console.error('web reader mismatch', c); process.exit(1); }
console.log('web reader: OK (4 pts, colors, faces, units m)');"
"$ROOT/.venv/bin/python" -I -c "
from plyfile import PlyData
p = PlyData.read('$OUT/swift_written.ply'); v = p['vertex']
assert len(v) == 4 and abs(v['y'][2] - 2.25) < 1e-9 and list(v['confidence']) == [2, 2, 1, 0]
assert [list(f) for f in p['face']['vertex_indices']] == [[0, 1, 2], [0, 2, 3]]
print('plyfile: OK (confidence property, faces)')"
rm -rf "$OUT"
echo "SWIFT PLY INTEROP PASSED"
