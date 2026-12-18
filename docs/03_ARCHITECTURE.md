# 03 — Architecture

```
┌──────────────────────────── iPhone / iPad (native app, ios/) ─────────────────────────────┐
│  ARKit session ──► DepthIntegrator ──► VoxelAccumulator (RealityTwinCore, Swift, tested)  │
│        └──────► ARMeshAnchor ──► MeshExporter        ▼                                    │
│                                     ScanStore: PLY + JSON sidecar (FileProtection.complete)│
│                                                       │ rt-app://app/captures/…           │
│  WKWebView ◄── BundleSchemeHandler (rt-app://app/) ◄──┘  window.rtNativeImport(…)         │
└──────────────────────────────────────┬────────────────────────────────────────────────────┘
                                       │ same code
┌──────────────────────────── Web workspace (web/, PWA, any browser) ───────────────────────┐
│ UI  src/ui/app.js  (Atlas · Stage · Journey · Lens · Assistant · Needs-you · Settings)    │
│      viewer.js (three.js)        worker-client.js ──► workers/processing.worker.js         │
│ Data src/data/db.js  IndexedDB: entities · blobs · kv · audit (one tx per change)         │
│ Core src/core/  (pure ES modules, no DOM — run in worker, Node tests and browser)          │
│   formats/ ply las text usdz index   processing/ filters ransac icp deviation quality      │
│   pipeline   recognition/classifier  ifc  qa  security  report  assistant/engine  zip      │
└──────────────────────────────────────┬────────────────────────────────────────────────────┘
                                       │ optional, per-project consent, previewed packet
                          server/assistant-relay.mjs (Node, on a machine you control) ──► Claude API
```

## Data model (twin hierarchy)

`Project → Facility → Area → System → Asset → Scan / Inspection / Measurement`

| Store | Key fields |
|---|---|
| projects | id, name, code, aiConsent {enabled, endpoint, redact, by, at} |
| facilities / areas / systems | id, parent id, name, code |
| assets | id, tag (unique), name, type, typeSource (`user` · `ai-confirmed` · `suggested` · `imported-2.0` · null), suggestion, lastReportAt |
| scans | id, assetId, sha256, format, pointCount, units, unitsConfirmed(+by/at), upAxis, origin (LAS georeference offset), synthetic, isReference, source (`import` · `native-lidar` · `synthetic` · `migrated-2.0`), capture sidecar, analysis {…}, comparison {…} |
| inspections | id, assetId, scanId, status, criteria {tolerance, statistic, basis, requiredEvidence, units}, registrationAcknowledged, observations [{text, severity, position, photos[{blobId, sha256}]}], history [{action, by, at, comment}] |
| measurements | id, kind (`manual` · `field-log`), scanId, assetId, a, b, distance, uncertainty, units, by, at |
| blobs | raw scan bytes, comparison arrays (Float32 as bytes), photos |
| audit | seq, at, actor, role, action, entity, details, prev, hash (SHA-256 chain) |

Every write goes through `Repo.write(ops, {action, permission})`: permission check → audit entry
computed from the chain tail → one IndexedDB transaction containing the entity/blob changes **and**
the audit entry. A failed write leaves neither.

## Processing engine (`web/src/core`)

| Stage | Method | Notes |
|---|---|---|
| Import | PLY (ascii/LE/BE), OBJ, XYZ/CSV, LAS 1.0–1.4 | magic-byte detection; LAZ detected and refused with a clear message |
| Clean | voxel downsample (to ≤ 120 k working points), statistical outlier removal | counts reported |
| Normals | PCA over k-NN (k = 12–16) | curvature as by-product |
| Primitives | RANSAC plane (sequential), cylinder (2 points + normals, normal-based axis refinement, Kåsa circle refit), sphere | angular coverage reported for cylinders |
| Shape | PCA oriented bounding box | |
| Quality | spacing, local-plane noise, outlier ratio, density uniformity, angular/reference coverage → good / review / recapture with reasons; "good" impossible when completeness is unknown | thresholds visible in UI |
| Recognition | rule-based geometry classifier (`rule-based-geometry-v1`) + tag-prefix hint; confidence capped at 0.85; always `requiresConfirmation` | see *AI path* below |
| Registration | point-to-plane ICP, coarse ungated (trim 0.8) then gated fine; Horn point-to-point available | observability analysis flags degenerate/weak geometry (e.g. bare cylinder rotation) |
| Deviation | signed point-to-plane to reference normals, histogram, p50/p95/p99/max, within-tolerance, reference coverage, anomaly clustering | |

