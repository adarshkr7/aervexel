# Aervexel — Master Engineering Specification & Day-by-Day Implementation Report

**Target Event:** Silicon Valley Buildathon (Devpost)\
**Product Identity:** Zero-install, browser-native **paper-and-cardboard wind tunnel** — hold a physical cutout up to a webcam (or test on bundled real-desk footage), freeze the isolated silhouette, physically fold or tape modifications at your desk, and compare settled 2D wake behavior and relative section drag/lift deltas in seconds.\
**Hard Deadline:** December 15, 2026 @ 8:45 PM PST (**December 16, 2026 @ 10:15 AM IST**)\
**Recommended Submission Lock:** December 15, 2026 @ 11:30 PM IST (10:00 AM PST) — *Absolute backup lock: December 16 @ 6:30 AM IST (Dec 15 @ 5:00 PM PST).*

---

## Executive Control Sheet

| Engineering Dimension | Locked Decision | Rationale |
| :--- | :--- | :--- |
| **Core USP** | Tangible physical-object-to-CFD A/B prototyping bench with AR-composited video inside the tunnel | Avoids competing head-on with mature NACA airfoil apps (`Web-LBM`, `Aeolus`, `Kutta`); directly embodies the Buildathon's *"workbench"* prompt. |
| **GPU Fluid Engine** | **Single universal WebGL2** (`EXT_color_buffer_float`, 3+1 `RGBA32F` MRT attachments) | Covers \~97–98% of desktop/mobile browsers natively; eliminates WebGPU's \~10% browser cliff and cuts shader/QA scope in half. |
| **Fluid Model** | 2D D2Q9 BGK + wall-safe Smagorinsky LES ($C_s = 0.14$, $\tau_0 \ge 0.525$) at $Re \in [150, 600]$ | Stable around jagged pixel staircases; avoids TRT $\tau^-$ blowups at low viscosity and avoids boundary-layer over-dissipation near solid links. |
| **Grid & Pacing** | Default $384 \times 192$ (73,728 cells), adaptive `4–8` substeps/frame + $256 \times 128$ Fast toggle | Keeps estimated VRAM under \~10 MB and lets an automatic frame-time governor protect smoothness on integrated GPUs. |
| **Vision & Geometry** | **CPU (`Canvas2D` + `Uint8Array`) at 15–20 Hz**, decoupled from 60 FPS WebGL2 render loop | 73,728 pixels takes \~1–3 ms in JS/TS and provides exact BFS component isolation, border-touch checks, and PCA chord extraction without painful fragment-shader hacks. |
| **Force Readback** | Pressure-offset-corrected Ladd momentum exchange $\to$ 3-pass $4 \times 4$ GPU downsample ($6 \times 3$) $\to$ double-buffered PBO (`fenceSync`) with 5 Hz `readPixels` fallback | Prevents pipeline stalls and prevents open-contour ambient pressure leaks when fingers or wrists touch the frame edge. |
| **Scientific Guardrails** | Lowercase 2D section indices ($c_d, c_l$), `Settling...` gate during motion, `Blockage %` monitor, and matched-scale A/B validation | Never fakes 3D flight polars or moving-hand forces; delivers scientifically valid comparative 2D wake and drag deltas. |
| **Zero-Friction Boot** | Opens directly onto **3 bundled real-desk MP4 clips** running live through the exact same GPU/CPU pipeline | Zero login, zero API keys, zero camera permission wall on load; judges see real fingers and folded paper bending smoke at second 0. |

---

## 1. Repository Blueprint & Application State Machine

### 1.1 Exact Directory & File Structure

```text
aervexel/
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── tailwind.config.ts
├── public/
│   └── clips/
│       ├── card-pitch.mp4          # Clip 1 (Default): Flat index card -> folded cambered wing (~500 KB)
│       ├── block-fairing.mp4       # Clip 2: Boxy cardboard block -> taped sloped tail (~500 KB)
│       └── plate-cone.mp4          # Clip 3: Blunt flat plate -> taped paper nose cone (~500 KB)
├── docs/
│   ├── ITERATION.md                # Day 3 verified failure captures, Strouhal check, user test logs
│   └── BENCHMARKS.md               # Real Day 1 hardware FPS/ms profiling table (no guesses)
└── src/
    ├── main.tsx
    ├── App.tsx                     # Viewport shell, keyboard shortcuts, state coordinator
    ├── types/
    │   └── simulation.ts           # Shared TypeScript interfaces for MaskStats, Telemetry, BaselineA
    ├── engine/
    │   ├── glContext.ts            # WebGL2 boot, EXT_color_buffer_float check, FBO/texture helpers
    │   ├── LbmEngine.ts            # Main simulation controller (step loop, adaptive substeps, resize)
    │   ├── ForceReducer.ts         # 3-pass 4x4 downsample + PBO/fenceSync + 5 Hz fallback
    │   ├── shaders/
    │   │   ├── fullscreen.vert.glsl
    │   │   ├── lbmStep.frag.glsl   # Pull-stream, boundaries, refill, BGK+Smagorinsky, Ladd exchange
    │   │   ├── dyeAdvect.frag.glsl # Semi-Lagrangian manual-bilinear smoke rake advection
    │   │   ├── reduce4x4.frag.glsl # 4x4 box summation pass for ForceReducer
    │   │   └── display.frag.glsl   # Smoke+Vorticity / Velocity+Wake + AR video + Baseline A ghost
    │   └── presets.ts              # Hidden ?scene=cylinder generator + brush capsule stamp helper
    ├── vision/
    │   ├── VideoSource.ts          # Unified abstraction over bundled <video> clips & getUserMedia()
    │   ├── MaskPipeline.ts         # 15-20 Hz Canvas2D grab, Empty-Desk Diff, Silhouette mode, EMA/morph
    │   └── ContourAnalyzer.ts      # 4-neighbor BFS, border-touch, IoU motion, blockage, frontal H, PCA chord
    └── ui/
        ├── TopInstrumentBar.tsx    # Source toggle (Desk Clips / Live Cam / Draw), View mode, Grid toggle
        ├── TelemetryHud.tsx        # c_d, c_l, A/B % deltas, Blockage %, Re, Settling/Border warnings
        ├── CaptureControls.tsx     # Calibrate Desk, Mode switch, Sensitivity, Snap-to-Tunnel, Trim Eraser
        ├── BaselineCompareCard.tsx # Pin Baseline A, Matched-Scale check, Reset, Physics Scope popover
        └── DeskCamPip.tsx          # Corner PiP preview showing raw physical input + safe-zone guide box
```

### 1.2 Core State Machine & Mode Transitions

