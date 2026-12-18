# 02 — Design system: "Field Light"

## Problem statement

The primary user is a field engineer or technician on an iPhone 16 Pro Max (440 × 956 pt), often
outdoors, gloved, interrupted, on a hot device, in Arabic or English. The secondary user is a reviewing
engineer on iPad or desktop. The product's core object is a **3-D scan of a physical asset**, and the
core risk is **mistaking an automated guess for engineering evidence**.

## Three concepts evaluated

| | A — Spatial Stage | B — Guided Field Cards | C — Atlas Map |
|---|---|---|---|
| Idea | Full-bleed 3-D canvas is the app; controls float over it contextually. | A vertical stack of task cards (capture → analyze → …), 3-D shown inside a card. | Facility map/tree first; assets as pins; drill into a viewer. |
| Strength | Immersive; scan is always the subject; best for measure/annotate/compare. | Very clear sequence; easy for new technicians. | Best for finding things across big projects. |
| Weakness | Hard to discover workflow order; controls can cover the scan. | 3-D becomes a thumbnail; feels like a form; poor on desktop. | Two levels away from the scan; map data rarely exists in brownfield work. |

Scored 1–5 (weight): scan centrality (3), workflow clarity (3), one-hand use (2), multi-project navigation (2), desktop scaling (1), honesty of evidence display (3).

| Concept | Total |
|---|---|
| A Spatial Stage | 3·5 + 3·2 + 2·3 + 2·2 + 1·5 + 3·4 = **48** |
| B Guided Field Cards | 3·2 + 3·5 + 2·5 + 2·2 + 1·2 + 3·4 = **49** |
| C Atlas Map | 3·2 + 3·2 + 2·3 + 2·5 + 1·4 + 3·3 = **41** |

B scores highest overall but loses exactly where the product is different (the scan becomes a thumbnail), and A loses on workflow clarity. Their weaknesses are complementary, so neither is taken alone.

**Chosen: hybrid A + B, with C's search as the entry point.** The Stage (A) stays the canvas; B's
sequence becomes the **Journey rail** — seven steps with live status — and B's cards become the
**Lens**, a single contextual card for the selected step. C contributes the **Atlas** (hierarchy +
search) as the home view instead of a map.

## Layout grammar

| Element | Role | Phone | Desktop/iPad |
|---|---|---|---|
| **Stage** | three.js canvas, always behind everything | full-bleed | full-bleed |
| **Orbit** | top capsules: brand, breadcrumb (asset only on phones), search, profile | top | top |
| **Journey rail** | Capture · Analyze · Review · Measure · Compare · QA/QC · Report; each step shows todo / running / attention / done | above dock | above dock |
| **Lens** | the one card for the current step; closes to reveal the scan | bottom sheet (≤ 58 vh) | right-hand card 420 px |
| **Tools column** | measure, annotate, fit overlay, reset view | leading edge | leading edge |
| **Radial menu** | the same tools at the touch point (long-press / right-click) | yes | yes |
| **Assistant orb** | opens the grounded assistant; hidden while the Lens is open on phones (the Lens has its own ✦ button) | trailing edge | trailing edge |
| **Dock** | Atlas · Stage · Needs you · Settings — four destinations only | bottom | bottom |

No sidebar, no dashboard grid of KPIs. Atlas uses chips with a **journey ring** (seven arc segments
coloured by step status) so the state of every asset is visible at a glance.

## Evidence grammar

Every value or claim carries one mark:

| Mark | Meaning | Visual |
|---|---|---|
| measured | computed from scan data by a named method, with uncertainty | solid dot |
| suggested | rule-based or AI output awaiting a person | dashed amber ring |
| verified | confirmed by a named user (audit entry exists) | teal dot |
| unknown | not determinable from available evidence | hollow dot |

Lengths in unconfirmed units are shown with an asterisk (`0.0103 m*`). Synthetic validation data
carries a "Synthetic — validation only" pill everywhere it appears, including reports.

## Tokens (styles/app.css)

* Colour: `--accent #f5a524` (amber: action), `--verified #2dd4bf` (teal: human-confirmed),
  `--danger #fb7185`, `--info #7dd3fc`; dark and light surface ramps; deviation ramp blue → grey → orange
  (colour-blind-safe diverging, sign also given in text).
* Type: Inter (Latin), IBM Plex Sans Arabic, JetBrains Mono for numbers; all vendored (no CDN).
* Radii: 12 / 18 / 24 / pill. Touch targets ≥ 44 pt. Safe-area insets respected.
* Direction: logical properties only (`inset-inline-start`, `padding-inline-end`) so RTL needs no
  separate stylesheet; the deviation ramp and progress animation are mirrored explicitly.
* Motion: 200–280 ms ease-out; `prefers-reduced-motion` disables it.

## Screens produced by the e2e test

`tests/e2e/flow.e2e.mjs --shots <dir>` renders the full journey at 440 × 956 @2×, dark EN and
light AR (onboarding, Atlas, empty Stage, Analyze, Review, Measure, Compare heatmap, QA, Needs-you,
Report, Settings, Arabic Atlas/Compare/Assistant).
