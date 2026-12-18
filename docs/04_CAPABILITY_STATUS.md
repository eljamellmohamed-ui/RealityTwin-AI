# 04 — Capability status: implemented vs pending

Legend: **Production-ready** = implemented, tested here, no known gaps for its stated scope ·
**Implemented, tested** = works and is tested, but needs field validation or hardening ·
**Implemented, not testable here** = code written, cannot be compiled/run in this environment ·
**Experimental** · **Designed** = specification only · **Not implemented**.

"Tested" refers to the suites in `tests/` (45 unit tests, interop suite against reference libraries,
2 browser end-to-end tests, 15 Swift XCTests, Swift→web/plyfile PLY check), all passing at the time of
writing. Field accuracy against real LiDAR captures has **not** been measured.

## Reality capture

| Capability | Status | Evidence / limitation |
|---|---|---|
| Native LiDAR depth capture (ARKit sceneDepth → fused voxels) | Compiles; not yet run on a device | The whole app compiles for iPhone (arm64, Release) on GitHub's macOS runners with no compiler warnings (`.github/workflows/ios.yml`); RealityTwinCore's 15 XCTests pass on macOS and Linux. Not yet run on an iPhone: needs signing (TestFlight or a free Apple ID). |
| ARKit mesh (ARMeshAnchor) export to PLY | Implemented, not testable here | Same as above. ARKit classifications are room-scale (wall/floor/…), not equipment classes. |
| Capture HUD (tracking, thermal, confidence/range hints, autosave checkpoints) | Implemented, not testable here | |
| Web app capture | Not possible | Browsers have no LiDAR access; the web app imports files. Shown as such in the UI. |
| USDZ from native capture via ModelIO | Not implemented | Web exports USDZ from any scan. |

## Formats (import / export)

| Format | Import | Export | Verified against |
|---|---|---|---|
| PLY ascii / binary LE / binary BE (+colour, normals, faces) | ✅ | ✅ (binary LE, ascii) | Python `plyfile` both directions; Swift core both directions |
| OBJ (v, f) | ✅ | ✅ | unit round-trip only (materials ignored) |
| XYZ / CSV / TXT | ✅ | ✅ | unit tests |
| LAS 1.0–1.4, point formats 0–10 | ✅ | ✅ (1.2, PDF 2) | `laspy` 2.7 both directions (incl. 1.4 PDF 7 RGB) |
| LAZ | ❌ refused with message | ❌ | LASzip not bundled |
| USDZ | ❌ | ✅ points or mesh | `pxr` UsdValidation: no errors; zip alignment checked |
| IFC4 | ❌ | ✅ hierarchy, assets, property sets, simple geometry | IfcOpenShell 0.9 schema validation clean; geometry tessellates |
| E57, RCP/RCS, DWG, NWD | ❌ | ❌ | not implemented (see roadmap) |

## Processing

| Capability | Status |
|---|---|
| Voxel downsample, SOR / radius outlier removal, normals, OBB, spacing | Implemented, tested |
| RANSAC plane / cylinder / sphere, sequential planes | Implemented, tested on synthetic ground truth |
| ICP point-to-point and point-to-plane, observability (degeneracy) analysis | Implemented, tested (recovers 3.00° / 50 mm motion; flags rotation-symmetric cases) |
| Signed deviation, coverage, histogram, anomaly regions | Implemented, tested (25 mm dent detected at −25 ± 6 mm) |
| Scan quality verdict | Implemented, tested; thresholds are engineering defaults, **not** calibrated against field data |
| Accuracy of a scan | **Not claimed.** Uncertainties shown are indicative (noise/spacing/fit-based), not a calibration. |
| Mesh reconstruction from points (Poisson etc.) | Not implemented; meshes come from ARKit or imported files |

## Assets, AI, twin

