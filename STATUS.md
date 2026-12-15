# Aervexel — Project Status

**As of 2026-12-14.** Product/package/report rename to **Aervexel** is complete.

## Current milestone

**Audit hardening pass.** A full read-only audit of the app, both engines, the
vision pipeline, the 3D workbench and the docs was worked through item by item.
The pass fixed: a fullscreen state machine that could strand the UI, a 3D
fullscreen toggle that corrupted 2D state, share links that dropped 3D state,
Baseline A being discarded on body-to-body switches, keyboard shortcuts firing
from focused form controls and browser chords, missing field flushes on scene
changes, `activeSubsteps` not being used for the step counter, stale Bouzidi
fractions after a repaint, O(n) force-trace trimming, single-adapter WebGPU
probing, a 3D settle gate that silently used the 2D thresholds, a 3D solid-change
flush storm during drags, a polar chart that plotted sample index instead of
angle, sweeps that plotted timed-out points, per-frame vertex-attribute churn in
the 3D viewport, a voxelizer that hollowed out mirrored meshes, and several
hardcoded UI ranges/labels. Details in [`docs/ITERATION.md`](docs/ITERATION.md).

**Day 3 Test 2 — hostile physical capture is complete, and its regression is
fixed.** The safe-zone invariant holds: every normal-mode run uploaded **0**
cells on the domain border, while the explicit `?mask=raw&crop=off` failure
capture leaked up to **28** border cells on **41%** of moving frames. A
frozen-subject control shows the full pipeline cutting mask jitter by **73–80%**
versus `?mask=raw`. The first build's fixed-alpha EMA lost to raw on moving area
stability (+129%); a confidence-adaptive EMA replaced it and now cuts moving area
step delta by **55.5%** with IoU parity (largest area jump 1,450 → 323 px). Day 4
HUD display smoothing has also shipped: a 450 ms EMA on the *displayed*
area/centroid (never the mask) cuts moving display step by **47.4%** area and
**61.4%** centroid. The dashboard now uses the reference-inspired floating HUD
(tunnel panel, preset cards, results dial, timeline dock), and the final
composite runs at native device resolution with smoothed dye/velocity sampling
and a display-only blurred silhouette mask. No physical webcam or footage is
available, so the hostile feed is a labelled synthetic stand-in. Next up is
Day 3 Test 3 (real users).

## Status by area

