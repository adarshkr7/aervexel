# Aervexel — Solver Benchmarks & Day 1 Sanity

No guessed hardware numbers live in this file. The target-hardware table is
intentionally blank until it is measured on the actual laptop; the CI table
below is a software-rasterizer logic check, not a GPU performance claim.

## Measurement protocol

1. Open `/dashboard/?scene=cylinder&sub=<N>` so the adaptive governor is pinned.
2. Wait 10 s for shader warm-up and vortex shedding to establish.
3. Read the rolling 30-frame mean frame time from the HUD (`FPS` pill) and
   confirm no console errors.
4. Repeat for `sub=8`, `sub=6`, `sub=4` at `384 × 192`, then at `256 × 128`
   (`&grid=fast`).
5. Record browser, GPU string, viewport, and whether the discrete or integrated
   GPU is active.

## Target hardware — TO FILL (measure, do not estimate)

| Browser | GPU | Grid | Substeps | FPS | ms/frame | Notes |
| :--- | :--- | :--- | :---: | ---: | ---: | :--- |
| Chrome / Edge | — | 384 × 192 | 8 | — | — | |
| Chrome / Edge | — | 384 × 192 | 6 | — | — | |
| Chrome / Edge | — | 384 × 192 | 4 | — | — | |
| Chrome / Edge | — | 256 × 128 | 8 | — | — | |
| Firefox | — | 384 × 192 | 8 | — | — | |
| Safari | — | 384 × 192 | 8 | — | — | |

## CI sanity run — software rasterizer, not target hardware

Environment: Windows, headless Edge via Playwright, ANGLE/SwiftShader (pure CPU
rasterization). It proves the pipeline and governor run, not how fast a real GPU
is.

| Grid | Substeps (pinned) | Observed FPS | Notes |
| :--- | ---: | ---: | :--- |
| 384 × 192 | 8 | 14–19 | CPU rasterizer; full solver + dye + display |
| 384 × 192 | 6 | ~19 | Plate scene, also `?smag=0` |
| 384 × 192 | 3 | 25–31 | Governor floor under software rendering |
| 256 × 128 | 8 | ~19 | Hand-drawn silhouette resampled correctly |

## Solver sanity captured (Day 1 slice)

| Check | Result |
| :--- | :--- |
| Empty tunnel | Streamlines straight, no NaN, `F ≈ 0` with zero solid cells. |
| Cylinder D = 32, H = 33 cells, blockage 17.2% | Mean `F_x > 0`; mean `F_y ≈ 0`; alternating Kármán street visible in smoke at t\* ≈ 3.5 and 7.1. |
| Settled `c_d` (instantaneous window) | ≈ 1.4–2.0 as the shedding cycle advances; `c_l` oscillates around 0. |
| Flat plate at +12° | `F_y > 0` (settled `c_l ≈ +1.1–1.2`) and `F_x > 0` (`c_d ≈ 2.1`); wake deflects downward. |
| Draw / erase stress (paused and live) | No NaN, no black canvas; fresh-node refill recovers after erase; mask uploads while paused. |
| Grid swap 384 × 192 ↔ 256 × 128 | Hand-drawn mask nearest-neighbour resampled; parametric scenes regenerated at the new D. |
| Console during runs | Zero console errors, zero failed network requests. |

### Model constants used for these numbers

- `u_0 = 0.08`, `τ_0 = 0.55` → `ν_0 = (τ_0 − 0.5) / 3 ≈ 0.01667`
- `Re = u_0 · L_chord / ν_0`; cylinder chord 33 cells → `Re ≈ 158`
- Smagorinsky `C_s = 0.14`, `τ_floor = 0.525`, outlet sponge 16 cells up to `τ = 1.6`
- Force readback: 3-pass 4×4 reduction (`384×192 → 96×48 → 24×12 → 6×3`), synchronous
  `readPixels` at a 12-frame (≈5 Hz) cadence. PBO + `fenceSync` is the pending
  upgrade; Chrome logs a one-time "GPU stall due to ReadPixels" performance hint.
- Force sign / normalization: pressure-offset Ladd (`2(f_i^post − w_i ρ_0)c_i`),
  `c_d = F_x / (½ u_0² H_frontal)`, `c_l = F_y / (½ u_0² L_chord)`

## Chunk 3 — vision / AR sanity run (software rasterizer)

**No physical footage is bundled.** The three spec clips (`card-pitch.mp4`,
`block-fairing.mp4`, `plate-cone.mp4`) could not be filmed for this build, so the
default **Desk Feed** is a clearly-labelled synthetic Canvas2D scene. It runs
through the real `MaskPipeline` and `ContourAnalyzer`; the UI badges it `DEMO
FEED`. A user-supplied clip (`Load clip…`) or the live webcam replaces it without
changing the segmentation code path.