All heavy jobs run in a module Web Worker with progress messages; the UI thread only renders.

Measured on this build container (Node 22, single thread, synthetic vessel data): analysis of
60 k points ≈ 3.0 s, 600 k points ≈ 13.5 s; comparison 55 k vs 60 k including ICP ≈ 1.3 s. Not yet
profiled on an iPhone (WKWebView/Safari): expect different numbers.

## Native capture (`ios/`)

* `DepthIntegrator`: per frame (≤ 5 Hz, throttled under thermal pressure), unprojects the
  256 × 192 LiDAR depth map with intrinsics rescaled from the captured-image resolution, colours from
  the YCbCr image, rejects confidence < medium and range > 4 m, fuses into 5 mm voxels
  (`VoxelAccumulator`, running mean, ≥ 2 observations required on output). Frames are never retained.
* Integration only while tracking is `.normal`; after an interruption, integration resumes only once
  ARKit has relocalized. Checkpoints every 30 s and on interruption/critical thermal state.
* `MeshExporter`: ARMeshAnchor vertices/normals → world space via the anchor transform, faces
  re-indexed and merged; per-face ARKit classification available (room-scale classes only).
* Output: binary PLY in metres (gravity-aligned, +Y up) + JSON sidecar (device, settings, stats,
  interruptions, SHA-256, explicit *not validated* accuracy statement).
* The workspace receives the file through `rt-app://app/captures/<id>.ply`; units are pre-filled
  as metres but still require a person to confirm, like every other import.

## Assistant

`assistant/engine.js` answers by **intent** from the current asset context (identify, incomplete,
measurable, diff, capture advice, anomaly, summary, report) and cites the records it used. It never
produces numbers that are not in the context. External AI is optional: an admin enables it per
project, the user sees the exact JSON packet (never free text, coordinates or geometry;
tags and names replaced by default) before sending, each send is audited, and the relay (not the browser) holds the API
credential. Relay: `@anthropic-ai/sdk`, model `claude-opus-5-5`, system prompt forbids inventing
measurements, criteria or compliance verdicts.

### AI recognition path (planned — not implemented)

1. Collect labelled, customer-approved scans (confirmations already recorded with geometry features
   in `asset.suggestion` + audit `suggestion.accept/reject` provide the labels).
2. Train a point-cloud classifier (e.g. PointNet++/DGCNN) offline; export to Core ML for iOS and
   ONNX/WebGPU for web; ship with a model card and per-class validation metrics.
3. Keep the human confirmation step and the confidence cap until per-class precision is measured
   on held-out site data.

## Sync architecture (designed — not implemented)

* Each record already carries `id` (client-generated), `updatedAt`, `updatedBy`; the audit log is an
  append-only, hash-chained event stream.
* Plan: per-device audit chains replicated to a self-hosted server; entity state = fold of events;
  conflicts resolved per field with last-writer-wins **except** QA state transitions, which are
  validated server-side against the same state machine (`core/qa.js`) and rejected if illegal.
  Blobs content-addressed by SHA-256 (already stored) → deduplicated upload.
* Server-side RBAC becomes the security boundary; client RBAC remains for UX.

## Interoperability (beyond what is implemented)

| Target | Today | Plan |
|---|---|---|
| Revit / AutoCAD / Navisworks | IFC4 (validated with IfcOpenShell), LAS, PLY, OBJ | Revit/Navisworks import IFC and point clouds via ReCap (RCP/RCS needs Autodesk SDK — not available here) |
| Primavera P6 | none | export inspection status per asset as CSV keyed by activity ID |
| Excel | CSV asset register and measurement table (UTF-8 BOM for Arabic) | XLSX writer |
| LAZ | refused with message | bundle LASzip WASM, test against laspy[lazrs] |
| E57 | none | libE57Format WASM |
