# Aervexel — Iteration Log

This file records measurements that changed the design, the evidence behind each
change, and the fixes queued for the next pass. It is deliberately blunt: a
result that looks bad for the pipeline is written down as a regression, not
smoothed into an average.

---

## Iteration 1 — Day 3 hostile capture (Test 2)

**Trigger.** Day 3 Test 2: does the vision pipeline actually reduce jitter and
stop an open contour from leaking into the pressure field under bad light, fast
hand motion, and border contact?

**Setup.** No physical webcam or recorded desk clip exists in this environment,
so the capture uses a procedural hostile feed driven through the real
pixels → segmentation → contour path. Everything below is reproducible with the
scripts in `docs/BENCHMARKS.md`. The scene is the same for every run; only
`?mask=raw` and `?crop=off` change, which isolates the pipeline.

Three structural facts frame the results:

1. `?mask=raw` bypasses EMA, hysteresis, morphology and the largest-component
   filter. It **still applies the safe-zone crop**.
2. `?crop=off` is the only crop bypass. It is a debug hook, unreachable from the
   product UI, used solely to produce the failure capture.
3. `?feed=hostile-static` freezes the subject but keeps grain/flicker animating.
   It separates sensor/lighting jitter from hand motion.

### What held

- **Open-contour leak prevention: confirmed.** In every normal-mode run the
  uploaded mask had **zero** cells on the outer lattice border. The raw path
  carried up to **29** border cells before the crop; the crop removed all of
  them. Removing the crop (`?mask=raw&crop=off`) leaked **28** border cells on
  **40.7%** of moving frames and **28** cells on **100%** of static frames.
- **Static jitter reduction: confirmed.** With the subject frozen, the full
  pipeline cut mask jitter by roughly three quarters versus raw:
  area step RMS `16.74 → 4.53 px` (−73.0%), area residual `13.89 → 3.41 px`
  (−75.5%), centroid step `0.112 → 0.024` cells (−78.7%), IoU delta
  `0.00382 → 0.00115` (−70.0%). This is the EMA/hysteresis path doing its job.
- **Intrusion rejection.** The full pipeline's mean area was ~224 px smaller
  than raw on the moving scene and ~1,035 px smaller when static, because the
  largest-component filter drops the disconnected bare hand.

Failure captures (raw + `crop=off`, moving and static):
`docs/measurements/hostile-raw-uncropped.png` and
`docs/measurements/hostile-static-raw-uncropped.png`. The static one shows a bare
hand/forearm sitting on the bottom border every frame with the crop disabled.

### What regressed (first build, fixed-alpha EMA)

The first Test 2 build used a fixed `alpha = 0.35` EMA. On the **moving** scene
it was not a clean win:

| Metric (first build) | `?mask=raw` | Full pipeline | Change |
| :--- | ---: | ---: | ---: |
| Area step delta (RMS) | **163.8 px** | 375.0 px | **+129%** |
| Area residual (RMS) | **96.8 px** | 255.4 px | +164% |
| Centroid step (combined) | 12.65 cells | **12.25 cells** | −3.1% |
| Mask IoU delta (mean) | 0.4185 | **0.3447** | **−17.6%** |
| Max area step | ≈880 px | ≈1,450 px | forearm drop |
| Multi-component frames | 26.6% | 30.7% | +4.1 pts |

The trace explained it: the largest full-pipeline area jumps were ≈1,450 px,
matching the holding forearm's area. During the 1.15 s sweep the EMA lagged the
moving arm; the arm's connection to the card occasionally fell below hysteresis
for a single frame, the largest-component filter dropped the forearm, and the
next frame re-attached it. Raw thresholding has no temporal lag, so it kept the
arm attached and reported a smoother area series — at the cost of 29 border
candidates and a mean area inflated by the intruding hand.

This was a real trade-off, not noise: the static control showed the EMA removing
noise, and the moving scene showed its lag cost.