| Area | State | Notes |
| :--- | :--- | :--- |
| WebGL2 boot + capability guard | **Done** | RGBA32F 4-attachment MRT, float capability probe, readable failure screen |
| D2Q9 solver core | **Done** | 3+1 MRT ping-pong, Zou–He inlet &amp; pressure outlet, sponge, Curved IBB / halfway BB, Smagorinsky, refill |
| Smoke / vorticity / wake views | **Done** | Manual 4-tap dye advection, 7-nozzle rake, signed curl, reverse-flow tint |
| Adaptive substeps | **Done** | Adaptive `[8, 10, 12, 14]` governor (2D) &amp; `[4, 6, 8, 10, 12]` (3D); `?sub=` pins it |
| Desk vision pipeline | **Done** | Empty-desk diff, silhouette + Otsu, EMA/hysteresis, morphology, safe-zone contour |
| Optional WebGPU compute backend | **Done** | SoA D2Q9 in WGSL with the same telemetry/vision contract; vision scenes stay on WebGL2 because camera compositing lives in the GL path |
| 3D workbench (D3Q19) | **Done** | Separate `mode=3d` workspace on WebGPU compute: CAD preset/import, voxelizer, cut planes, streamlines, Q-criterion, force/moment telemetry, pitch/yaw sweeps |
| AR compositing | **Done** | Grid-sized video texture, solid-cell composite, cyan rim, DeskCam PiP |
| Snap / freeze / trim | **Done** | `Space` freezes mask + video uploads while PiP stays live; trim brush on frozen contour |
| Settled rolling averages | **Done** | Requires the solver's own gate — `t* ≥ 2` for vision capture, otherwise `t* ≥ 10` steady / `t* ≥ 25` unsteady (3D uses 10/22) — plus a full 8-readback window; mean `c_d`/`c_l`, RMS `c_l` unsteadiness |
| Pin Baseline A + ghost | **Done** | Writes `MaskTex.a`, dotted gold overlay, persists across calibration and live return |
| A/B compare card | **Done** | `%` drag/lift deltas, matched-scale badge at `|Δblockage| ≤ 3` pts |
| Grid/scene/clip baseline invalidation | **Done** | Baseline clears on scene, grid, and clip changes; not on calibration |
| Bundled physical desk clips | **Blocked** | No real footage is available in this environment; synthetic feed is labelled `DEMO FEED` |
| Day 3 Test 1 — cylinder Strouhal | **Done** | `St = 0.2122` at `Re = 158.4`; +15.6% vs Roshko unbounded; blockage control run |
| Day 3 Test 2 — hostile capture | **Done** | Synthetic hostile feed; 0 border cells in normal modes, 28 leaked with `raw+crop=off`; static jitter −73–80%, moving area step −55.5% after confidence-adaptive EMA |
| Day 4 HUD display smoothing | **Done** | 450 ms EMA on displayed area/centroid only; moving display step −47.4% area / −61.4% centroid; mask, pin gate, and settled means stay raw |
| Day 4 HUD polish & mobile QA | **Done** | Modular obsidian HUD, `Physics scope` disclosure popover, shader-matched flow legends, responsive mobile drawers, 1280×720 / 1920×1080 / 390×844 zero-error QA |
| Day 3 Test 3 — real users | **Not started** | Baseline → modify → compare challenge, confusion log, capture (requires physical testers/camera) |
| Cross-browser QA (Firefox/Safari) | **Not started** | Edge (Chromium) QA complete; Firefox/Safari manual check pending |

## Verification snapshot

- `npm run build` passes (`tsc --noEmit` + `vite build`).
- Headless Edge + SwiftShader runs show **zero console errors** for:
  default 384 × 192 boot; synthetic desk feed; 256 × 128 ↔ 384 × 192 swaps;
  freeze/trim; pin Baseline A; matched-scale and mismatch cases; camera-denied
  fallback.
- Frozen-vision check: DeskCam PiP pixels changed across the synthetic pitch ramp
  while the engine mask stayed fixed (chord 91.1 / frontal 12), proving the PiP
  remains live but mask/video uploads are gated.
- **Day 3 Test 1 (hardware GPU, headless Edge + Intel Arc 140T, 60 FPS):**
  canonical cylinder `/dashboard/?scene=cylinder&sub=12&trace=forces` recorded 975
  step-indexed force readbacks over steps 12–140,268 (191.9 s wall). After a
  measured stationarity cutoff at step 40,000 (the UI `Settled` gate at `t* = 5.3`
  is too early for a shedding wake), the FFT gives `St = 0.2122` with a 93 dB
  peak and a 0.2122 autocorrelation cross-check. Roshko's unbounded fit at the
  model's actual `Re = 158.4` is `0.1836` (+15.6%). The 17.2% digitized blockage
  control (`D = 33 → 25 → 17` cells) reduces the excess to +12.0% and +6.1%.
  Zero console errors. See `docs/BENCHMARKS.md` and `docs/measurements/`.
- **Day 3 Test 2 (hostile capture, 384 × 192, headless Edge, ~15.5 Hz):**
  full pipeline and `?mask=raw` were captured on the same synthetic hostile
  feed (dim light, 1.15 s sweeps, wrist border tap, bare hand at the bottom
  edge). Normal-mode runs uploaded **0** domain-border cells; the debug
  `?mask=raw&crop=off` failure capture leaked **28** cells on **40.7%** of
  moving frames. Frozen-subject control: full vs raw area step RMS `4.53` vs
  `16.74 px` (−73.0%), centroid `0.024` vs `0.112` cells (−78.7%). Moving
  scene after the confidence-adaptive EMA fix: area step `74.01` vs `166.18 px`
  (−55.5%), area residual −62.5%, centroid step −5.8%, IoU parity, largest area
  jump 323 vs 880 px. The first build's +129% moving regression and the fix are
  both in `docs/ITERATION.md`. Zero console errors.