| Check | Result |
| :--- | :--- |
| Empty-desk calibration | 8-frame RGB average; card is hidden until the average completes (`beginCalibration` / `endCalibration`), so the synthetic reference is never contaminated. |
| Segmentation | YCbCr shadow-resistant distance, `d = √(0.35ΔY² + 1.5ΔCb² + 1.5ΔCr²)`, then EMA α = 0.35 and hysteresis 0.58/0.42. |
| Morphology + safe zone | 3 × 3 close; mask is zeroed outside x ∈ [24, 336], y ∈ [12, 180] at 384 × 192. |
| Contour | Largest 4-neighbor component ≥ 40 px; `touchesBorder`, PCA chord, frontal height and blockage populated. Synthetic card reads ≈ 137 cells chord / 20–50 cells frontal depending on pitch, blockage 10–26%. |
| AR compositing | Camera pixels appear only inside solid cells; cyan rim and smoke wake stay visible. `VideoTex` is uploaded grid-sized with `UNPACK_FLIP_Y_WEBGL` so AR pixels align with the bottom-up mask. |
| Silhouette + Auto-Otsu | Otsu picked T = 172 on the synthetic wall/cardboard split; mask stays inside the safe zone at 2° (no open contour). |
| `?mask=raw` | EMA/hysteresis/morphology/component filter bypassed; safe-zone crop still enforced as a solver-safety invariant. |
| Webcam path | Verified with Edge's fake capture device (`--use-fake-device-for-media-stream`); badge switches to `LIVE`, grid swap rebuilds the pipeline at 256 × 128. |
| Webcam denied | `getUserMedia` rejection shows an amber banner and automatically falls back to the labelled synthetic feed. Zero console errors. |
| Console during runs | Zero console errors. The known one-time Chrome `ReadPixels` performance hint remains from the 5 Hz force readback. |

Vision-loop FPS observed under SwiftShader was ~5–8 Hz (the engine itself was at
5–6 FPS with 8 substeps), which is a CPU-rasterizer limitation, not a
target-hardware measurement. On a real GPU the 66 ms interval leaves the render
loop at 60 FPS, per the spec's 15–20 Hz vision budget.

### Chunk 3 URL switches

| URL | Effect |
| :--- | :--- |
| `?scene=desk` | Synthetic desk feed (default). |
| `?scene=webcam` | Request camera permission; fall back to synthetic on denial. |
| `?clip=https://…/clip.mp4` | Load a user-supplied desk clip into the same pipeline. |
| `?mask=raw` | Raw segmentation debug view (no temporal conditioning). |

## Chunk 4 — Snap-to-Tunnel A/B sanity run (software rasterizer)

Settled averages use the last **8 force readbacks** (≈1.5 s at the 5 Hz
`readPixels` cadence) and report only after `t* ≥ 2` **and** the full **8**-sample
window exists. The window is cleared by mask motion, trim edits, flush, scene
changes, and grid swaps. Sample-count retention is used instead of wall-clock
expiry so slow software-rendered frames still accumulate a usable mean; the HUD
prints the actual `samples / max · seconds` span.

| Check | Result |
| :--- | :--- |
| Freeze / trim / settle | `Space` froze a Plate 12° contour at `t* = 5.23`; the pin button stayed disabled until the full 8-sample window completed (HUD `8/8 · 9.2 s` under SwiftShader), then enabled. |
| Pin Baseline A | `B` stored the settled contour into `MaskTex.a`. The card showed `c_d 1.93`, `c_l +1.00`, blockage `8.6%`, `0% drag / 0% lift`, and `Matched scale`. |
| Ghost contour | Dotted gold Baseline A edge rendered over the live wake after trimming B, and persisted after returning to live. It cleared on scene change and on a 256 × 128 → 384 × 192 grid swap. |
| `%` deltas | Trimmed B (plate chord 29 → 5 cells): `+20% drag`, `−130% lift`, `ΔB −4.7 pts`, amber **Scale mismatch** warning. A same-body re-freeze stayed inside the ±3 pt band and showed **Matched scale** (small window-to-window drift, `−8% drag / −13% lift`, under SwiftShader). |
| Frozen vision feed | Pressed `Space` during the synthetic card's 10–12 s pitch ramp: DeskCam PiP pixels changed while the engine mask stayed fixed at chord `91.1` / frontal `12`, proving the PiP stays live but mask/video uploads are gated. |
| Trim while frozen | Brush drag changed the frozen contour to chord `56.0` / frontal `11` and reset the HUD to `Settling…`; returning live resumed mask uploads. |
| Default boot (384 × 192) | Synthetic desk card reads chord `136.3`, frontal `20` cells, blockage `10.4%`; `DEMO FEED` badge and PiP safe-zone overlay visible at 1920 × 1080. |
| Shortcuts | `Space` snap/freeze, `P` pause/resume, `B` pin Baseline A, `R` flush, `C` calibrate, `1/2` views, `G` grid — all exercised headlessly. |
| Console | Zero console errors across the A/B flow, frozen PiP, trim, matched/mismatch cases, grid swap, and scene switch. |