```text
[BOOT]
  └─► Probe WebGL2 + EXT_color_buffer_float
        ├─ Fail ─► Render clean compatibility screen (no silent black canvas)
        └─ Pass ─► Load Clip 1 (card-pitch.mp4) into VideoSource
                     └─► Enter [LIVE_DESK_MODE] immediately at t = 0s

[LIVE_DESK_MODE] (Continuous fluid stepping + 15-20 Hz mask updates)
  ├─ Mask IoU delta > 1.5% ──► Force HUD displays "Settling..." (streamlines remain live)
  ├─ Border touched == true ─► Force HUD displays "Open contour — Snap & Trim to measure"
  ├─ User presses Space / "Snap & Test" ──► Freeze current mask ──► Enter [SNAP_TUNNEL_MODE]
  └─ User clicks "Use My Webcam" ──► Request getUserMedia()
        ├─ Granted ─► Switch VideoSource to webcam (offer 1-click "Calibrate Empty Desk")
        └─ Denied  ─► Non-blocking toast + stay cleanly on Simulated Desk Cam / Draw Mode

[SNAP_TUNNEL_MODE] (Static frozen silhouette for rigorous 2D telemetry)
  ├─ Optional: User swipes Trim-Stick Eraser over holding stick/fingers
  ├─ Settling gate runs until convective time t* = (steps * u0) / L_ref >= 2.0 (~1.2–1.8 s)
  ├─ Once settled: display rolling 1.5 s mean of (c_d, c_l, wake width, blockage %)
  ├─ User clicks "Pin Baseline A" ─► Store mask into MaskTex.A (ghost) + snapshot BaselineA metrics
  └─ User clicks "Return to Live Cam" ─► Resume [LIVE_DESK_MODE] with Baseline A ghost overlay visible
                                         so physical Prototype B can be aligned at matched scale
```

---

## 2. Mathematical & WebGL2 GPU Engine Specification

### 2.1 D2Q9 Lattice Constants & Nondimensional Regime

Define the 9 discrete lattice velocities $\vec{c}_i$, weights $w_i$, and opposite indices $\bar{i}$:

| Index $i$ | Velocity $\vec{c}_i = (c_{ix}, c_{iy})$ | Weight $w_i$ | Opposite $\bar{i}$ | Packing Texture Channel |
| :---: | :---: | :---: | :---: | :--- |
| `0` | $(0, 0)$ | $4/9$ | `0` | `Tex0.r` |
| `1` | $(+1, 0)$ | $1/9$ | `3` | `Tex0.g` |
| `2` | $(0, +1)$ | $1/9$ | `4` | `Tex0.b` |
| `3` | $(-1, 0)$ | $1/9$ | `1` | `Tex0.a` |
| `4` | $(0, -1)$ | $1/9$ | `2` | `Tex1.r` |
| `5` | $(+1, +1)$ | $1/36$ | `7` | `Tex1.g` |
| `6` | $(-1, +1)$ | $1/36$ | `8` | `Tex1.b` |
| `7` | $(-1, -1)$ | $1/36$ | `5` | `Tex1.a` |
| `8` | $(+1, -1)$ | $1/36$ | `6` | `Tex2.r` |

* **Speed of sound squared:** $c_s^2 = 1/3$.
* **Inlet velocity:** $u_0 = 0.08$ lattice units (Mach number $Ma = u_0 \sqrt{3} \approx 0.1386$, safely inside the incompressible limit).
* **Startup ramp:** $u_{\text{in}}(t) = u_0 \cdot \min(1.0,\ t / 100.0)$ over the first 100 steps after boot or reset to prevent acoustic pressure waves.
* **Viscosity & Reynolds number:** Base kinematic viscosity $\nu_0 = c_s^2 (\tau_0 - 0.5)$. Enforce a hard floor $\tau_0 \ge 0.525$ ($\nu_0 \ge 0.00833$). For a typical cutout chord/diameter $L_{\text{ref}} \in [30, 65]$ cells, this operates cleanly in **$Re = u_0 L_{\text{ref}} / \nu_0 \in [150, 620]$** where boundary layers remain well-resolved across 5–15 lattice cells.

### 2.2 WebGL2 Texture & Framebuffer Memory Layout

**Critical WebGL2 Extension Rules (Mandatory to Prevent Silent Black Screens):**

1. Request `gl.getExtension('EXT_color_buffer_float')` at startup and verify `gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE`.
2. Set `TEXTURE_MIN_FILTER = gl.NEAREST` and `TEXTURE_MAG_FILTER = gl.NEAREST` on **every** `RGBA32F` texture (`EXT_color_buffer_float` does not enable linear filtering without `OES_texture_float_linear`).
3. Do **not** rely on `EXT_float_blend` (additive float blending throws `INVALID_OPERATION` on GPUs without it); use explicit shader summation passes instead.

| Resource Name | Dimensions (Default) | Format / Type | Filtering | Contents | Est. VRAM |
| :--- | :--- | :--- | :--- | :--- | :---: |
| `Tex0_A / Tex0_B` | $384 \times 192$ ($\times 2$) | `RGBA32F` / `FLOAT` | `NEAREST` | $(f_0, f_1, f_2, f_3)$ | 2.36 MB |
| `Tex1_A / Tex1_B` | $384 \times 192$ ($\times 2$) | `RGBA32F` / `FLOAT` | `NEAREST` | $(f_4, f_5, f_6, f_7)$ | 2.36 MB |
| `Tex2_A / Tex2_B` | $384 \times 192$ ($\times 2$) | `RGBA32F` / `FLOAT` | `NEAREST` | $(f_8, \rho, u_x, u_y)$ | 2.36 MB |
| `ForceTex` | $384 \times 192$ ($\times 1$) | `RGBA32F` / `FLOAT` | `NEAREST` | $(F_x, F_y, \text{isWallFluid}, 0)$ | 1.18 MB |
| `ReduceL1 / L2 / L3` | $96 \times 48$, $24 \times 12$, $6 \times 3$ | `RGBA32F` / `FLOAT` | `NEAREST` | $4 \times 4$ box-summed force pyramid | 0.08 MB |
| `MaskTex` | $384 \times 192$ ($\times 1$) | `RGBA8` / `UNSIGNED_BYTE` | `NEAREST` | `R`=currSolid, `G`=prevSolid, `B`=safeZone, `A`=pinnedA | 0.29 MB |
| `Dye_A / Dye_B` | $384 \times 192$ ($\times 2$) | `RGBA16F` or `RGBA8` | `NEAREST` | Smoke ribbon density (`R`), secondary marker (`G`) | 0.59 MB |
| `VideoTex` | $384 \times 192$ ($\times 1$) | `RGBA8` / `UNSIGNED_BYTE` | `LINEAR` | Live/clip frame for AR compositing inside solid mask | 0.29 MB |
| **Total GPU Footprint** | — | — | — | **All solver, vision, dye & reduction buffers** | **\~9.51 MB** |

*(Note: `FBO_Step_A` and `FBO_Step_B` bind 4 color attachments: `[Tex0, Tex1, Tex2, ForceTex]`. WebGL2 guarantees `MAX_COLOR_ATTACHMENTS >= 4` and `MAX_DRAW_BUFFERS >= 4` universally.)*

### 2.3 Pass-by-Pass GLSL Algorithm Specifications

#### Pass 1: Fused Pull-Stream, Refill, Boundaries, BGK + Wall-Safe Smagorinsky, & Ladd Force (`lbmStep.frag.glsl`)

Execute on every substep (`4–8` times per animation frame). Use `texelFetch` with integer coordinates `ivec2 p = ivec2(gl_FragCoord.xy)`.