- **Day 4 HUD display smoothing (offline replay of the same traces):** at the
  5 Hz telemetry cadence, a 450 ms display-only EMA cuts moving area step
  `194.3 → 102.2 px` (−47.4%), centroid step `33.31 → 12.86 cells` (−61.4%),
  and area residual `120.6 → 56.1 px` (−53.5%). Static display step drops
  `46.4%` (area) and `65.3%` (centroid). This is display presentation, not a
  physics change: mask, IoU gate, pin gate, and settled means are untouched.
  A headless Edge smoke run of the hostile feed at 1280 × 720 rendered both
  display rows with zero console errors. See `docs/ITERATION.md`.
- **Day 4 HUD polish & technical workbench (2026-12-13):** redesigned the
  dashboard into a 3-zone obsidian workbench (`TopBar`, `LeftPanel`,
  `RightPanel`, `FlowOverlay`, `ForceTraceChart`, `PhysicsScopePopover`) with an
  unobstructed `2:1` rectangular tunnel box and `Fullscreen` mode toggle (`F`).
  Implemented all 5 advanced engine/CV upgrades: (1) double-buffered
  `PIXEL_PACK_BUFFER` + `fenceSync` async force reduction (`ForceReducer.ts`,
  zero `ReadPixels` stall warnings); (2) in-browser Hann-windowed radix-2 FFT
  spectrum (`SpectralAnalyzer.ts`) + live `FFT PSD` tab; (3) orthogonal D2Q9
  MRT collision (`lbmStep.frag.glsl`) with live `MRT / BGK` toggle, `Inlet u_0`
  / `Relax tau_0` / `Smagorinsky LES` controls, and `Pressure c_p` shader view;
  (4) 2,048 GPU Lagrangian RK2 tracer particles (`T`) + chordwise `Surface c_p`
  profiler + throttled `3×3` `Tex2` point probe; (5) `3×3` luminance-guided
  boundary refinement (`MaskPipeline.ts`) + `Multi-body contour` mode (`>= 120 px`,
  `ContourAnalyzer.ts`). Headless Edge QA passed with zero console errors and
  zero `ReadPixels` warnings across `1280 × 720`, `1440 × 900`, `390 × 844`
  mobile, and Fullscreen mode; refreshed `public/dashboard-desk.png` and
  `public/dashboard-tunnel.png`.
- **Laminar cylinder shedding & spectral gating fix (2026-12-13):** disabled
  Smagorinsky LES by default on the laminar `Cylinder` validation scene (`Re ≈ 149`,
  `D = 32`, `16.7%` blockage), added a small symmetry break (`+0.35` cell vertical
  offset + short decaying Zou–He `u_y` perturbation over the first 300 steps),
  and unified `RightPanel` `inst` readouts with `ForceTraceChart` on the latest
  async force sample (`{ c_d: 1.87, c_l: +0.26 }` identical in both panels).
  Gated `SpectralAnalyzer.ts` Strouhal output on Hann-weighted `c_l` RMS (`>= 0.025`),
  `clRms >= 0.025`, `peakBin >= 2`, and `>= 6.0×` median PSD prominence so flat
  startup traces report `—` instead of phantom low-frequency artifacts while live
  shedding locks onto `St ≈ 0.194–0.204` (`+5.4%` to `+10.9%` above Roshko `0.184`
  with `16.7%` channel confinement). Headless Edge QA verified at `60 FPS / 53 Mc/s`
  on Intel Arc 140T with zero console errors or `ReadPixels` warnings.