These are logic/sanity checks under pure CPU rasterization, not target-hardware
performance numbers. The small same-body drift is expected when the 8 readbacks
span several wall-clock seconds on a slow rasterizer; it is not presented as a
physical repeatability claim.

## Day 3 — Test 1: cylinder Strouhal validation (measured)

**Verdict:** the solver produces a clean, stationary vortex street. Measured
`St = 0.2122` at the model's actual `Re = 158.4`. That is **15.6% above**
Roshko's unbounded fit (`0.1836`). A three-diameter blockage control reduces the
excess monotonically from `+15.6%` to `+12.0%` to `+6.1%` as blockage falls from
`17.2%` to `13.0%` to `8.9%`; a straight-line extrapolation reaches `96.5%` of
Roshko at zero blockage. The deviation is therefore consistent with wall
confinement, and it is reported as measured. **No blockage correction is applied**
— see *Why no correction factor* below.

All numbers in this section are from a real run on the Intel Arc 140T GPU in
headless Edge (ANGLE/D3D11), not from the SwiftShader logic checks above.

### 1. Canonical configuration

| Parameter | Value |
| :--- | :--- |
| URL | `/dashboard/?scene=cylinder&sub=12&trace=forces` |
| Grid | `384 × 192` |
| Cylinder | nominal `D = 32`; digitized bounding box `33` cells (see note) |
| Blockage | nominal `32/192 = 16.67%`; digitized `33/192 = 17.19%` |
| Inlet speed | `u_0 = 0.08` lattice units/step |
| Viscosity | `ν_0 = (τ_0 − 0.5)/3 = 0.016667` with `τ_0 = 0.55` |
| Reynolds | `Re = u_0 · L_chord / ν_0 = 0.08 × 33 / 0.016667 = 158.4` |
| Smagorinsky | enabled, `C_s = 0.14`, `τ_floor = 0.525` |
| Forces | pressure-offset Ladd exchange, 3-pass 4×4 reduction |

**Digitization note.** `stampDisc` includes both endpoints, so a requested
diameter of 32 cells produces a 33-cell bounding box. The mask stats and the
telemetry use that measured chord (`33`), so `Re` is `158.4`, not the spec's
assumed `100`. This is a real property of the discretization, not a rounding
choice made for this report. Section 6 covers the consequence for the reference.

### 2. Instrumentation and capture protocol

`LbmEngine` now exposes `enableForceTrace()` / `exportForceTrace()`; the page
installs a debug bridge only when loaded with `?trace=forces`:

```js
window.__aervexelTrace.exportForceTrace()
// { meta: { grid, inletSpeed, nu0, sampleIntervalSteps, ... }, samples: [...] }
```

Every force readback is stored as `{ steps, fx, fy, cd, cl }`, **indexed by lattice
step rather than wall time**. Wall-clock sampling would be non-uniform whenever
headless FPS drifts, which corrupts an FFT. With `?sub=12` the governor is
pinned, and the existing 12-frame `readPixels` cadence produces exactly
`12 × 12 = 144` steps between samples. The exported metadata recovers this
spacing from the data (median of consecutive step deltas) instead of assuming it.

Capture run: 975 readbacks, steps `12 … 140268`, `Δ = 144` steps/sample,
**191.9 s wall-clock at 60 FPS**, zero console errors. That is ≈9.6× the spec's
20-second logging request and spans `340 t*`.

### 3. Stationarity: the UI `Settled` gate is not enough

The product's settled gate completes at `t* ≥ 2` (here step `2196`, `t* = 5.3`).
For a shedding cylinder that gate only means "the mask has not moved and the
rolling window is full"; it does **not** mean the wake is statistically
stationary. Block RMS of `F_y` shows a large startup transient:

| Steps | `t*` | RMS `F_y` | Peak-to-peak |
| ---: | ---: | ---: | ---: |
| 12–5,012 | 0–12 | 0.0044 | 0.018 |
| 5,012–10,012 | 12–24 | 0.0026 | 0.012 |
| 10,012–15,012 | 24–36 | 0.0284 | 0.163 |
| 15,012–20,012 | 36–48 | 0.1238 | 0.497 |
| 20,012–25,012 | 48–60 | 0.1073 | 0.437 |
| 25,012–30,012 | 60–73 | 0.0571 | 0.225 |
| 30,012–35,012 | 73–85 | 0.0737 | 0.262 |
| 40,012 onward | ≥97 | 0.0636–0.0666 | 0.247–0.255 |

