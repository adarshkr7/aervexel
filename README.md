<div align="center">
  <img src="public/logo.png" alt="Aervexel logo" width="84" />
  <h1>Aervexel</h1>
  <p><strong>A browser-native 2D &amp; 3D Lattice Boltzmann wind tunnel for physical prototypes.</strong></p>
  <p>
    <img src="public/aervexel-sim.gif" alt="Aervexel 2D desk capture and 3D WebGPU wind tunnel simulation" width="800" />
  </p>
</div>

Aervexel turns a webcam, a desk clip, or a synthetic demo feed into a live smoke
tunnel. Put a folded card or cardboard cutout in front of the camera, and the
real silhouette is re-composited inside a WebGL2 D2Q9 flow field (with an
optional WebGPU backend and 3D D3Q19 workbench). Snap the silhouette, trim the
holding stick with a brush, let the wake convect, pin **Baseline A**, then
modify the physical object and compare **Prototype B** at matched scale.

This is a **2D extruded-section** instrument. The numbers are lowercase section
indices (`c_d`, `c_l`), not 3D aircraft polars.

## Quick start

```bash
npm install
npm run dev        # landing at /, dashboard at /dashboard/ (http://localhost:5173)
npm run build      # strict TypeScript + dashboard bundle + landing copy
npm run preview    # serve dist/ at http://localhost:4173
```