1. **Check Solid State:** Read `mask = texelFetch(uMaskTex, p, 0)`. Let `currSolid = mask.r > 0.5` and `prevSolid = mask.g > 0.5`.
   * If `currSolid`: write equilibrium $(\rho = 1, \vec{u} = 0)$ to `Tex0..Tex2`, write `(0,0,0,0)` to `ForceTex`, and return immediately.
2. **Fresh-Node Equilibrium Refill (`prevSolid && !currSolid`):**
   * Loop over the 8 immediate neighbors `p + offset`. Accumulate `rhoSum` and `uSum` ONLY from neighbors where `prevSolid == false && currSolid == false`.
   * If `validCount > 0`: set $\rho = \text{clamp}(\text{rhoSum}/\text{validCount}, 0.8, 1.2)$ and $\vec{u} = \text{clampMagnitude}(\text{uSum}/\text{validCount}, 0.12)$.
   * If `validCount == 0` (fast hand teleportation spanning multiple cells): set $\rho = 1.0, \vec{u} = (0.0, 0.0)$.
   * Compute $f_i^{\text{eq}}(\rho, \vec{u})$ for $i = 0 \dots 8$, store into `Tex0..Tex2`, write `(0,0,0,0)` to `ForceTex`, and return.
3. **Pull-Streaming with Inline Halfway Bounce-Back & Free-Slip Walls:**
   * For each direction $i \in \{0 \dots 8\}$, inspect source cell $q = p - \vec{c}_i$:
     * **Top/Bottom Free-Slip Walls:** If $q.y < 0$ or $q.y \ge N_y$, reflect vertically (pull the $y$-mirrored population from $(p.x - c_{ix}, p.y)$: e.g., at bottom wall $y=0$, incoming $f_2 \leftarrow f_4$, $f_5 \leftarrow f_8$, $f_6 \leftarrow f_7$ from current row).
     * **Solid Bounce-Back:** If `q` is inside bounds and `isSolid(q)`: pull opposite population $f_{\bar{i}}(p)$ from the *current* cell $p$ (halfway bounce-back).
     * **Standard Fluid Pull:** Otherwise pull $f_i(q)$ from source cell $q$.
4. **Inlet & Outlet Boundary Conditions:**
   * **Left Inlet ($p.x == 0$):** Apply Zou–He velocity inlet for $(u_x = u_{\text{in}}, u_y = 0)$:

     $$
     \rho = \frac{1}{1 - u_{\text{in}}}\left[f_0 + f_2 + f_4 + 2(f_3 + f_6 + f_7)\right]
     $$

     $$
     f_1 = f_3 + \frac{2}{3}\rho u_{\text{in}}, \quad f_5 = f_7 - \frac{1}{2}(f_2 - f_4) + \frac{1}{6}\rho u_{\text{in}}, \quad f_8 = f_6 + \frac{1}{2}(f_2 - f_4) + \frac{1}{6}\rho u_{\text{in}}
     $$
   * **Right Outlet ($p.x == N_x - 1$):** Zero-gradient copy of all 9 populations from $(N_x - 2, p.y)$.
5. **Macroscopic Moments & Safety Clamping:**
   * $\rho = \sum_{i=0}^8 f_i$, $\quad u_x = \frac{(f_1 + f_5 + f_8) - (f_3 + f_6 + f_7)}{\rho}$, $\quad u_y = \frac{(f_2 + f_5 + f_6) - (f_4 + f_7 + f_8)}{\rho}$.
   * Clamp $\rho \in [0.7, 1.3]$ and speed $|\vec{u}| \le 0.18$ (preserving direction) before equilibrium evaluation to guarantee crash-proof stability under erratic physical gestures.
6. **Equilibrium & Wall-Safe Smagorinsky Collision:**
   * Compute standard D2Q9 equilibrium:

     $$
     f_i^{\text{eq}} = w_i \rho \left(1 + 3(\vec{c}_i \cdot \vec{u}) + \frac{9}{2}(\vec{c}_i \cdot \vec{u})^2 - \frac{3}{2}|\vec{u}|^2\right)
     $$
   * Check if any of the 8 neighbors of $p$ is solid (`isWallAdjacent`).
   * **16-Cell Outlet Sponge Layer:** If $p.x > N_x - 17$, ramp base relaxation time quadratically from $\tau_0$ up to $\tau_{\text{sponge}} = 1.6$ to damp outgoing wake reflections.
   * If `!isWallAdjacent && uEnableSmagorinsky`:
     * Compute non-equilibrium stress components from $f_i^{\text{neq}} = f_i - f_i^{\text{eq}}$:

       $$
       \Pi_{xx}^{\text{neq}} = f_1^{\text{neq}} + f_3^{\text{neq}} + f_5^{\text{neq}} + f_6^{\text{neq}} + f_7^{\text{neq}} + f_8^{\text{neq}}
       $$

       $$
       \Pi_{yy}^{\text{neq}} = f_2^{\text{neq}} + f_4^{\text{neq}} + f_5^{\text{neq}} + f_6^{\text{neq}} + f_7^{\text{neq}} + f_8^{\text{neq}}
       $$

       $$
       \Pi_{xy}^{\text{neq}} = f_5^{\text{neq}} - f_6^{\text{neq}} + f_7^{\text{neq}} - f_8^{\text{neq}}
       $$
     * Frobenius norm $\|\Pi^{\text{neq}}\|_F = \sqrt{(\Pi_{xx}^{\text{neq}})^2 + (\Pi_{yy}^{\text{neq}})^2 + 2(\Pi_{xy}^{\text{neq}})^2}$.
     * Effective relaxation time ($C_s = 0.14$):

       $$
       \tau_{\text{eff}} = \frac{1}{2}\left(\tau_{\text{base}} + \sqrt{\tau_{\text{base}}^2 + 18\sqrt{2}\, C_s^2 \, \|\Pi^{\text{neq}}\|_F / \rho}\right)
       $$
   * Else: $\tau_{\text{eff}} = \tau_{\text{base}}$ (reverts wall-adjacent cells to plain BGK to prevent wall over-dissipation and odd-even modes).
   * Post-collision populations: $f_i^{\text{post}} = \text{clamp}\left(f_i - \frac{1}{\tau_{\text{eff}}}(f_i - f_i^{\text{eq}}),\ 0.0,\ 2.0\right)$.
7. **Pressure-Offset-Corrected Ladd Momentum Exchange (Fluid-Side Only):**
   * Only when `uComputeForces == 1` (final substep of every 6th frame):
     * Initialize `vec2 F = vec2(0.0);`
     * For each $i \in \{1 \dots 8\}$, if neighbor $p + \vec{c}_i$ is **solid**:

       $$
       \vec{F} \mathrel{+}= 2.0 \cdot \left(f_i^{\text{post}} - w_i \cdot 1.0\right) \cdot \vec{c}_i
       $$
     * Write `vec4(F.x, F.y, isWallAdjacent ? 1.0 : 0.0, 0.0)` to `ForceTex`.