The wake needs roughly `t* ≈ 95` to become stationary in this domain. The
analysis therefore discards the first **40,000 steps** (≈`97 t*`) and uses steps
`40,044 … 140,268`: **697 samples, 243 t*, 51.6 shedding cycles**. From that
cutoff every 5,000-step block RMS is within ±4% of the long-run mean. The same
40,000-step cutoff is applied to all three blockage-control runs.

### 4. Spectral method

`scripts/analyze-strouhal.mjs` is dependency-free and does the following:

1. Linear detrend (remove mean and slow drift) over the analysis window.
2. Hann window (`0.5 − 0.5 cos(2πn/(N−1))`).
3. Zero-pad to `N_fft = 8192` (at least 8× the 697-sample record) and run an
   iterative radix-2 FFT.
4. Search only `St ∈ [0.03, 0.45]` (well below Nyquist, which is `St ≈ 1.5` at
   this cadence) and take the largest magnitude bin.
5. Refine the peak with parabolic interpolation in log-magnitude.

The conversion is `St = f_lattice · D / u_0`, where `f_lattice = k / (N_fft · Δ)`
in cycles per lattice step and `D` is the measured chord.

Two resolutions are reported separately:

- **Padded bin spacing:** `0.00035` in `St` — the interpolation grid, not the
  true uncertainty.
- **Rayleigh resolution:** `D / (N · Δ · u_0) = 0.0041` in `St` — the independent
  frequency resolution of a 243 `t*` record.

An independent normalized-autocorrelation estimate is also computed. It picks
the shortest lag carrying ≥85% of the strongest local correlation, because an
asymmetric (sawtooth-like) wake can make the two-period lag the global maximum.

### 5. Measured result

| Quantity | Value |
| :--- | :--- |
| Dominant peak | FFT bin 607, `f = 0.00051445` cycles/step |
| Shedding period | **1,943.8 steps** (`≈4.71 D/u_0`) |
| Cycles in window | 51.6 |
| Spectral SNR | 93.2 dB above the in-band median |
| **Strouhal (FFT)** | **0.2122** |
| Autocorrelation cross-check | 0.2122 (period 1,943.5 steps) |
| Analysis-window resolution | `±0.0041` (Rayleigh) |
| Upward zero-crossing count | 51 crossings → `St ≈ 0.210` (≈1% below FFT; phase jitter from 144-step sampling) |
| `F_y` mean / RMS | `−0.0002` / `0.0649` |
| `F_y` fundamental amplitude | 0.0752 (sine fit) |
| `c_d` mean / RMS | 1.818 / 0.085 |
| `c_l` mean / RMS | −0.0008 / 0.619 |

`mean c_l ≈ 0` and `mean F_y ≈ 0` confirm the expected symmetry; the force
oscillates with zero DC lift while drag stays positive. Robustness checks on the
canonical trace:

| Window | St (FFT) | St (autocorr) |
| :--- | ---: | ---: |
| steps 10,092–140,268 (includes transient tail) | 0.2122 | 0.2091 |
| steps 30,108–140,268 | 0.2122 | 0.2120 |
| steps 40,044–140,268 (primary) | 0.2122 | 0.2122 |
| steps 100,092–140,268 (last 97 `t*`) | 0.2122 | 0.2123 |
| independent 45,000-step preview run (ends mid-transient) | 0.2120 | 0.2060 |

The FFT peak is identical to four decimals in every window and in a separate
run; the autocorrelation converges to it once the startup transient is excluded.
We quote `St = 0.2122 ± 0.004`, where the band is the larger of the Rayleigh
resolution and the estimator/digitization spread — not a formal confidence
interval from repeated realizations.

### 6. Comparison with Roshko's unbounded fit

The reference used by the master spec is the unbounded-cylinder empirical fit

```
St = 0.212 − 4.5 / Re
```

At the spec's assumed `Re = 100` this gives `0.1670`. At this model's actual
`Re = 158.4` it gives **`0.1836`**. Using the wrong `Re` would overstate the
discrepancy, so the honest comparison uses the model's own `Re`:

| Reference basis | `Re` | `St_ref` | Measured | Deviation |
| :--- | ---: | ---: | ---: | ---: |
| Spec assumption | 100 | 0.1670 | 0.2122 | **+27.1%** |
| Actual model | 158.4 | 0.1836 | 0.2122 | **+15.6%** |
| Actual model, nominal `D = 32` | 153.6 | 0.1827 | 0.2058* | +12.6% |

\* Recomputing both `Re` and `St` with the nominal 32-cell diameter. The ±3%
difference between the two digitization choices is smaller than the deviation
being explained.

So the result does **not** match Roshko's unbounded fit, and it is not presented
as if it does. The next section tests the most likely physical reason.

