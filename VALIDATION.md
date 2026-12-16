# Aervexel — Scientific Validation

## 1. Validation methodology

Each benchmark is evaluated against an analytical solution or published empirical reference under documented boundary conditions, Reynolds number, geometry, and grid resolution. All reported measurements are taken directly from captured step-indexed force traces in [`docs/measurements/`](docs/measurements/) and analysed via [`scripts/analyze-strouhal.mjs`](scripts/analyze-strouhal.mjs) and [`scripts/blockage-control.mjs`](scripts/blockage-control.mjs).

Where a benchmark is not yet implemented or not supported by the current solver boundary conditions, it is explicitly marked as pending or unsupported rather than estimated. See also [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md) and [`docs/ITERATION.md`](docs/ITERATION.md).

---

## 2. Analytical benchmarks

### 2.1 Poiseuille flow
- **Status:** Not implemented / not supported in the current channel configuration.
- **Boundary condition note:** [`lbmStep.frag.glsl`](dashboard/src/engine/shaders/lbmStep.frag.glsl) enforces **free-slip** top and bottom channel walls (`u_y = 0`, normal velocity reflection) rather than stationary no-slip walls, paired with a uniform Zou-He velocity inlet at `x = 0` and a Zou-He fixed-density pressure outlet (`rho_out = 1.0`) with a 16-cell quadratic viscous sponge (`tau_max = 1.6`).
- **Analytical velocity profile:** Parabolic laminar profile `u_x(y) = u_max * 4 * (y/H) * (1 - y/H)` (requires no-slip top/bottom channel walls).
- **Simulated velocity profile:** Not measured (free-slip channel produces uniform plug inflow upstream of bodies).
- **Relative L2 error:** N/A (pending optional no-slip channel wall toggle for Poiseuille verification).
- **Grid-resolution sensitivity:** Pending no-slip channel boundary mode.

### 2.2 Couette flow (if supported)
- **Status:** Not supported in the current solver.
- **Boundary condition note:** Moving-wall shear boundary conditions (`u_wall != 0` at `y = H`) are not exposed in the 2D tunnel; top/bottom boundaries are fixed free-slip walls.
- **Analytical linear velocity profile:** `u_x(y) = U_wall * (y / H)`.
- **Simulated velocity profile:** N/A.
- **Relative L2 error:** N/A.

---

## 3. Unsteady benchmark

### Circular cylinder wake

Measured from canonical hardware-GPU trace [`docs/measurements/cylinder-d33-re158.json`](docs/measurements/cylinder-d33-re158.json) and summary [`docs/measurements/cylinder-d33-re158.summary.json`](docs/measurements/cylinder-d33-re158.summary.json):

| Metric | Measured Value | Notes |
| :--- | :--- | :--- |
| **Reynolds number (`Re`)** | `158.4` | `Re = u_0 * L_chord / nu_0`, with `u_0 = 0.08`, `tau_0 = 0.55`, `nu_0 = 0.01667` |
| **Domain dimensions** | `384 × 192` lattice cells | Free-slip top/bottom, Zou-He inlet, Zou-He pressure outlet + 16-cell sponge |
| **Cylinder diameter & blockage** | Nominal `D = 32` (digitized `33` cells), `17.19%` blockage | `stampDisc` includes both endpoints, yielding a 33-cell bounding box (`33 / 192 = 17.19%`) |
| **Grid resolution** | `384 × 192` (`standard`) | `substeps = 12` pinned (`?sub=12`), `Curved IBB` solid boundary, Smagorinsky `C_s = 0.14` |
| **Mean drag coefficient (`c_d`)** | `1.818` (RMS `0.085`) | Pressure-offset Ladd momentum exchange; `mean c_l = -0.0008` (RMS `0.619`), `mean F_y = -0.00016` |
| **Strouhal number (`St`)** | `0.2122 ± 0.004` (FFT) / `0.2122` (autocorrelation) | Analysed over stationary window steps `40,044–140,268` (`697` samples, `243.0 t*`, `51.6` cycles) |
| **Reference & % difference** | Roshko unbounded fit `St = 0.212 - 4.5 / Re = 0.1836` (`+15.6%` excess) | Elevated relative to unbounded reference due to `17.19%` channel confinement |
| **Vortex shedding frequency spectrum** | `N_fft = 8192` Hann-windowed radix-2 FFT, peak bin `607` (`f = 0.0005145` cycles/step), period `1,943.8` steps (`4.71 D/u_0`), **`93.2 dB` SNR** above in-band median | Rayleigh resolution `±0.0041` |