### The fix that shipped: confidence-adaptive EMA

The regression came from applying the same smoothing to a clearly-moving arm as
to near-threshold noise. The fix makes the EMA coefficient per-cell and
confidence-based:

```text
confidence = |distance - threshold| / max(threshold, 8)     // 0 at threshold
alpha      = clamp(0.35 + 0.9 * min(1, confidence), 0.35, 1)
value      = alpha * current + (1 - alpha) * previous
```

A pixel far from the threshold is almost certainly foreground or background and
tracks quickly; a pixel near the threshold is ambiguous sensor noise and keeps
the slow smoothing. `MaskPipeline.ts` stores the confidence field during
segmentation and uses it in the EMA/hysteresis pass. The safe-zone crop,
morphology, and component filter are unchanged.

### Outcome (same protocol, current build)

| Metric | `?mask=raw` | Full pipeline | Change |
| :--- | ---: | ---: | ---: |
| Area step delta (RMS) | 166.18 px | **74.01 px** | **−55.5%** |
| Area residual (RMS) | 97.42 px | **36.53 px** | **−62.5%** |
| Centroid step (combined) | 12.54 cells | **11.81 cells** | −5.8% |
| Centroid dx / dy | 12.41 / 1.79 | **11.73 / 1.39** | −5.5% / −22.1% |
| Mask IoU delta (mean) | 0.4180 | 0.4185 | +0.1% (parity) |
| Max area step | ≈880 px | **323 px** | forearm drop removed |
| Multi-component frames | 27.7% | 27.7% | 0 pts |

The static control was re-run on the same build and kept its win (area step
−73.0%, centroid step −78.7%, IoU −70.0% versus raw). The leak result was
re-checked: full/raw crop-on still upload **0** border cells; raw+crop-off still
leaks **28** cells on **40.7%** of moving frames.

**Component-continuity carry-over was not needed.** Once the EMA tracked the
sweep, the forearm stayed attached and the ~1,450 px drop vanished, so the
simpler fix was kept. It remains a fallback if a real sensor with heavier noise
reintroduces component switching; it is not in the current build.

---

## Iteration 2 — Day 4 HUD display smoothing

**Trigger.** The vision EMA cut moving area step RMS to 74 px, but the number
still moved with the hand. The HUD did not show `areaPx`/centroid at all, so the
jitter was implicit in the silhouette readout rather than legible. The fix is a
short moving average on the *displayed* value only.

**Change.** `dashboard/src/vision/SilhouetteSmoothing.ts` applies a 450 ms
wall-clock EMA to the HUD's `areaPx` and centroid. It snaps to the raw value on
the first sample, when the subject disappears, and on a one-tick area jump above
50% (snap/freeze, scene switch, re-acquisition). It also rejects a non-positive
`dt`, so a duplicate render cannot advance the value twice.

The physics path is untouched: the uploaded mask, IoU motion gate, pin/settle
gates, Baseline A metrics and force means all use the unsmoothed `MaskStats`.
The two HUD rows are labelled `area · display` / `centroid · display` with an
inline note that the mask and settled means stay raw.

**Measurement.** The same captured full-pipeline traces were replayed at the
HUD's 5 Hz telemetry cadence and run through the identical formula
(`scripts/analyze-hostile-vision.mjs`). This is an offline replay of the trace,
not a screen recording.

| Displayed series (5 Hz) | Unsmoothed | Smoothed | Change |
| :--- | ---: | ---: | ---: |
| Moving area step RMS | 194.3 px | **102.2 px** | **−47.4%** |
| Moving centroid step RMS | 33.31 cells | **12.86 cells** | **−61.4%** |
| Moving area residual (RMS) | 120.6 px | **56.1 px** | **−53.5%** |
| Static area step RMS | 5.93 px | **3.18 px** | **−46.4%** |
| Static centroid step RMS | 0.033 cells | **0.011 cells** | **−65.3%** |