* **Pass 2a:** $384 \times 192$ `ForceTex` $\to$ $96 \times 48$ `ReduceL1` (each output fragment sums a $4 \times 4$ block of 16 input texels via `texelFetch`).
* **Pass 2b:** $96 \times 48$ `ReduceL1` $\to$ $24 \times 12$ `ReduceL2`.
* **Pass 2c:** $24 \times 12$ `ReduceL2` $\to$ $6 \times 3$ `ReduceL3` (18 pixels = 72 floats = **288 bytes**).
* **Readback Strategy:**
  * Primary: Double-buffered `PIXEL_PACK_BUFFER` (PBO A / PBO B) + `gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)`. Each frame, poll the older fence with `gl.clientWaitSync(fence, 0, 0)` (zero timeout = zero stall); when `ALREADY_SIGNALED` or `CONDITION_SATISFIED`, `getBufferSubData` the 288 bytes and sum the 18 `(Fx, Fy)` pairs on CPU.
  * **90-Minute Cutline Fallback:** If PBO sync shows driver quirks in Safari or stalls during Day 2 implementation, drop PBOs immediately and call standard `gl.readPixels(0, 0, 6, 3, gl.RGBA, gl.FLOAT, outArr)` once every 12 frames (5 Hz).
* **Dimensionless 2D Section Coefficients:**

  $$
  c_d = \frac{F_x}{\frac{1}{2} \rho_0 u_0^2 H_{\text{frontal}}}, \qquad c_l = \frac{F_y}{\frac{1}{2} \rho_0 u_0^2 L_{\text{chord}}}
  $$

  where $\rho_0 = 1.0$, $H_{\text{frontal}}$ is the vertical frontal span in lattice cells, and $L_{\text{chord}}$ is the principal-axis length computed by `ContourAnalyzer.ts`.

#### Pass 3: Semi-Lagrangian Smoke Rake (`dyeAdvect.frag.glsl`)

* Advect once per frame (or every 2 substeps) using velocity $\vec{u} = \text{texelFetch}(\text{Tex2}, p, 0).\text{zw}$.
* Trace backward position $p_{\text{back}} = \text{vec2}(p) - \Delta t_{\text{dye}} \cdot \vec{u}$.
* Perform **manual 4-tap bilinear interpolation** using `texelFetch` on `Dye_A` (never relying on `OES_texture_float_linear`).
* At $p.x \le 2$, inject 7 crisp horizontal smoke ribbons spaced evenly across the central 70% of the tunnel height (Marey smoke-table style). Apply gentle decay (`* 0.996`) so wakes stay legible without washing out the screen.

#### Pass 4: Final AR-Composited Display Shader (`display.frag.glsl`)

* **If fluid cell (`currSolid == 0`):**
  * **View 1 — Smoke + Signed Vorticity (Default):** Compute finite-difference curl $\omega = \frac{1}{2}\left[(u_y(x+1,y) - u_y(x-1,y)) - (u_x(x,y+1) - u_x(x,y-1))\right]$. Blend deep slate background (`#0b0f17`), subtle cyan/amber signed vorticity glow, and bright white-cyan smoke filaments.
  * **View 2 — Velocity + Reverse-Flow Wake:** Map $|\vec{u}| / (1.5 u_0)$ to a perceptually clear viridis/ice ramp, and tint cells where $u_x < 0$ in translucent crimson-magenta to highlight exact recirculation / separation bubbles.
* **If solid cell (`currSolid == 1`):**
  * In Desk Cam / Clip mode, sample `VideoTex` directly inside the mask with a crisp 1-pixel `#38bdf8` rim highlight so the user's **real folded paper and hands** sit visibly inside the smoke streamlines.
  * In Draw / Cylinder mode, render matte dark graphite (`#1e293b`) with a subtle diagonal hatch and rim highlight.
* **Baseline A Ghost Overlay:** Sample `MaskTex.a` (pinned Baseline A); detect 1-pixel edge neighbors (`any neighbor differs from self`) and draw a crisp dashed/dotted translucent white-gold contour over the flow so Prototype B can be aligned directly on top of Baseline A.

---

## 3. CPU Computer Vision & Geometry Pipeline Spec (15–20 Hz)

Running vision on a $384 \times 192$ offscreen `<canvas>` decoupled from the 60 FPS `requestAnimationFrame` loop (throttled to every 50–66 ms) guarantees smooth rendering while giving deterministic contour analysis.

### 3.1 Segmentation Modes (`MaskPipeline.ts`)

| Mode | Best Lighting Scenario | Exact Pixel Algorithm |
| :--- | :--- | :--- |
| **Mode A: Empty-Desk Diff (Default)** | Ordinary desk in front of a static wall/backdrop | User clicks **Calibrate Desk** $\to$ average 8 frames into `bgRgb: Float32Array` ($384 \times 192 \times 3$). Each frame, compute shadow-resistant distance using luma/chroma separation: convert RGB to approximate YCbCr ($Y = 0.299R + 0.587G + 0.114B$, $C_b = B - Y$, $C_r = R - Y$), then $d = \sqrt{0.35(\Delta Y)^2 + 1.5(\Delta C_b)^2 + 1.5(\Delta C_r)^2}$. Mark foreground if $d > T_{\text{sens}}$. Weighting chroma above luma suppresses soft hand shadows cast on the wall. |
| **Mode B: High-Contrast Silhouette (Zero-Calibration Fallback)** | Cluttered room where user holds dark cardboard against a bright window/screen, or white index card against a dark shirt | Compute luma $Y$ per pixel; threshold $Y < T_{\text{luma}}$ (or $Y > T_{\text{luma}}$ when **Invert** is toggled). Provide an optional **Auto-Otsu** button to pick $T_{\text{luma}}$ automatically inside the Safe Zone. |

### 3.2 Mask Conditioning & Safe-Margin Enforcement

1. **Test Safe Zone:** Zero out all pixels outside $x \in [24, 336]$ (keeping 24 cells clear of the Zou–He inlet and 48 cells clear of the sponge outlet) and $y \in [12, 180]$ (keeping 12 cells clear of free-slip walls). Render this Safe Zone rectangle lightly inside the corner `DeskCamPip` so users know exactly where to hold their cutout.
2. **Temporal EMA + Hysteresis:** Maintain `emaBuf: Float32Array(73728)`. Update `ema[k] = 0.35 * raw[k] + 0.65 * ema[k]`. Apply dual thresholds: turn solid ON if `ema[k] > 0.58`, turn OFF if `ema[k] < 0.42`, else hold previous state. Eliminates AC-light edge chatter.
3. **$3 \times 3$ Morphological Close (Dilate $\to$ Erode):** Seals 1-pixel specular pinholes inside white paper cards and smooths jagged single-pixel spurs without shrinking the silhouette.

### 3.3 Contour Isolation, Motion Gate & Geometry (`ContourAnalyzer.ts`)

Run sequentially on the conditioned binary `Uint8Array(73728)`:

