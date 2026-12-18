# 01 — Technical audit of RealityTwin AI 2.0 Pro

Scope: the uploaded `RealityTwin_AI_2.0_Pro.zip` (`index.html` 41 KB single-file PWA, `sw.js`,
`manifest.webmanifest`, `README_AR.txt`, `ios/RealityTwinAR/RealityTwinARApp.swift` 102 lines,
`sample_point_cloud.ply` 8-vertex cube). Each finding was checked by reading the code and, where
marked ▶, by running it (the 2.0 app is also used as a live fixture by `tests/e2e/migration.e2e.mjs`).

## What 2.0 does well (kept in 3.0)

| 2.0 capability | 3.0 status |
|---|---|
| Local-first IndexedDB storage, no account, offline PWA shell | Kept; split into per-entity stores with audited atomic writes |
| Asset register (P-101 pump, V-201 vessel, T-301 tank, S-401 separator, custom assets) | Kept; now part of Projects → Facilities → Areas → Systems → Assets |
| PLY (ASCII) / OBJ / XYZ / CSV import, 3-D view | Kept and extended (binary PLY, LAS, mesh faces, 1.5 M-point display) |
| Field "sessions" linked to assets | Migrated as field-log entries, shown in the Capture lens |
| QA/QC record between two sessions | Replaced by a criteria-based inspection workflow; 2.0 records migrated as draft inspections |
| PLY / CSV / JSON export, printable report | Kept and extended (LAS, USDZ, IFC4, provenance report) |
| Honest README ("prototype, not certified survey") | Kept as a principle (capability status doc, evidence grammar in the UI) |

All 2.0 data is migrated non-destructively (▶ verified: 2.0 DB byte-identical after migration).

## Defects and risks found

| # | Area | Finding | Severity | 3.0 resolution |
|---|---|---|---|---|
| A1 | Formats | Binary PLY shows a "supported" toast but the parser returns without loading anything — a false capability claim. | High | Binary LE/BE PLY implemented; verified against Python `plyfile` both directions. |
| A2 | Robustness | `Math.min(...points)` / spread over all coordinates → `RangeError: Maximum call stack size exceeded` on clouds of a few hundred thousand points. | High | Loop-based bounds; worker-side processing; tested with 120 k–1.5 M points. |
| A3 | Rendering | Canvas-2D renderer, hard cap of 22 000 drawn points, no depth, no picking. | High | three.js WebGL Stage, stride LOD to 1.5 M points, ray picking for measurement/annotation. |
| A4 | Measurement | Only an axis-aligned bounding box in file units; units never recorded. Presented as dimensions. | High | Units tracked as *unknown* until a person confirms; PCA oriented box, RANSAC cylinder/plane fits with method, uncertainty and confidence on every value. |
| A5 | QA/QC | "Comparison" is a free-text note between two sessions; no geometry, no criteria. Wording could be read as an analysis. | High | ICP registration + signed deviation + anomaly regions; acceptance states only when tolerance *and* basis are entered by a person; reviewer separation of duties. |
| A6 | Storage | Whole workspace in one IndexedDB key (`state`) rewritten on every change → O(n) writes, risk of total loss on a failed write. | Medium | Per-entity object stores; one transaction per change including its audit entry. |
| A7 | Offline | Backup ZIP depends on JSZip loaded from a CDN → backup silently unavailable offline (▶ reproduced with network blocked). | Medium | Built-in ZIP writer/reader with CRC check; optional AES-256-GCM encryption. |
| A8 | Security | No users, roles, audit trail or encryption. | Medium | Roles (technician/engineer/reviewer/admin), SHA-256 hash-chained audit, encrypted backups. Client-side RBAC is documented as *not* a security boundary (see 05_SECURITY). |
| A9 | iOS | `RealityTwinARApp.swift`: ARKit `meshWithClassification` session only; `exportMesh` is an empty stub; anchors array mutated from the ARSession delegate thread while read by SwiftUI (data race); no depth capture, no file output. | High | New native app: LiDAR depth fusion + mesh export to PLY with sidecar provenance; shared tested Swift core; main-actor state, dedicated processing queue. |
| A10 | Integration | Web app and iOS starter share nothing; no path from a capture into the workspace. | Medium | iOS app hosts the same web workspace and hands captures to it through a JS bridge. |
| A11 | Accessibility / i18n | English-only UI; Arabic only in the README. | Medium | Full EN/AR dictionaries, RTL layout with logical CSS properties, Arabic fonts vendored. |
| A12 | Service worker | Caches a fixed list; old caches never versioned by content. | Low | Generated precache manifest with content hash version. |

## Architecture decision summary

* **Keep the web workspace as the primary shared UI** (iPhone, iPad, desktop from one codebase), but
  move all geometry into a tested, framework-free core (`web/src/core`) running in a Web Worker.
* **Native iOS for capture only** — LiDAR, ARKit and sensor access are not available to a PWA. The
  app embeds the same workspace so users do not switch tools; capture geometry is shared with a
  Swift package that is unit-tested on Linux.
* **Evidence before automation** — every automated output is labelled measured / suggested /
  verified / unknown; nothing becomes "verified" without a named person's action in the audit log.