The 5 Hz centroid step is larger than the 15.4 Hz vision-tick number (33.31 vs
11.81 cells) because each displayed sample spans more hand motion. The
comparison above is unsmoothed versus smoothed at the same cadence. A headless
Edge smoke run at 1280 × 720 rendered both display rows with zero console
errors (6 s hostile feed, not a new performance capture).

**What did not change.** The raw-versus-full comparison, leak invariant and IoU
parity are identical: moving area step `166.18 → 74.01 px` (−55.5%), static
centroid step `−78.7%`, uploaded border cells `0` in every crop-on run. The
display EMA is presentation only and has no effect on those measurements.

---

## Proposed fixes still open (Day 4)

1. **Component-continuity carry-over (fallback).** If real footage shows the
   forearm still dropping under heavier grain, keep a secondary component that
   overlaps the dilated previous kept mask. Not implemented; would need its own
   before/after capture.
2. **Re-run on real footage.** The synthetic feed cannot prove sensor-specific
   behaviour. This stays the top external blocker.

Acceptance for any further vision change:

- static: full pipeline still ≥ 70% lower area/centroid jitter than raw;
- moving: full-pipeline area step RMS ≤ raw (currently 74 vs 166 px);
- leak: full/raw crop-on still upload **0** border cells;
- no regression in `verify-chunk4.cjs` or `verify-day3.cjs`.

---

## Honest limitations

- **Synthetic, not photographic.** The feed is procedural. Absolute pixel
  numbers will differ on a real sensor; the A/B direction should not.
- **One realization per configuration.** 222–274 analysed ticks per run. This is
  a demonstration, not an ensemble confidence interval.
- **Forces are not quoted.** A waving hand is not a steady aerodynamic body;
  `settled` was false on 100% of moving frames. The `cd`/`cl` fields exist only
  to prove the engine was live.
- **`crop=off` is not a product state.** It exists only to expose the failure the
  crop prevents.

---

## Iteration 2 — audit hardening pass (2026-12-14)

**Trigger.** A read-only audit of the whole app (state machine, both engines, the
vision pipeline, the 3D workbench, the 2D HUD) produced a defect list; this
iteration works every item and keeps `tsc --noEmit` clean after each batch.

**Correctness fixes (behaviour changes).**

- **App state machine.** `toggleFullscreen` is now a pure state update with the
  Fullscreen API call decoupled from the updater, so a rejected
  `requestFullscreen()` can no longer desync the layout. 3D fullscreen was dead
  code inside `Workspace3D`; it is lifted to `App` (`fullscreen3D`) so `F` works
  in both modes and no longer writes the 2D `isFullscreen`. `Copy Lab Link`
  emitted only 2D parameters; it now writes `mode=3d` plus
  `cad/grid3d/u0/tau/les/aoa/yaw/roll/scale/clearance/ground/refarea/wall3d`, and
  `read3DUrlInit` round-trips all of them.
- **Comparison flow.** Baseline A was being cleared on every scene change, which
  silently broke the "compare two different bodies" flow; it now survives
  body→body switches and is still cleared on grid/clip/camera changes. Scene
  changes also `flush()` the field, so a previous wake cannot be credited to the
  new body.
- **Keyboard.** Shortcuts no longer fire from `INPUT`/`TEXTAREA`/`SELECT`/
  contenteditable targets or while Ctrl/Meta/Alt is held (previously `Ctrl+R`
  both reloaded *and* flushed). 2D-only shortcuts are gated out of 3D mode, and
  `P`/`R`/`F` are routed to the 3D workspace.
- **Perturbation ordering.** The startup symmetry break was armed from the mask
  edit, i.e. using the *previous* body's chord. It is now deferred:
  `setMask`/`clearMask`/`paintAt` set a pending flag and the arming happens at
  the end of `syncMask`, once `maskStats` describes the new geometry. Vision
  frames (which pass `stats`) deliberately do not re-arm.