1. **4-Neighbor BFS Connected-Component Filter:** Find all connected foreground blobs; drop blobs smaller than `40` pixels; retain the **largest component** (or all components `>= 150` px if testing multi-element flap cutouts—default to largest component to reject background artifacts).
2. **Border-Touch Flag (`touchesBorder`):** True if any pixel of the kept mask lies on the Safe Zone perimeter (`x == 24`, `x == 336`, `y == 12`, or `y == 180`). When true, flag `"Open contour (hand/arm hitting edge) — Snap & Trim to measure"` because open contours allow residual pressure leaks.
3. **Motion Detector (`maskIoUDelta`):** Compute symmetric difference $\Delta_{\text{mask}} = \frac{\sum |M_t \oplus M_{t-1}|}{\max(1, \sum (M_t \lor M_{t-1}))}$. If $\Delta_{\text{mask}} > 0.015$ (1.5%), reset the settling timer and display `"Settling..."` on numeric forces.
4. **Blockage % & Frontal Height:** Compute $y_{\min}, y_{\max}$ of solid pixels.

   $$
   H_{\text{frontal}} = y_{\max} - y_{\min} + 1, \qquad \text{Blockage \%} = \frac{H_{\text{frontal}}}{N_y} \times 100
   $$

   Display amber warning badge if $\text{Blockage \%} > 25\%$ (Venturi confinement zone).
5. **Principal-Axis Chord Length ($L_{\text{chord}}$ via $2 \times 2$ Covariance PCA):**
   * Compute centroid $(\bar{x}, \bar{y})$ and covariance elements $C_{xx}, C_{yy}, C_{xy}$ over all solid pixels.
   * Major eigenvector angle $\theta = \frac{1}{2}\text{atan2}(2 C_{xy},\ C_{xx} - C_{yy})$.
   * Project all solid pixels onto $(\cos\theta, \sin\theta)$ and compute $L_{\text{chord}} = \max(p) - \min(p) + 1$.
   * *(Safety fallback: if solid area is too small or nearly circular, clamp $L_{\text{chord}} \ge H_{\text{frontal}}$.)*
6. **Upload to GPU:** Pack `(currSolid, prevSolid, safeZone, pinnedA)` into a single `Uint8Array(73728 * 4)` and upload once per vision tick via `gl.texSubImage2D`.

---

## 4. Bundled Desk Clips & UX/UI Instrument Specification

### 4.1 Recording the 3 Bundled Physical Desk Clips (Critical for Zero-Friction Judging)

Judges who never click "Allow Camera" experience Aervexel through these three genuine physical clips running **live** through `MaskPipeline.ts` and `LbmEngine.ts`:

| Clip File | Physical Demonstration (8–10 sec loop) | Visual Payoff | Encoding Spec |
| :--- | :--- | :--- | :--- |
| `card-pitch.mp4` **(Boot Default)** | Hand holding a folded index card on a thin dark pencil/straw against a plain bright wall: holds flat (3 s), tilts smoothly to \~12° (3 s), stalls steep at \~25° (3 s). | Immediate AR fingers/paper bending smoke + visible stall vortex shedding at second 0. | $640 \times 360$, 24 FPS, H.264 Baseline MP4 (`-crf 26`, muted, `-movflags +faststart`), target **\~400–600 KB** each. |
| `block-fairing.mp4` | Blunt cardboard rectangle held steady (4 s), then swapped for the same rectangle with a taped paper tapered tail fairing (5 s). | Demonstrates dramatic wake narrowing and relative drag drop from a 10-second physical desk mod. | Same ($\le 600$ KB). |
| `plate-cone.mp4` | Flat vertical cardboard strip (4 s), then swapped for one with a folded V-shaped paper nose cone (5 s). | Shows front stagnation detachment smoothing out cleanly. | Same ($\le 600$ KB). |

### 4.2 Interface Layout & Restraint Rules

* **Canvas Dominance:** Simulation canvas occupies `100vw × 100vh` (dark `#0b0f17` background) with translucent floating dark-glass instrument overlays (`bg-slate-950/80 backdrop-blur border border-slate-800`, sharp edges, crisp monospace numerals).
* **Top Instrument Bar:**
  * Left: **`Aervexel`** wordmark + Input selector tabs (`Desk Clips` \[1/2/3\] | `Live Webcam` | `Draw`).
  * Center: View toggle (`Smoke + Vorticity` | `Velocity + Wake`) + Grid toggle ($384 \times 192$ | $256 \times 128$ Fast).
  * Right: `FPS` & `Substeps` live pill + `Pause (Space)` / `Flush Flow (R)`.
* **Top-Right Telemetry HUD (`TelemetryHud.tsx`):**
  * Primary Readouts: **`2D Drag Index (c_d)`**, **`2D Lift Index (c_l)`**, **`Wake Unsteadiness`**, **`Blockage %`**, **`Model Re`**.
  * State Banner: Green **`Settled`** check | Amber **`Settling...`** | Amber **`Open Contour — Snap & Trim`** | Amber **`High Blockage (>25%)`**.
  * **Baseline A / Compare B Card:**
    * Button 1: **`Snap & Freeze (Space)`** (enters Snap-to-Tunnel mode; reveals **`Trim Grip Eraser`** brush).
    * Button 2: **`Pin Baseline A`** (locks settled A metrics + draws dotted ghost contour).
    * When Baseline A is pinned and B settles: show crisp delta pills (e.g., **`-31% 2D Drag`** in emerald, **`+42% 2D Lift`**) plus a **`Matched Scale`** badge (green if $|B_B - B_A| \le 3\%$, amber warning `"Scale mismatch — move object to match ghost height"` otherwise).
* **Bottom-Left Corner PiP (`DeskCamPip.tsx`):** Compact $220 \times 124$ live video feed showing the raw physical desk footage with the Safe Zone rectangle and quick **`Calibrate Desk`** / **`Silhouette Mode`** / **`Sensitivity`** controls.
* **Permanent Bottom-Right Scientific Honesty Footer:**

  > *2D extruded-section LBM ($Re \approx 150\text{–}600$). Valid for 2D wake dynamics & relative A/B shape comparisons—not 3D aircraft $C_L/C_D$.* + clickable **`Physics Scope`** info popover.

---

## 5. Day-by-Day, Hour-by-Hour Implementation Schedule

All timestamps below use **IST** (with PST notes on Lock Day). Build strictly in vertical slices so you always have a deployable URL.

### Day 0: Setup & Deployment Pipe (Thu, Dec 10 — 10:30 PM to 12:30 AM IST · 2 hrs)

| Time Block | Exact Tasks | Verification |
| :--- | :--- | :--- |
| **10:30 – 11:15 PM** | Initialize clean public GitHub repository `aervexel`. Scaffold `npm create vite@latest aervexel -- --template react-ts`, install Tailwind CSS. Configure `vite.config.ts` with raw `?raw` GLSL shader imports. | `npm run dev` boots cleanly with strict TypeScript (`"strict": true`). |
| **11:15 – 12:00 AM** | Write `src/engine/glContext.ts`: create WebGL2 canvas, check `EXT_color_buffer_float`, create a test 4-attachment `RGBA32F` FBO, assert `FRAMEBUFFER_COMPLETE`, and log `RENDERER`, `MAX_DRAW_BUFFERS`, and `MAX_TEXTURE_SIZE`. | Console prints verified `RGBA32F` 4-MRT readiness with zero WebGL warnings. |
| **12:00 – 12:30 AM** | Connect repo to Cloudflare Pages or Vercel for automatic HTTPS deploy on `git push`. | Live HTTPS URL loads in browser and displays WebGL2 readiness banner. |