### 7. Blockage: the 16.7% (digitized 17.2%) ratio

Blockage is `H_frontal / N_y`. With the nominal 32-cell body it is `16.67%`; with
the digitized 33-cell box it is `17.19%`. Both are far above the "unbounded"
idealization behind Roshko's fit, and blockage is expected to raise the
shedding frequency of a confined cylinder. To test that rather than assert it,
the same domain was run with three cylinder diameters:

| `D` (cells) | Blockage | `Re` | `St` measured | Roshko at that `Re` | Excess | Cycles | SNR |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 33 | 17.19% | 158.4 | 0.2122 | 0.1836 | **+15.6%** | 51.6 | 93.2 dB |
| 25 | 13.02% | 120.0 | 0.1954 | 0.1745 | **+12.0%** | 25.4 | 78.2 dB |
| 17 | 8.85% | 81.6 | 0.1665 | 0.1569 | **+6.1%** | 31.5 | 84.6 dB |

The excess falls monotonically with blockage. A least-squares line through the
three points gives

```
excess ≈ −3.5% + 113 × blockage      (blockage as a fraction)
```

which extrapolates to **96.5% of Roshko at zero blockage**. In other words,
removing the linear blockage trend leaves a residual of about `−3.5%`, inside
the ±4% band from body digitization and spectral resolution. This is a
consistency check on the *direction and size* of the effect, not a controlled
isolation: the control runs also change `Re` and the number of cells across the
body. A cleaner future experiment would hold `D` and `Re` fixed and vary the
channel height in one grid.

The control is a real measurement, not a correction curve. It is the evidence
for the claim that the +15.6% is a confinement effect rather than a solver bug.

### 8. Alternative explanations considered

| Candidate | Assessment |
| :--- | :--- |
| Smagorinsky eddy viscosity lowering effective `Re` | Would **lower** `St` (Roshko decreases with `Re`), so it cannot produce a +15.6% excess. Wrong sign. |
| Spec's `Re = 100` vs model's 158.4 | Using the actual `Re` already lowers the reference from 0.167 to 0.1836. Using 100 would make the deviation larger (+27%), not smaller. |
| 33-cell vs 32-cell digitization | Shifts `St` by about −3% and `Re` to 153.6. Real, but far smaller than 15.6% and not the main effect. |
| FFT leakage / window choice / cadence | Peak is at the same bin in every window and in a separate run; Rayleigh resolution is 0.0041; cadence is a uniform 144 steps. Not the cause. |
| Startup transient | Excluded: the first 40,000 steps are discarded and the block statistics are stationary from there. |
| Outlet sponge / finite domain | Could contribute, but the blockage control's monotonic trend points to wall confinement as the dominant finite-domain effect. |
| Force-measurement bias | The Ladd exchange is a real boundary force; a bias would more likely change amplitude than the zero-crossing period, and the autocorrelation independently returns the same `St`. |

### 9. Assumptions and limitations

- **2D extruded section.** Roshko's fit is for an unbounded cylinder; this is a
  2D channel with free-slip walls and a 16-cell outlet sponge. Agreement is not
  expected to be exact.
- **One realization per diameter.** The quoted ±0.004 is a resolution/scatter
  estimate, not an ensemble confidence interval.
- **Fixed Smagorinsky model.** `C_s = 0.14` adds eddy viscosity in strained
  regions; the run is not a fixed-`Re` DNS.
- **Digitized body.** The stair-stepped disc's effective hydrodynamic diameter
  is between 32 and 33 cells; `Re` and `St` use the measured 33-cell chord.
- **The 40,000-step cutoff is run-specific.** It was chosen from the measured
  stationarity blocks above, not hard-coded as a universal constant.
- **Blockage control confounds `Re` and resolution.** It supports the confinement
  explanation but does not isolate it.

### 10. Reproduction

Artifacts are checked in under `docs/measurements/`:

| File | Contents |
| :--- | :--- |
| `cylinder-d33-re158.json` | raw 975-sample canonical trace |
| `cylinder-d33-re158.summary.json` | spectral summary |
| `cylinder-d24-re120.json` / `.summary.json` | 13.0% blockage control |
| `cylinder-d16-re81.json` / `.summary.json` | 8.9% blockage control |
| `cylinder-blockage-control.json` | cross-run trend and fit |

```powershell
npm run build
npm run preview -- --port 4173

# canonical run (≈3 min at 60 FPS)
node scripts/capture-force-trace.cjs 140000 docs/measurements/cylinder-d33-re158.json
node scripts/analyze-strouhal.mjs `
  docs/measurements/cylinder-d33-re158.json `
  --start-step 40000 `
  --out docs/measurements/cylinder-d33-re158.summary.json