| Capability | Status |
|---|---|
| Hierarchy Project→Facility→Area→System→Asset, search | Implemented, tested |
| Asset-type suggestion (rule-based geometry + tag prefix), human confirm/reject/set | Implemented, tested. **Not machine learning.** Confidence capped at 0.85. |
| ML/vision recognition (Core ML / point-cloud network) | Designed (03_ARCHITECTURE) — needs labelled data |
| Grounded assistant (local, EN/AR, sources cited) | Implemented, tested |
| External AI via relay (Claude) | Implemented, **not live-tested** (no API credential here). Consent, packet preview, redaction, audit and request validation are tested. |
| Scan-to-BIM: IFC4 proxies with fitted cylinder / OBB geometry | Implemented, tested. Simplified geometry only; not a BIM model. |
| Revit / Navisworks / AutoCAD / P6 direct integration | Not implemented (IFC/LAS/CSV hand-off only) |

## QA/QC, security, platform

| Capability | Status |
|---|---|
| Inspections, criteria (tolerance + statistic + basis), evidence rules, observations with 3-D pins and photos | Implemented, tested |
| Draft → submitted → approved/rejected, separation of duties, mandatory rejection comment | Implemented, tested |
| Report (HTML, printable, provenance, limitations, audit excerpt) | Implemented, tested |
| Roles and permissions | Implemented, tested — **client-side only, not a security boundary** |
| Hash-chained audit log + verification | Implemented, tested (tamper-evident on this device, not tamper-proof) |
| Encrypted backup (PBKDF2-SHA256 310 k + AES-256-GCM), restore with integrity checks | Implemented, tested |
| Offline PWA (service worker, vendored fonts/three.js) | Implemented; service worker not exercised by the e2e (blocked there for determinism) |
| 2.0 → 3.0 migration (non-destructive) | Implemented, tested against the original 2.0 app |
| Multi-user sync / server | Designed, not implemented |
| User authentication | Not implemented (local profiles only) |
| iOS app hosting the web workspace (custom scheme, bridge) | Implemented, not testable here. IndexedDB persistence under a custom URL scheme must be verified on device. |
| Performance on iPhone | Not measured |

## Works — project controls (contracting & maintenance)

| Capability | Status | Evidence / limitation |
|---|---|---|
| Schedule: tasks, finish-to-start dependencies with lag, "not before" dates, CPM (early/late dates, float, critical path), cycle detection | Production-candidate | `tests/unit/controls.test.mjs` (textbook network), `tests/e2e/works.e2e.mjs`. Durations are **calendar days**; no working-day calendars, resources or other dependency types (SS/FF/SF) yet. |
| Planned vs actual progress, behind-schedule flags, S-curve | Production-candidate | Actual progress comes **only** from daily reports; "verified" requires approval by someone other than the author. Weighting by budget, or by duration when budgets are missing (stated on screen). |
| Daily site reports (weather, manpower, equipment, cumulative % per task, issues, photos, linked scans) with submit / approve / return | Production-candidate | Separation of duties enforced in `reportTransition`; every step in the audit chain. Photos are downscaled to 1600 px JPEG on device. |
| Expenses (category, vendor, reference, task, receipt photo), CSV export | Production-candidate | Amounts handled in integer cents. Single currency per project; no FX. |
| Earned value (BAC, PV, EV, AC, SPI, CPI, EAC) | Production-candidate | Needs a budget on every task; derived from entered data, not audited accounts. |
| Payment applications (cumulative verified value, previous, retention, advance recovery), prepare → certify | Production-candidate | **Not a tax invoice.** Taxes, e-invoicing and statutory deductions depend on jurisdiction and contract and are not computed. |
| Printable progress report, daily report, payment application | Production-candidate | Browser print / Save as PDF. |
| Import from / export to Primavera P6, MS Project, ERP | Not implemented | Planned (XER / MSPDI XML / CSV). |
| Multi-user on several devices | Not implemented | Single-device local data, like the rest of the workspace; roles are a workflow control on one device. |