The site has two surfaces: a static landing page at `/` (`landing/`) and the
application at `/dashboard/` (`dashboard/`). Source artwork is kept in its own
private repo, [`aervexel-cfd/aervexel-media`](https://github.com/aervexel-cfd/aervexel-media),
checked out at `media/` and deliberately not tracked by this repository.

Requires a browser with WebGL2, `EXT_color_buffer_float`, and RGBA32F
renderability. An optional WebGPU compute backend and a separate 3D (D3Q19)
workbench exist behind `?backend=webgpu` and `?mode=3d`. There is no silent
canvas fallback: an unsupported device gets a readable compatibility screen.

## What is implemented

- **WebGL2 D2Q9 solver** — 3+1 RGBA32F MRT ping-pong, Zou–He inlet, Zou–He
  fixed-density pressure outlet with a 16-cell sponge, free-slip walls, Bouzidi
  Curved IBB &amp; halfway bounce-back, MRT/BGK with wall-safe Smagorinsky,
  fresh-node equilibrium refill, and an adaptive substep governor (`[8, 10, 12, 14]`).
- **Smoke and wake views** — manual 4-tap dye advection with a 7-nozzle smoke
  rake; signed-vorticity and velocity/reverse-flow display modes.
- **Desk capture** — empty-desk YCbCr diff and zero-calibration silhouette
  modes, confidence-adaptive temporal EMA + hysteresis, 3×3 close, safe-zone
  crop, largest-component contour, PCA chord, blockage, border-touch flag, and
  mask-motion IoU.
- **AR compositing** — camera pixels are uploaded only inside solid cells, with a
  brand-blue rim; the safe-zone rectangle is shown in the DeskCam PiP.
- **Snap-to-Tunnel A/B** — `Space` freezes the contour, the trim eraser removes
  holding sticks/fingers, the convective settling gate waits for its profile
  threshold (`t* ≥ 2` for vision capture, otherwise `t* ≥ 10` steady /
  `t* ≥ 25` unsteady) plus a full 8-readback rolling window, and `B` pins
  Baseline A as a dotted gold ghost.
- **Live comparison** — `%` drag/lift deltas against Baseline A and a
  matched-scale badge when `|Δblockage| ≤ 3` percentage points.
- **Display-only silhouette smoothing** — a 450 ms EMA steadies the HUD's area
  and centroid readout; the uploaded mask, pin gate, and settled means stay raw.

## Controls

| Input | Action |
| :--- | :--- |
| `Space` | Snap & freeze the current silhouette / return to live |
| `P` | Pause or resume the solver |
| `B` | Pin the settled frozen contour as Baseline A |
| `R` | Flush the flow field and dye (keeps the mask and pinned ghost) |
| `C` | Calibrate the empty desk |
| `1` / `2` / `3` | Smoke + vorticity / Velocity + wake / Pressure `c_p` |
| `G` | Toggle the lattice grid overlay |
| Drag while frozen | Trim-erase the silhouette (vision scenes) |
| `Shift` + drag while frozen | Paint solid back |
| Drag in Draw scene | Paint cardboard; `Shift`/right-drag erases |

The **Baseline A / B** card also exposes Snap/Freeze, Pin, Clear A, and the trim
radius. Pin stays disabled until the contour is settled, closed, and has a full
rolling window.

## Dashboard URL switches

Append these to `/dashboard/`, for example `/dashboard/?scene=cylinder`.

| URL | Effect |
| :--- | :--- |
| `?scene=desk` | Synthetic desk feed (default; clearly labelled `DEMO FEED`) |
| `?scene=webcam` | Request camera permission; fall back to the demo feed on denial |
| `?scene=cylinder` | D = 32 validation body |
| `?scene=plate` | Flat plate at +12° |
| `?scene=draw` | Mouse/touch painting |
| `?grid=fast` | 256 × 128 instead of 384 × 192 |
| `?view=velocity` | Start in Velocity + Wake view |
| `?sub=8` | Pin substeps and disable the governor |
| `?smag=0` | Disable Smagorinsky for A/B debugging |
| `?mask=raw` | Raw segmentation (no EMA/hysteresis/morphology/component filter); the safe-zone crop still applies |
| `?clip=https://…/clip.mp4` | Load a user-supplied desk clip |
| `?trace=forces` | Install `window.__aervexelTrace` and record raw step-indexed force readbacks for offline FFT analysis |
| `?trace=vision` | Install `window.__aervexelVision` and record per-tick mask geometry, jitter, and border-leak telemetry |
| `?d=24` | Debug cylinder diameter override in cells (default nominal `32`, digitized `33`) |
| `?feed=hostile` | Debug: procedural hostile desk feed (dim light, rapid sweeps, wrist border tap, bare-hand cutout) |
| `?feed=hostile-static` | Debug: same hostile feed with the subject frozen, to isolate sensor/lighting jitter |
| `?crop=off` | Debug only: disable the safe-zone crop to capture the open-contour leak; never a product mode |

## Scientific scope and honesty

- The solver is a **2D extruded section**. It is useful for wake dynamics and
  **relative A/B shape comparisons**, not for claiming 3D aircraft `C_L`/`C_D`.
- Forces use pressure-offset Ladd momentum exchange and a 5 Hz reduction that is
  asynchronous on the WebGL2 path (triple-buffered `PIXEL_PACK_BUFFER` +
  `fenceSync`, with a synchronous fallback when PBOs are unavailable) and WebGPU
  triple-staged `MAP_READ` buffers.
- Settled means are computed from the last 8 force readbacks (nominally ≈1.5 s at
  5 Hz). The HUD prints the actual sample count and wall-clock span; slow
  software-rendered frames therefore show a longer, honest window.
- Baseline A is only pinnable when the contour is settled, does not touch the
  safe-zone edge, and has a full rolling window.
- Matching scale is a warning, not an automatic correction: Prototype B should be
  aligned over the dotted gold A ghost.
- **No physical desk clips are bundled in this build.** The default feed is a
  synthetic Canvas2D stand-in that runs through the real vision pipeline and is
  labelled `DEMO FEED`. A user clip or the live webcam replaces it without
  changing the segmentation path.
- **Day 3 Strouhal check (measured, not estimated):** on `384 × 192` with the
  nominal `D = 32` cylinder (digitized 33-cell chord, 17.2% blockage), the
  step-indexed force trace gives `St = 0.2122` at the model's actual
  `Re = 158.4`. Roshko's unbounded fit at that `Re` is `0.1836` (+15.6%). A
  three-diameter control reduces the excess to +6.1% at 8.9% blockage; no
  correction factor is applied. See [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md).
- **Day 3 hostile-capture check (measured):** normal-mode runs uploaded **0**
  cells on the domain border; the explicit `?mask=raw&crop=off` failure capture
  leaked up to **28** border cells on **41%** of moving frames, confirming the
  safe-zone crop is the leak backstop. A frozen-subject control shows the full
  pipeline reducing mask jitter by **73–80%** versus `?mask=raw`. On the moving
  sweep a confidence-adaptive EMA cuts area step delta by **55.5%** at IoU
  parity; the initial fixed-EMA regression and the fix are in
  [`docs/ITERATION.md`](docs/ITERATION.md).
- **Day 4 display smoothing (replayed, not filmed):** the captured hostile traces
  replayed at the HUD's 5 Hz cadence give a display-only EMA reduction of 47.4%
  in area step, 61.4% in centroid step, and 53.5% in area residual while the
  mask, IoU gate, pin gate, and settled means remain unchanged. See
  [`docs/ITERATION.md`](docs/ITERATION.md).

## Project map

```text
landing/
  index.html                    Static landing page served at /
dashboard/
  index.html                    Dashboard entry served at /dashboard/
  src/
    App.tsx                     UI, source switching, freeze/trim/A-B flow
    types/simulation.ts         Shared physics, mask, telemetry contracts
    engine/
      glContext.ts              WebGL2 capability probe + float textures
      glProgram.ts              Shader/FBO helpers
      LbmEngine.ts              D2Q9 solver, settled window, Baseline A ghost
      ForceReducer.ts           4×4 force reduction + 5 Hz readback
      presets.ts                Safe zone, cylinder/plate masks, brush stamp
      shaders/                  LBM, dye, force reduction, display
    vision/
      VideoSource.ts            Synthetic / clip / webcam frame sources
      MaskPipeline.ts           Segmentation, calibration, conditioning
      ContourAnalyzer.ts        Components, IoU, PCA chord, mask stats
      SilhouetteSmoothing.ts    Display-only HUD area/centroid EMA
media/                          Separate private repo (not tracked here)
  aervexel-logo-dark*.png       Logo masters, dark ground
  aervexel-logo-light.*         Logo masters, light ground
  aervexel-banner-*.webp        "Real-Time Fluid & Aero Simulation" banner
public/                         Built icons: logo.png, favicon.png, apple-touch-icon.png
docs/
  BENCHMARKS.md                 Measured sanity checks (not hardware claims)
  ITERATION.md                  Hostile-capture findings and Day 4 fixes
  measurements/                 Raw step-indexed force traces + spectral summaries
scripts/
  build-landing.mjs             Copies landing/index.html to dist/index.html
  capture-force-trace.cjs       Headless capture of the debug force trace
  analyze-strouhal.mjs          Dependency-free FFT / autocorrelation analyzer
  blockage-control.mjs          Three-diameter blockage trend summary
  capture-hostile-vision.cjs    Headless hostile-feed vision capture (7 scenarios)
  analyze-hostile-vision.mjs    Jitter, IoU, and border-leak analysis
STATUS.md                       Current milestone, gaps, and next work
aervexel-master-implementation-report.md
                                Master engineering specification
```

## Build and verification

`npm run build` passes with strict TypeScript. Headless Edge + SwiftShader checks
cover the solver boot, synthetic and webcam paths, grid swaps, snap/trim/pin,
matched-scale and mismatch cases, and camera-denied fallback. The observed
software-rasterizer FPS is not a target-hardware performance claim. See
[`docs/BENCHMARKS.md`](docs/BENCHMARKS.md) for the measured results and
[`STATUS.md`](STATUS.md) for the current state.

Deployment is a single Vercel project pinned by `vercel.json` to
`npm run build` and `dist/`: `/` is the landing page and `/dashboard/` is the
application. `scripts/build-landing.mjs` copies `landing/index.html` to
`dist/index.html` after Vite builds the dashboard bundle.