# blockage controls (≈2 min each)
$env:AERVEXEL_D = "24"
node scripts/capture-force-trace.cjs 80000 docs/measurements/cylinder-d24-re120.json
$env:AERVEXEL_D = "16"
node scripts/capture-force-trace.cjs 80000 docs/measurements/cylinder-d16-re81.json
Remove-Item Env:AERVEXEL_D

node scripts/analyze-strouhal.mjs docs/measurements/cylinder-d24-re120.json `
  --start-step 40000 --out docs/measurements/cylinder-d24-re120.summary.json
node scripts/analyze-strouhal.mjs docs/measurements/cylinder-d16-re81.json `
  --start-step 40000 --out docs/measurements/cylinder-d16-re81.summary.json
node scripts/blockage-control.mjs
```

`scripts/capture-force-trace.cjs` needs `playwright-core` and a local Edge
install. The `?d=` diameter override and `?trace=forces` bridge are debug hooks;
the default cylinder and the normal HUD are unchanged.

### Why no correction factor

The task asks to account for the 16.7% blockage explicitly, not to hide it behind
an invented coefficient. No correction is applied because:

1. The spec supplies an **unbounded** fit, not a confined-cylinder correlation.
2. The only confined result available here is the three-point control above. Its
   linear extrapolation is computed from the same runs and is therefore circular
   as a correction, and it does not isolate `Re` from blockage.
3. Quoting an uncited correction factor would make the number look closer to the
   reference without adding physical information.

The honest report is: `St = 0.2122` at 17.2% blockage, `+15.6%` versus Roshko's
unbounded fit at the model's actual `Re`, with the diameter control showing the
excess shrinking to `+6.1%` at 8.9% blockage and extrapolating to Roshko within
about 3.5% at zero blockage.

### Bottom line

- The vortex street is real, single-frequency, and stationary: 51.6 cycles,
  93 dB spectral SNR, zero-mean lift, positive drag.
- Measured `St = 0.2122 ± 0.004` at `Re = 158.4`.
- Roshko unbounded: `0.1836`; deviation `+15.6%` (or `+27%` if the spec's
  incorrect `Re = 100` were used).
- The 17.2% digitized blockage explains the direction and most of the magnitude
  of the deviation; no fabricated correction is applied.

## Day 3 — Test 2: hostile physical capture (measured)

**Verdict:** the safe-zone invariant holds. Across every normal-mode run the
uploaded mask contained **zero** cells on the domain border. Removing the crop
(`?crop=off`) on the raw path put up to **28 border cells** into the mask on
**41%** of frames — the open-contour leak the crop exists to stop. A frozen
subject control isolates sensor/lighting noise and shows the full pipeline
cutting mask jitter by **73–80%** versus `?mask=raw`. On the *moving* scene an
initial fixed-alpha EMA lost to raw on area stability; replacing it with a
confidence-adaptive EMA fixed that specific failure, and the current build is
**55.5%** better than raw on area step delta while keeping IoU parity. Both the
initial regression and the fix are reported (see §6 and `docs/ITERATION.md`).

No physical webcam or recorded desk footage exists in this environment, so the
hostile feed is a procedural stand-in that runs through the **same** pixels →
segmentation → contour path as a real clip. It is labelled `Hostile Demo Feed`.

### 1. Hostile scene

The synthetic source (`?feed=hostile`) adds the spec's three stressors:

| Stressor | Implementation |
| :--- | :--- |
| Poor overhead lighting | Dim gradient wall, weak top pool, vignette, per-frame sensor grain, 3.1 s exposure swell plus 0.27 s mains flicker |
| Rapid hand sweeps | Card + holding hand sweep ±72 px with a 1.15 s period and an 8° rock |
| Bare-handed cutout at the border | A small bare hand/forearm enters from the bottom edge every 4 s for 1.2 s, clipped by the frame so the raw contour is open |
| Wrist hit | The holding wrist extends below the bottom border on a 3.1 s pulse |

A second mode, `?feed=hostile-static`, freezes the subject at `t = 0.6 s` while
keeping the grain, flicker and exposure animation. That is the control that
separates *sensor noise* from *hand motion*. It is a debug mode, not a product
state.

### 2. Instrumentation

`?trace=vision` installs a debug bridge:

```js
window.__aervexelVision.exportVisionTrace()
// { meta: { scene, feed, raw, crop, grid, ... }, samples: [...] }
```

Each ~15.5 Hz vision tick records:

| Field | Meaning |
| :--- | :--- |
| `areaPx`, `centroidX/Y`, `frontalHeight`, `chordLength`, `blockagePct` | Mask geometry |
| `touchesBorder` | Kept component touches the safe-zone box |
| `outsideSafePx` | Solid cells the safe-zone crop removed this frame |
| `borderCandidatePx` | Solid cells on the outer lattice border **before** crop/filter |
| `borderLeakPx` | Solid cells on the outer lattice border in the **uploaded** mask |
| `maskIoUDelta`, `componentCount` | Temporal change and connected-component count |
| `cd`, `cl`, `settled`, `wakeUnsteadiness`, `steps` | Engine state (honesty context only) |

The analysis drops the first post-calibration sample plus 8 more ticks
(≈0.5 s), because the subject is still sliding in and the EMA/morphology are
settling. Jitter is reported two ways:

- **Step delta:** frame-to-frame change (includes real hand motion).
- **Residual:** RMS of the signal after a centred 5-tick moving average is
  removed (a rough high-frequency jitter estimate).

### 3. Normal-mode leak result

`?mask=raw` still applies the safe-zone crop. Only the explicit debug flag
`?crop=off` removes it, and that flag is not reachable from the UI.

| Run | Crop | Border cells before filter (max) | Border cells uploaded (max) | Frames with a leak |
| :--- | :---: | ---: | ---: | ---: |
| Full pipeline | on | 0 | **0** | 0% |
| `?mask=raw` | on | 29 | **0** | 0% |
| Full pipeline, `?crop=off` | off | 0 | 0 | 0% |
| `?mask=raw&crop=off` | off | 28 | **28** | **40.7%** |
| Static full, crop on | on | 0 | **0** | 0% |
| Static raw, crop on | on | 28 | **0** | 0% |
| Static raw, `?crop=off` | off | 28 | **28** | **100%** |

Two things are worth stating plainly:

1. **The crop is the backstop that guarantees zero.** The same raw path leaks 28
   border cells with the crop off and 0 with it on.
2. **The full pipeline also suppresses the marginal contact on its own.** With
   `crop=off`, conditioning plus the largest-component filter already removed
   the disconnected bare hand, so that run uploaded 0 border cells. That is a
   property of this scene, not a guarantee; the crop is still required for a
   thick connected wrist at the border.

The product HUD already warns when the kept silhouette touches the safe-zone
edge. During the moving run that warning was active on **22.5%** of full-pipeline
frames and **41.6%** of raw frames.

### 4. Jitter: static control

Same scene, same flags, subject frozen; only grain/flicker move.

| Metric | `?mask=raw` | Full pipeline | Change |
| :--- | ---: | ---: | ---: |
| Area step delta (RMS) | 16.74 px | **4.53 px** | **−73.0%** |
| Area residual (RMS) | 13.89 px | **3.41 px** | **−75.5%** |
| Centroid step (combined) | 0.112 cells | **0.024 cells** | **−78.7%** |
| Centroid residual (combined) | 0.081 cells | **0.016 cells** | **−79.9%** |
| Mask IoU delta (mean) | 0.00382 | **0.00115** | **−70.0%** |
| Mean area | 4,185 px | 3,150 px | −1,035 px (hand rejected) |

This is the clean jitter-reduction result: with the subject held still, the
EMA/hysteresis path removes roughly three quarters of the frame-to-frame noise
that the raw threshold passes through.

### 5. Jitter: moving scene

| Metric | `?mask=raw` | Full pipeline | Change |
| :--- | ---: | ---: | ---: |
| Area step delta (RMS) | 166.18 px | **74.01 px** | **−55.5%** |
| Area residual (RMS) | 97.42 px | **36.53 px** | **−62.5%** |
| Centroid step (combined) | 12.54 cells | **11.81 cells** | −5.8% |
| Centroid dx / dy | 12.41 / 1.79 | **11.73** / **1.39** | −5.5% / −22.1% |
| Mask IoU delta (mean) | 0.4180 | 0.4185 | +0.1% (parity) |
| Mean area | 3,189 px | 2,965 px | −224 px (noise/intrusion rejected) |
| Multi-component frames | 27.7% | 27.7% | 0 pts |

With the confidence-adaptive EMA the full pipeline now beats raw on every
jitter metric that matters: area step delta is **55.5%** lower, area residual
**62.5%** lower, centroid step **5.8%** lower, and IoU is at parity rather than
lagging. The largest full-pipeline area jump in the trace fell from **≈1,450 px**
to **323 px**; the largest raw jump is **880 px**. The forearm is no longer
dropped and re-added.

### 6. Post-test iteration: confidence-adaptive EMA

The first Test 2 build used a fixed `alpha = 0.35` EMA. It produced the intended
static noise reduction but lagged the 1.15 s sweep, severed the holding forearm
from the card for a frame, and let the largest-component filter drop it — a
**+129%** area step regression versus raw. That result is preserved in
`docs/ITERATION.md` rather than erased.

The fix replaces the fixed coefficient with a per-cell confidence term:

```text
confidence = |distance - threshold| / max(threshold, 8)     // 0 at threshold
alpha      = clamp(0.35 + 0.9 * min(1, confidence), 0.35, 1)
value      = alpha * current + (1 - alpha) * previous
```

A pixel far from the threshold is almost certainly foreground or background and
now tracks quickly; a pixel near the threshold is ambiguous sensor noise and
keeps the slow smoothing. Before/after on the same capture protocol:

| Moving scene | Fixed EMA (first build) | Confidence-adaptive | Raw reference |
| :--- | ---: | ---: | ---: |
| Area step delta (RMS) | 375.0 px | **74.0 px** | 163.8 → 166.2 px |
| Area residual (RMS) | 255.4 px | **36.5 px** | 96.8 → 97.4 px |
| IoU delta (mean) | 0.3447 | 0.4185 | 0.4185 → 0.4180 |
| Max area step | ≈1,450 px | **323 px** | ≈880 px |

The static control was re-run on the same build and kept its win (73–80% lower
jitter than raw), so the adaptive term did not trade away noise suppression.

### 7. Forces are not a result

The moving-hand runs report `settled = false` on 100% of frames; the HUD stays
on `Settling…`. This is correct: a hand waving through the light is not a steady
aerodynamic body. The `cd`/`cl` fields are recorded only so the trace proves the
engine was live, not as a physical measurement. The static control can partially
settle, but its mask is still a hand at the boundary, so its force values are
not quoted either.

### 8. Assumptions and limitations

- **Synthetic, not photographic.** No webcam or desk clip is available here.
  Grain, flicker and edges are procedural. Absolute pixel metrics will differ on
  a real sensor; the A/B direction should not.
- **One realization per configuration.** 15–18 s at ≈15.5 Hz, 222–274 analysed
  ticks. This is a demonstration, not an ensemble confidence interval.
- **The static control is frozen, not physically held.** It isolates noise but
  does not reproduce micro-tremor.
- **The pre-fix regression was real.** A fixed-alpha EMA lost to raw on moving
  area stability; the confidence-adaptive replacement fixed that case, and both
  the regression and the fix are recorded in `docs/ITERATION.md`. Component
  carry-over was not needed once the EMA tracked the sweep.
- **`?crop=off` is a debug hook.** Normal modes keep the crop; the default
  product never exposes the unsafe path.

### 9. Reproduction

```powershell
npm run build
npm run preview -- --port 4173