---

## 4. Grid convergence

### 4.1 Body-resolution / blockage control (`384 × 192` domain, three cylinder diameters)

Three cylinder diameters were evaluated in [`docs/measurements/cylinder-blockage-control.json`](docs/measurements/cylinder-blockage-control.json) across `40,044+` post-transient steps (`u_0 = 0.08`, `tau_0 = 0.55`, `sub = 12`):

| `D` (cells) | Blockage (`D/H`) | `Re` | Measured `St` | Autocorrelation `St` | Roshko `St_ref(Re)` | Excess vs. Roshko | Cycles | Spectral SNR |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `33` | `17.19%` | `158.4` | `0.2122` | `0.2122` | `0.1836` | `+15.6%` | `51.6` | `93.2 dB` |
| `25` | `13.02%` | `120.0` | `0.1954` | `0.1958` | `0.1745` | `+12.0%` | `25.4` | `78.2 dB` |
| `17` | `8.85%` | `81.6` | `0.1665` | `0.1663` | `0.1569` | `+6.1%` | `31.5` | `84.6 dB` |

- **Successive changes:** Reducing `D` from `33 -> 25 -> 17` cells decreases confinement blockage from `17.19% -> 13.02% -> 8.85%` and reduces the excess over Roshko's unbounded fit monotonically (`+15.6% -> +12.0% -> +6.1%`), with linear zero-blockage extrapolation reaching `96.5%` of Roshko (`-3.5%` intercept).
- **Confounding note:** These runs share one `384 × 192` domain and vary `D`, so `Re`, spatial resolution across the cylinder (`D`), and wall blockage (`D/H`) change together.

### 4.2 Multi-grid resolution convergence (`256 × 128`, `384 × 192`, `512 × 256`, `768 × 384`)
- **Status:** Formal fixed-`Re`, fixed-blockage (`D/H`) multi-grid convergence traces across `256 × 128`, `384 × 192`, and `512 × 256` are **pending** dedicated trace capture (only `256 × 128` ↔ `384 × 192` software-rasterizer sanity checks are currently recorded in [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md)).

---

## 5. Limitations

- 2D extruded geometry is not equivalent to a complete 3D aircraft; reported 2D coefficients (`c_d`, `c_l`) are section indices for wake visualization and relative A/B shape comparisons.
- Force indices require consistent normalization (`c_d` on frontal height `H`, `c_l` on chord `L`) and comparable flow conditions (`|Δblockage| <= 3` percentage-point Matched Scale tolerance and settled `t*` gate).
- The experimental 3D WebGPU `D3Q19` workbench (`?mode=3d`) has not yet undergone independent benchmark validation against 3D reference polars.
- Results should not be treated as experimentally validated aerodynamic performance predictions.
- The default `Desk Feed` (`DEMO FEED`) is a procedural synthetic stand-in when no physical webcam or video clip is active.

---

## 6. Reproducibility

- **Application version & package:** `aervexel` `v0.1.0` (`package.json`, git branch `main`)
- **Canonical 2D solver configuration:**
  - URL: `/dashboard/?scene=cylinder&sub=12&trace=forces` (hardware GPU)
  - Lattice: D2Q9 `RGBA32F` 3+1 MRT ping-pong (`WebGL2MrtBackend`), `384 × 192`, `u_0 = 0.08`, `tau_0 = 0.55` (`nu_0 = 0.01667`), `Curved IBB`, `16`-cell outlet sponge (`tau_max = 1.6`), Smagorinsky `C_s = 0.14` (canonical Dec 12 trace; UI default `C_s = 0.12` with `LES AUTO` disabling LES below `Re = 190` in current builds).
  - Force integration: Pressure-offset Ladd momentum exchange (`rho_0 = 1.0`), 3-pass `4×4` reduction, step-indexed trace every `144` steps (`12` frames × `12` substeps).
- **Hardware & browser (canonical Day 3 benchmark):** Windows, headless Microsoft Edge (ANGLE/D3D11) on Intel Arc 140T GPU at `60 FPS`.
- **Reproduction procedure:**
  ```bash
  npm run build
  npm run preview -- --port 4173
  node scripts/capture-force-trace.cjs
  node scripts/analyze-strouhal.mjs
  node scripts/blockage-control.mjs
  ```