- **Native-resolution HUD composite (2026-12-13):** the canvas backing store is
  now CSS size × device-pixel ratio (capped at 2.6 MP) instead of 384 × 192.
  Dye, velocity and vorticity are reconstructed with smooth interpolation, the
  silhouette uses a display-only σ ≈ 1.2-cell blurred mask for anti-aliased
  contours, and one-LSB dither removes banding. Headless Edge at 1280 × 720 and
  1920 × 1080 shows zero console errors and fully visible panels (no clipped
  right-panel text; the 720p layout hides the optional PiP preview).
- A/B check (Plate 12°, `grid=fast`, headless software rasterizer):
  settled at `t* = 5.23` with an 8/8 window; Baseline A `c_d = 1.93`,
  `c_l = +1.00`, blockage `8.6%`; trimming B produced `+20% drag`,
  `−130% lift`, and a `ΔB = −4.7 pts` mismatch warning. This A/B check is a
  logic/sanity check under a CPU rasterizer, **not** a target-hardware
  performance number; the Day 3 measurement above used the hardware GPU.
  See [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md).

## Known gaps / caveats

1. **No bundled real desk clips.** The three spec clips were not filmed for this
   workspace. The synthetic feed is honest and clearly badged; `Load clip…` and
   the webcam path are real. Day 3 Test 2 therefore uses a labelled synthetic
   hostile feed, not photographic footage.
2. **Moving-scene display jitter (largely addressed).** The confidence-adaptive
   EMA cut moving area step RMS to 74 px, and the Day 4 display-only EMA cuts the
   shown area/centroid step by 47.4% / 61.4% on the captured trace. A fast hand
   still changes the number; the readout is labelled display-smoothed and is not
   used by the physics or the pin gate.
3. **Async PBO force readback shipped (caveat resolved).** `ForceReducer.ts` now uses double-buffered `PIXEL_PACK_BUFFER` + `fenceSync`, eliminating synchronous `ReadPixels` stall warnings across verified Edge runs.
4. **Slow software rendering changes the window span.** Settled means retain 8
   samples rather than expiring by wall time, so the HUD can report a longer
   span on a CPU rasterizer. The sample count and seconds are shown.
5. **Direct trim edits use the engine’s geometric stats.** Vision ticks use the
   contour analyzer’s PCA chord and component count; brush edits fall back to a
   bounding-box chord and a single-component count.
6. **This is not a 3D aerodynamic solver.** It reports 2D section indices for
   relative shape comparisons, with matched-scale and open-contour guards. The
   separate `mode=3d` workspace is an interactive D3Q19 workbench with its own
   volume coefficients; those are not validated against 3D reference polars and
   are not comparable to the 2D section indices.
7. **The `Settled` gate is not a stationarity guarantee.** It completes at the
   velocity the solver reports (`t* ≥ 2` for vision capture; `t* ≥ 10` steady /
   `t* ≥ 25` unsteady in 2D, `t* ≥ 10` / `t* ≥ 22` in 3D) once the 8-readback
   window is full, but the cylinder wake needs roughly `t* ≈ 95` to become
   statistically stationary. Rolling HUD means during the startup transient are
   still honest averages of that transient; they should not be read as
   steady-state values.
8. **The blockage control confounds `Re` and body resolution.** It shows the
   expected monotonic trend with blockage, but does not isolate confinement from
   Reynolds number or cell count.
9. **Repository state.** The workspace is git-tracked; the audit fixes described
   above are uncommitted working-tree changes on top of `3160b40`.

## Next work

1. **Day 3 Test 3 — real users:** run the baseline → modify → compare challenge,
   log confusion points, and capture genuine usage.
2. **Day 4 vision polish:** the HUD display smoothing is shipped and measured;
   keep the component-continuity fallback in reserve if real footage reintroduces
   arm dropping.
3. **Day 3 Hr 7–9:** ship the top bug-driven UX fixes and tag `v1.0`.
4. **Day 4:** cross-browser/mobile QA, final HUD restraint, screenshots, and the
   demo video script.

The only true blocker is physical footage: if real desk clips become available,
drop them into `public/clips/` and load one with `?clip=/clips/<name>.mp4` (or
make it the boot default). The segmentation and AR path stays the same.