# moving hostile scene, ~18 s each
node scripts/capture-hostile-vision.cjs full 18 docs/measurements/hostile-full.json
node scripts/capture-hostile-vision.cjs raw 18 docs/measurements/hostile-raw.json
node scripts/capture-hostile-vision.cjs uncropped 18 docs/measurements/hostile-uncropped.json
node scripts/capture-hostile-vision.cjs raw-uncropped 18 docs/measurements/hostile-raw-uncropped.json

# frozen-subject control, ~15 s each
node scripts/capture-hostile-vision.cjs static-full 15 docs/measurements/hostile-static-full.json
node scripts/capture-hostile-vision.cjs static-raw 15 docs/measurements/hostile-static-raw.json
node scripts/capture-hostile-vision.cjs static-raw-uncropped 15 docs/measurements/hostile-static-raw-uncropped.json

node scripts/analyze-hostile-vision.mjs
```

Artifacts under `docs/measurements/`:

| File | Contents |
| :--- | :--- |
| `hostile-full.json` / `.png` | Moving scene, full pipeline |
| `hostile-raw.json` / `.png` | Moving scene, `?mask=raw` |
| `hostile-uncropped.json` / `.png` | Moving scene, full pipeline + `?crop=off` |
| `hostile-raw-uncropped.json` / `.png` | Moving scene, raw + `?crop=off` failure capture |
| `hostile-static-*.json` / `.png` | Frozen-subject control |
| `hostile-summary.json` | All jitter/leak metrics and comparisons |

`scripts/capture-hostile-vision.cjs` needs `playwright-core` and a local Edge
install. The `?feed=`, `?trace=vision` and `?crop=off` switches are debug hooks;
the default desk feed and HUD are unchanged.

### Bottom line

- Normal modes uploaded **zero** border cells on every frame; the crop is the
  guarantee, and the raw+crop-off failure capture leaks up to 28 cells on 40.7%
  of frames.
- With a frozen subject the full pipeline reduces mask jitter by **73–80%**.
- On the rapid-sweep scene the confidence-adaptive EMA beats raw on area step
  delta (**−55.5%**), area residual (**−62.5%**), and centroid step (**−5.8%**),
  with IoU at parity; the largest area jump fell from ≈1,450 px to 323 px.
- The initial fixed-EMA regression (+129% area step) is preserved in
  `docs/ITERATION.md`; the fix was measured on the same protocol, not asserted.
- No force numbers are claimed from a waving hand.