---

### Day 1: Universal WebGL2 Solver Core & Real Hardware Profiling (Fri, Dec 11 · 9–10 hrs)

**Goal:** Ship a rock-solid, profiled `v0.1` fluid engine with zero `NaN`s and verified cylinder Kármán vortex shedding.

| Time Block | Exact Tasks | Implementation Details & Checks |
| :--- | :--- | :--- |
| **Hr 1 – 3** | Build `lbmStep.frag.glsl` and `LbmEngine.ts` (core D2Q9 ping-pong MRT). | Implement 3 `RGBA32F` ping-pong attachments (`Tex0..Tex2`), Zou–He velocity inlet ($u_0 = 0.08$, 100-step ramp), zero-gradient outlet + 16-cell sponge, free-slip top/bottom walls, halfway bounce-back, and BGK + wall-safe Smagorinsky ($C_s = 0.14$, $\tau_0 \ge 0.525$). Add `?smag=0` debug flag for Day 3 capture. |
| **Hr 4 – 5** | Build `dyeAdvect.frag.glsl` and `display.frag.glsl` (View 1: Smoke + Signed Vorticity). | Implement manual 4-tap bilinear smoke advection (zero dependency on `OES_texture_float_linear`) + 7 inlet smoke nozzles + finite-difference curl vorticity coloring. |
| **Hr 6 – 7** | Add inline fresh-node equilibrium refill + `presets.ts` (`?scene=cylinder` + canvas draw/erase capsule brush). | Implement 8-neighbor average refill with unconditional $(\rho=1, \vec{u}=0)$ fallback when `validCount == 0`. Add mouse paint/erase brush (`radius >= 3` cells) so you can stress-test rapid geometry edits immediately. |
| **Hr 8 – 9** | **Real Hardware Profiling & Adaptive Substep Governor.** | Measure actual frame times (ms/frame and FPS) in Chrome, Firefox, and Safari on your laptop at $384 \times 192$ (8, 6, 4 substeps) and $256 \times 128$. Log real numbers into `docs/BENCHMARKS.md`. Wire automatic governor: if rolling 30-frame mean exceeds `20 ms`, step substeps down (`8 -> 6 -> 4`) or suggest/switch to $256 \times 128$. |
| **Hr 10** | Deploy `v0.1` (`git tag v0.1`). | Verify HTTPS URL live in incognito Chrome + Firefox/Safari. |

**Mandatory Go/No-Go Gate #1 (End of Day 1):**

* `?scene=cylinder` ($D = 32$ cells, $Re \approx 100$, $\tau_0 \approx 0.5768$) runs for 15,000+ steps shedding a clean alternating Kármán vortex street with zero outlet reflections and zero `NaN`s.
* 5 continuous minutes of violent mouse scribbling and erasing produces zero `NaN`s or black screens.
* Measured frame rate on your development machine is smooth (target 45–60 FPS) with zero console errors.

---

### Day 2: Physical Desk Cam Pipeline, AR Compositing, Snap-to-Tunnel & Force Telemetry (Sat, Dec 12 · 10 hrs)

**Goal:** Turn the fluid solver into the signature tangible paper-and-cardboard workbench (`v0.6`).

| Time Block | Exact Tasks | Implementation Details & Checks |
| :--- | :--- | :--- |
| **Hr 1 – 2** | **Shoot & Encode the 3 Bundled Physical Desk Clips.** | Tape a stiff index card, a cardboard block + paper fairing, and a flat strip + paper nose cone onto thin pencils/chopsticks. Film 8–10 s clips against a clean wall/whiteboard with steady indoor light. Transcode via `ffmpeg` to $640 \times 360$, 24 FPS, H.264 Baseline MP4 ($\le 600$ KB each) and drop in `public/clips/`. |
| **Hr 3 – 4** | Build `VideoSource.ts` and `MaskPipeline.ts` (15–20 Hz CPU vision). | Implement unified `<video>` ingestion (both bundled clips and `getUserMedia()`), **Empty-Desk Diff** (8-frame average + shadow-resistant YCbCr distance), **High-Contrast Silhouette** mode (+ Invert), Safe-Zone mask crop, temporal EMA ($\alpha = 0.35$) + hysteresis (`0.58`/`0.42`), and $3 \times 3$ Morphological Close. Keep `?mask=raw` debug query switch for Day 3 before/after capture. |
| **Hr 5 – 6** | Build `ContourAnalyzer.ts` & AR Video Compositing. | Implement 4-neighbor BFS largest-component filter (min 40 px), `touchesBorder` check, frame-to-frame mask IoU motion detector (`> 1.5%`), `Blockage %`, $H_{\text{frontal}}$, and $2 \times 2$ covariance PCA $L_{\text{chord}}$. Upload `VideoTex` alongside `MaskTex` and render real physical video pixels inside solid regions in `display.frag.glsl`. |
| **Hr 7 – 8** | Build `ForceReducer.ts` & Pressure-Offset Ladd Telemetry. | Add Attachment 3 (`ForceTex`) to `lbmStep.frag.glsl` (strictly on fluid cells bordering solid links, subtracting $w_i \rho_0$). Implement 3-pass `reduce4x4.frag.glsl` ($384 \times 192 \to 96 \times 48 \to 24 \times 12 \to 6 \times 3$). Implement double-buffered PBO + `fenceSync` (**strict 90-minute cap**; if flaky, immediately lock 5 Hz `gl.readPixels` of the 18-pixel buffer). |
| **Hr 9 – 10** | Build **Snap-to-Tunnel A/B Flow** (`CaptureControls.tsx`, `TelemetryHud.tsx`, `BaselineCompareCard.tsx`). | Wire `Space` to freeze mask, enable **Trim-Stick Eraser** on frozen silhouette, enforce convective settling gate ($t^* \ge 2.0$), compute 1.5 s rolling settled averages, wire **Pin Baseline A** (writes ghost mask to `MaskTex.a` + snapshots metrics), compute live `% Drag / Lift Delta` and **Matched Scale** ($\Delta B \le 3\%$) indicator. Wire Clip 1 as the instant boot source. |

**Mandatory Go/No-Go Gate #2 (End of Day 2):**

* Opening the deployed URL in incognito immediately plays Clip 1 (folded index card) live through the real segmenter and fluid solver with real AR paper pixels inside the smoke—zero clicks, zero permission popups.
* Force sign sanity check passes: symmetric cylinder gives $F_x > 0$ and mean $F_y \approx 0$; positively pitched/cambered card gives $F_y > 0$; streamlining a bluff block with a fairing visibly lowers settled $c_d$.
* Waving a hand aggressively in live webcam mode produces zero `NaN` crashes, displays `Settling...`, and recovers cleanly within 2 seconds of holding still.
* Clicking **Block** on camera permission falls back smoothly to Desk Clips / Draw Mode with zero UI breakage.

---

### Day 3: Real Stress Testing, Measured Iteration & Bug-Driven Fixes (Sun, Dec 13 · 8–9 hrs)

