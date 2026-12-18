# 06 — Roadmap (next milestones, in priority order)

| # | Milestone | Why first | Exit criteria |
|---|---|---|---|
| 1 | **On-device iOS validation** (Mac + iPhone 15/16 Pro) | Native capture is written but not compiled | `xcodegen && xcodebuild` clean; capture → workspace import works; IndexedDB persists under `rt-app://`; 10-min capture without thermal shutdown |
| 2 | **Field accuracy study** | No accuracy claims are possible without it | Capture a reference object (gauge block / calibrated pipe spool) at 0.5–3 m; report deviation vs. reference by range and surface; calibrate quality thresholds |
| 3 | LAZ + E57 import | Most common survey deliverables | LASzip / libE57Format WASM; interop tests vs laspy[lazrs], pye57 |
| 4 | Sync server (self-hosted) | Real RBAC boundary, multi-user QA | Event replication from audit chains, server-side QA state machine, content-addressed blobs, SSO |
| 5 | Workspace-at-rest encryption | Lost-device risk | Passphrase-derived key; encrypted blobs; key cached only in memory |
| 6 | ML recognition | Rule-based classifier is limited | Labelled dataset from confirmed assets; per-class precision/recall on held-out sites; Core ML + WebGPU |
| 7 | Scan-to-BIM depth | IFC today has proxies + simple solids | Pipe runs (cylinder chaining), nozzles, steel sections; IfcPipeSegment / IfcMember types |
| 8 | Enterprise hand-off | Revit/Navisworks/P6 users | Documented ReCap pipeline; P6 CSV keyed by activity; XLSX export |
| 9 | Live Claude relay test | Relay untested against the live API | Run relay with credentials; prompt-injection tests on packet fields; refusal/fallback handling observed |