- **Telemetry gates.** `evaluateTelemetryState` hard-coded the 2D `PHYSICS`
  thresholds, so the 3D solver silently inherited the 2D `t*` gates. It now
  takes a `TelemetryPhysicsProfile`; 3D passes `TELEMETRY_3D` (10 / 22).
- **Step accounting.** The WebGL2 and WebGPU 2D backends advanced `steps` by
  `this.substeps` even when the governor had clamped the loop to
  `activeSubsteps`, inflating every step-indexed export. Both now advance by the
  number of passes actually encoded. The 3D force slots gained `settleSteps` so
  telemetry uses the settle clock while CSV/report exports keep the total step
  index.
- **3D solid changes.** Every transform/ground/wall sync used to flush the field
  immediately, so a drag re-initialised the solver dozens of times. The flush is
  now deferred to the first idle frame after the gesture.
- **Engines.** `paintAt` now resets the Bouzidi fraction buffer to the centred
  value where it repaints, so wall distances from an erased body cannot survive
  as reflection offsets. `forceTrace` trimming switched from a per-sample
  `shift()` (O(n) on a 100–200k array) to a chunked `splice`. `probeWebGpu3D`
  created a throwaway adapter before `create()` requested a second one; the caps
  are now derived from the adapter the solver actually keeps.
- **Vision.** Desk/Webcam capture composites the camera frame into the lattice,
  which only the WebGL2 path implements — the WebGPU backend is now blocked for
  those scenes (URL parse, toggle with an explicit message, and a self-healing
  effect) instead of silently rendering an empty tunnel. Non-2:1 sources are
  centre-cropped instead of stretched, so silhouettes and the drag measured from
  them keep a square pixel aspect.
- **Import.** `flattenSvgPath` handled `M/L/H/V/C/Q/Z` only; `A/a`, `S/s` and
  `T/t` are now implemented (arc endpoint→centre conversion sampled at 1/16 turn,
  reflected control points for the smooth shorthands).
- **Voxelizer.** Interior testing used a signed winding (`winding >= 1`), so a
  mirrored mesh — inverted normals, a common STL defect — voxelized as hollow.
  Only a zero winding now means "outside", which is orientation-independent.
- **3D view.** The polar tab plotted `c_l`/`c_d` against sample index with fixed
  y-ranges; it now plots against the swept angle with data-derived ranges. Sweeps
  derive every step from the transform captured at start (instead of compounding
  the previous step), skip timed-out steps instead of plotting a transient as a
  steady coefficient, and reset Baseline A on preset/import/grid changes. The
  streamline and Q-wake meshes reuse persistent dynamic attributes with a draw
  range instead of allocating fresh `BufferAttribute`s every frame.
- **HUD.** The settling-gate marker was pinned at `left: 25%`; it is now derived
  from the profile's minimum gate and the actual bar span. The airfoil chord label
  is live (`stats.chordLength`) instead of the literal `c ≈ 56 px`. Slider ranges
  match what the engines clamp to (wake rake 0.15–0.92, 2D inlet ≤ 0.12, 3D inlet
  ≤ 0.14, 3D `tau_0` floor from `PHYSICS_3D.tauFloor`).
- **Export.** The 3D force-trace header reported `nu0` from the raw `tau0`, while
  the solver clamps to `PHYSICS_3D.tauFloor`; the header now reports the clamped
  viscosity.

**Not fixed, by design.** `applySweepStep` in the 2D path *does* call
`engine.flush()` in both branches; the audit flagged it, the code was correct.

**Verification.** `npx tsc --noEmit` after each batch: clean. The 3D workbench
changes are structural (state and buffer ownership), not physics: no coefficient
claim in this repo depends on them. Ranges and labels changed, so the next
screenshot pass should refresh `public/dashboard-*.png`.