**Goal:** Earn maximum marks on the **Demo and iteration** criterion through real, unfabricated testing, measurable `v0.1 -> v1.0` proof, and targeted UX fixes.

| Time Block | Exact Tasks | Concrete Artifacts to Capture |
| :--- | :--- | :--- |
| **Hr 1 – 2** | **Test 1 — Physics Sanity & Stability Verification.** | 1\. Run `?scene=cylinder` ($D = 32$, $B = 16.7\%$, $Re = 100$). Log 20 seconds of settled $F_y(t)$ into console, compute dominant shedding frequency $f$ via quick FFT script, and calculate measured $St = f D / u_0$. Compare honestly against Roshko's unbounded empirical fit ($St \approx 0.1671$), explicitly noting your 16.7% blockage ratio.<br>2. Compare `?smag=0` vs. wall-safe Smagorinsky on a sharp cardboard corner at $Re \approx 500$; capture exact screenshot of any instability or oscillation improvement. |
| **Hr 3 – 4** | **Test 2 — Hostile Physical Capture Stress Test.** | Test live webcam under poor overhead indoor lighting, rapid hand sweeps, and holding a cutout bare-handed (wrist hitting bottom frame border). Capture side-by-side screenshots/recordings of `?mask=raw` (no EMA/morph, no border guard, no settling gate) vs. full pipeline showing exact jitter reduction and open-contour leak prevention. |
| **Hr 5 – 6** | **Test 3 — Real-User Physical Prototyping Challenge (2–3 People).** | Hand 2–3 friends cardboard/index cards, scissors, tape, and a pencil/straw. Give zero tutorial except: *"Lock a flat card as Baseline A, then physically modify it in 2 minutes to reduce 2D section drag at matched scale."* Watch silently, log every confusion point, and record **20 seconds of real unscripted usage** (with permission) for the demo video. |
| **Hr 7 – 9** | **Ship Bug-Driven `v1.0` Fixes & Write `docs/ITERATION.md`.** | Fix the top 2–3 real UX/capture snags observed during Test 3 (for example: making the ghost scale-match visual clearer, adding a 1-click "Invert Silhouette" button, improving Trim-Stick cursor feedback, or adding a "Flush Flow" reset). Commit cleanly, tag `v1.0`, and document all measured before/after metrics and real screenshots in `docs/ITERATION.md`. |

**Mandatory Go/No-Go Gate #3 (End of Day 3):**

* **Hard Feature Freeze at End of Day 3.** No new solver mechanics or experimental features after tonight.
* `docs/ITERATION.md` contains real measured Strouhal numbers, real hardware FPS numbers, real `v0.1` vs `v1.0` lighting/stability comparisons, and genuine user-test observations.

---

### Day 4: Visual Craft Polish, Cross-Browser QA & Safety-Net Video (Mon, Dec 14 · 7–8 hrs)

**Goal:** Make the app look like a precision instrument, kill every browser quirk, and secure a safety-net video 24+ hours before deadline.

| Time Block | Exact Tasks | Verification |
| :--- | :--- | :--- |
| **Hr 1 – 2** | Implement **View 2 (`Velocity + Reverse-Flow Wake`)** in `display.frag.glsl` and polish View 1 smoke/vorticity contrast and rim highlights. | Both views read crisply even under heavy YouTube 1080p video compression. |
| **Hr 3 – 4** | Final HUD restraint & ergonomics pass: keyboard shortcuts (`Space` Snap/Freeze, `P` Pause, `R` Flush Flow, `1/2` Views, `B` Pin Baseline A), legible 14–16 px monospace telemetry numerals, and the `Physics Scope` disclosure popover. | Every core workflow completes in 1–2 clicks or 1 keypress with zero modal clutter. |
| **Hr 5 – 6** | **Cross-Browser & Hostile Environment QA Matrix:** Test deployed HTTPS URL in Incognito on Chrome (Windows/Mac), Firefox, Safari, and a throttled/integrated GPU or mobile viewport. Test: (a) Camera Blocked, (b) $256 \times 128$ Fast toggle, (c) Rapid clip switching, (d) Snap $\to$ Trim $\to$ Pin A $\to$ Live $\to$ Compare B loop. | Zero console errors, zero black textures, zero layout clipping at $1280 \times 720$ and $1920 \times 1080$. |
| **Hr 7 – 8** | Record and upload a clean **Safety-Net One-Take 2-Minute Demo Video** (unlisted YouTube) and draft the full Devpost story text in a local Markdown file. | Even if your laptop died tomorrow morning, a complete, high-craft submission is ready to ship. |

---

### Day 5: Final Demo Cut, Writeup & Early Submission Lock (Tue, Dec 15 PST / Tue–Wed Morning IST · 4–5 hrs)

**Target Completion:** Finish and lock submission by **December 15 @ 11:30 PM IST (10:00 AM PST)** — over 10 hours ahead of the Devpost cutoff. *(Hard backup lock: Dec 16 @ 6:30 AM IST / Dec 15 @ 5:00 PM PST.)*

| Time Block | Exact Tasks | Verification |
| :--- | :--- | :--- |
| **Hr 1 – 2** | Shoot & assemble final crisp **1:55–2:00 Demo Video** (over-the-shoulder physical desk shot + crisp 1080p screen capture + clean voiceover). | Audio normalized, HUD legible without squinting, runtime strictly under 2:00, uploaded public/unlisted to YouTube and verified playing while logged out. |
| **Hr 3 – 4** | Capture 4 high-contrast gallery screenshots ($16:9$, $1920 \times 1080$): (1) Hero AR folded index card in smoke tunnel, (2) Snap-to-Tunnel A/B Ghost Comparison with `% Drag Delta`, (3) Day 3 `v0.1 -> v1.0` Capture & Stability Split, (4) Velocity / Reverse-Flow Wake view + Cylinder validation note. Finalize Devpost writeup and GitHub `README.md` with explicit tool disclosures. | Zero unfilled placeholders, zero AI-marketing clichés, explicit 2D physics scope clearly stated. |
| **Hr 5** | **Logged-Out Incognito Final Audit & Submission Lock.** Open your Devpost project draft in a fresh Incognito window; click every single link (live HTTPS app, GitHub repo, YouTube video), test camera-blocked boot, and submit. | Submission confirmed on Devpost well before deadline. |

---

## 6. Verification Matrix & Hard Engineering Cutlines

### 6.1 Solver Physics Sanity Matrix (Must Pass Before Shipping Telemetry)

