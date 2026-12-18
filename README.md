# RealityTwin AI 3.0

Local-first reality capture, analysis, QA/QC and digital-twin workspace for industrial assets.
The primary target is iPhone 16 Pro Max (LiDAR). The same workspace runs on iPad and desktop browsers.

* **Web workspace** (`web/`): a PWA with no build step and no CDN. It contains the Stage, Journey and Lens UI, the geometry engine in a Web Worker, and IndexedDB storage.
* **Works** (project controls for contracting and maintenance): schedule with critical path, daily site reports with approval, expenses, earned value and payment applications. See `docs/04_CAPABILITY_STATUS.md`.
* **iOS app** (`ios/`): SwiftUI and ARKit LiDAR capture. It hosts the same workspace and passes captures to it. The shared geometry lives in the `RealityTwinCore` Swift package, which is unit-tested on Linux.
* **Optional AI relay** (`server/`): forwards previewed, consented context packets to Claude. It is off by default.

Read **[docs/04_CAPABILITY_STATUS.md](docs/04_CAPABILITY_STATUS.md)** before relying on any feature. It states exactly what is implemented, what is tested and what is pending. No scan accuracy is claimed.

| Doc | Content |
|---|---|
| [01_AUDIT_v2](docs/01_AUDIT_v2.md) | Audit of 2.0, defects found, what was kept |
| [02_DESIGN_SYSTEM](docs/02_DESIGN_SYSTEM.md) | 3 UI concepts scored, chosen hybrid, tokens, evidence grammar |
| [03_ARCHITECTURE](docs/03_ARCHITECTURE.md) | Data model, processing engine, native capture, assistant, sync and AI plans, interop |
| [04_CAPABILITY_STATUS](docs/04_CAPABILITY_STATUS.md) | Implemented vs pending |
| [05_SECURITY](docs/05_SECURITY.md) | Data handling, controls and their limits |
| [06_ROADMAP](docs/06_ROADMAP.md) | Next milestones |

## Run the web workspace

```bash
npm run serve            # http://127.0.0.1:8080/  (any static HTTPS host works for deployment)
```

On iPhone, deploy `web/` to an HTTPS host, open it in Safari, then Share → Add to Home Screen.

* Without a LiDAR file to hand, use **Capture → Validation Lab**. It loads clearly labelled *synthetic* scans whose ground truth is known, for example a 25 mm dent with a 3° / 50 mm move.
* Data from RealityTwin 2.0 on the same origin can be migrated from **Settings → Import RealityTwin 2.0 data**. The 2.0 database is left untouched.
* After changing files in `web/`, run `npm run precache` so the offline cache picks them up.

## Build the iOS app (requires macOS, Xcode 15+, a LiDAR iPhone/iPad)

```bash
brew install xcodegen
cd ios && xcodegen          # generates RealityTwin.xcodeproj from project.yml
open RealityTwin.xcodeproj  # set your signing team, run on device
```

No Mac? `.github/workflows/ios.yml` compiles the app on GitHub's macOS runners and, once App Store Connect secrets are set, uploads it to TestFlight. See [docs/07_INSTALL_ON_IPHONE.md](docs/07_INSTALL_ON_IPHONE.md).

The app bundles `web/` as a resource folder named `Web`. The ARKit parts were **not compiled** in this environment (no Xcode); they were syntax-checked only. See the roadmap, milestone 1.

## Optional AI relay

```bash
cd server && npm install
ant auth login             # or set ANTHROPIC_API_KEY
node assistant-relay.mjs   # 127.0.0.1:8787; RELAY_ALLOWED_ORIGINS to change allowed origins
```

Then, as an admin, go to **Settings → External AI** for the project, enable it and set the endpoint.
Before anything is sent, users see the exact packet in a preview.

## Tests

| Command | What it covers | Needs |
|---|---|---|
| `npm test` | 45 unit tests: geometry, ICP, deviation, quality, formats, IFC, security, QA rules, assistant, report | Node 20+ |
| `npm run test:interop` | PLY/LAS/USDZ/IFC files checked by plyfile, laspy, pxr (OpenUSD) and IfcOpenShell, in both directions | Python venv: `python3 -m venv .venv && .venv/bin/pip install -r tests/interop/requirements.txt` |
| `npm run test:e2e -- --shots out/` | Full browser workflow at 440×956: onboarding → hierarchy → capture (synthetic) → analyze → review → measure → compare → QA with reviewer → report/exports → audit → Arabic RTL → encrypted backup/restore | Playwright and Chromium |
| `npm run test:migration -- <2.0 folder>` | 2.0 data created by the original 2.0 app, then migrated | Playwright, 2.0 sources |
| `npm run test:swift` / `test:swift:docker` | 15 XCTests for RealityTwinCore: PLY, k-d tree, filters, LiDAR fusion, RANSAC, ICP, deviation | Swift 5.9+ or Docker |
| `npm run test:swift-interop` | A PLY written by Swift is read identically by the web reader and by plyfile | Docker, Node, venv |

## Layout

```
web/            PWA: index.html, styles/, src/{ui,data,workers,core}, vendor/three, fonts/
ios/            project.yml (XcodeGen), RealityTwin/ (SwiftUI app), Packages/RealityTwinCore/
server/         assistant-relay.mjs (optional)
tests/          unit/, interop/, e2e/, fixtures/
tools/          gen-precache.mjs
docs/           01–06
```

Licences: three.js MIT (`web/vendor/three/LICENSE`); Inter, IBM Plex Sans Arabic and JetBrains Mono under SIL OFL 1.1 (`web/fonts/OFL-LICENSE.txt`).