| Sanity Test | Expected Physical Behavior | What a Failure Indicates |
| :--- | :--- | :--- |
| **Empty Tunnel (Zero Solids)** | $u_x \approx u_0 = 0.08$, $u_y \approx 0$, $\rho \approx 1.0$, $F_x = F_y = 0$. | Inlet/outlet mismatch or free-slip reflection bug. |
| **Symmetric Cylinder ($D = 32, Re = 100$)** | Positive drag ($F_x > 0$); oscillating $F_y(t)$ with time-averaged mean $\bar{F}_y \approx 0$; clean Kármán street; measured $St$ slightly above unbounded $0.167$ due to \~16.7% blockage. | Wrong sign on $\vec{c}_i$, summing forces on solid cells instead of fluid cells, or missing pressure offset $-w_i \rho_0$. |
| **Flat Card at $0^\circ$ vs. $+12^\circ$ Pitch** | Tilted card produces positive $F_y > 0$ (upward lift) when leading edge is higher than trailing edge, and higher $F_x$ than $0^\circ$. | Inverted Y-axis between WebGL texture coordinates (`y=0` bottom) and Canvas2D coordinates (`y=0` top) — **watch this closely!** |
| **Bluff Block vs. Taped Fairing (Matched $H_{\text{frontal}}$)** | Fairing visibly narrows reverse-flow wake ($u_x < 0$) and measurably lowers settled $c_d$. | Wrong $H_{\text{frontal}}$ normalization or broken settling average. |
| **Rapid Hand Sweep Across Frame** | Temporary `Settling...` badge; zero `NaN` pixels; streamlines recover cleanly within 1–2 seconds of stopping. | Missing `validCount == 0` fallback in fresh-node refill or missing velocity/population clamps. |

> **Coordinate-System Gotcha to Catch on Day 1:** HTML `<canvas>` / `ImageData` puts `y = 0` at the **top**, whereas WebGL textures put `y = 0` at the **bottom**. Set `gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)` consistently when uploading `MaskTex` and `VideoTex`—or flip `y` explicitly in `MaskPipeline.ts`—so camera pitch direction, mouse brush strokes, and positive upward lift ($+F_y$) match seamlessly.

### 6.2 Time-Boxed Risk Cutlines (Zero Schedule Blowouts)

1. **PBO `fenceSync` Cutline (Day 2, 90 min max):** If async PBO readback causes driver glitches or takes over 90 minutes, immediately lock `gl.readPixels` on the $6 \times 3$ (288-byte) reduced texture at **5 Hz** (every 12 frames).
2. **PCA Chord Cutline (Day 2, 45 min max):** If $2 \times 2$ covariance chord math behaves oddly on L-shaped cutouts, fall back to bounding-box diagonal / horizontal span for $L_{\text{chord}}$ while keeping exact $H_{\text{frontal}}$ for drag.
3. **Mobile Optimization Cutline (Day 4):** Aervexel targets desktop/laptop async judges first; on mobile viewports, keep Touch Draw + Simulated Desk Clips working smoothly and default to $256 \times 128$ rather than burning hours fighting mobile camera orientation bugs.

---

## 7. Winning Submission Package Blueprint

### 7.1 Final 2-Minute Demo Video Storyboard (Strict Runtime: 1:55–2:00)

| Timestamp | On-Screen Visual | Narration Focus | Criterion Hit |
| :--- | :--- | :--- | :--- |
| **0:00 – 0:15** | **Over-the-shoulder physical desk cold open:** Real hands fold an index card on a pencil and hold it in front of a laptop webcam. Aervexel renders the actual paper inside glowing cyan smoke; tilting the card visibly bends streamlines and triggers stall vortices. | *"You don't need CAD software or a ten-thousand-dollar tunnel to test an aerodynamic idea. Hold a folded index card up to a laptop webcam, and Aervexel turns your desk into a live 2D browser smoke tunnel."* | **Originality** + *"Moment it comes to life"* |
| **0:15 – 0:50** | **Live public URL walkthrough (zero login):** Show instant boot on the bundled real-desk clip. Click **Snap & Freeze**, swipe off the holding pencil with **Trim Eraser**, click **Pin Baseline A**. Swap to the taped cardboard fairing clip (or live fold), align to the dotted Baseline A ghost at matched blockage %, and show settled **2D Drag Index** drop and wake narrowing. | *"Open the link and it's already running live on real desk footage—zero login, zero camera prompt required. Freeze your baseline, trim the holding stick, tape a quick paper fairing onto your real prototype, and measure the wake collapse and relative 2D drag drop side by side."* | **Execution** + **Value to users** |
| **0:50 – 1:10** | **Real person using it (uncut 20 s):** Friend at a desk with scissors, tape, and cardboard testing their own shape in Aervexel and reacting naturally when their modification narrows the wake. | *"We handed real testers cardboard, tape, and two minutes to beat a flat baseline. Seeing the separation bubble collapse in real time makes bluff-body drag immediately intuitive."* | *"Let us see someone use it"* |
| **1:10 – 1:45** | **Choices made + What broke & changed (`v0.1` $\to$ `v1.0` splits):** (1) Show single universal WebGL2 choice vs. WebGPU browser gaps; (2) Show `?mask=raw` flickering / open-wrist pressure leak $\to$ YCbCr Backdrop Diff + Border-Touch Guard + Trim Eraser + `Settling...` gate; (3) Flash real Day 3 $Re=100$ cylinder Strouhal sanity check and user-test scale-mismatch fix. | *"Three real failures shaped the final build. First, we dropped a dual WebGPU/WebGL2 backend for one universal WebGL2 float-MRT solver so it runs everywhere without black screens. Second, bare hands touching the frame edge leaked ambient pressure into our drag numbers and moving hands spiked telemetry—so we added pressure-offset Ladd exchange, a Trim-Stick eraser, and an automatic settling gate. Third, early testers accidentally zoomed shapes closer to the camera to cheat drag, so we added a live matched-scale blockage check."* | **Demo and iteration** |
| **1:45 – 2:00** | Clean hero view toggling **Smoke + Vorticity** and **Velocity / Reverse-Flow Wake**, showing the honest 2D physics footer and live URL. | *"Everything runs locally in \~10 MB of WebGL2 memory with explicit 2D physical boundaries—no fake 3D claims. Open the link, grab a piece of cardboard, and put it in the tunnel."* | **Scientific credibility** + CTA |

### 7.2 Devpost Writeup Structure (Human-Voiced, Zero Filler)

1. **Line 1 — Clickable Live URL & Zero-Friction Note:** *"Try immediately at \[HTTPS URL\] — zero login, zero API keys, boots live on real physical-desk footage with 1-click Webcam or Draw modes."*
2. **Why We Built It (1 short paragraph):** Existing browser wind tunnels (`Web-LBM`, `Aeolus`, `Kutta`) already nail digital NACA sliders and spline editors. None let you grab scissors, cardboard, and tape off your desk to run a 10-second physical A/B smoke-tunnel test inside a browser tab.
3. **How It Works & Key Trade-Offs:** Briefly explain the unified WebGL2 `RGBA32F` 3+1 MRT solver, wall-safe Smagorinsky BGK, decoupled 20 Hz CPU contour/PCA pipeline, pressure-offset Ladd momentum exchange, and why dropping WebGPU maximized reliability and freed two days for tangible capture.
4. **What Broke & What Changed (Markdown Table from `docs/ITERATION.md`):** Real Day 3 measurements (hardware FPS, $Re=100$ cylinder Strouhal check with exact blockage %, raw vs. filtered webcam stability, and user-test scale-matching fixes).
5. **Honest Physical Scope & Disclosures:** Explicitly state 2D low-$Re$ extruded-section limits (no 3D tip vortices or flight-scale turbulent polars) and transparently credit Vite, React, Tailwind CSS, D2Q9 LBM / Ladd / Smagorinsky formulations, and any AI coding tools used.