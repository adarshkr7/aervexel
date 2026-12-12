# Aervexel media

Source artwork for the brand. These are the master files, kept out of the Vercel
build (only `public/` is bundled). The app derives its icon set from
`aervexel-logo-dark-small.png` — see `public/logo.png`, `public/favicon.png`,
and `public/apple-touch-icon.png`.

| File | What it is | Dimensions |
| :--- | :--- | ---: |
| `aervexel-logo-dark.png` | Logo, dark ground — full resolution | 2048 × 2048 |
| `aervexel-logo-dark-medium.png` | Logo, dark ground — medium | 1354 × 1354 |
| `aervexel-logo-dark-small.png` | Logo, dark ground — compressed (app icon source) | 1150 × 1150 |
| `aervexel-logo-light.webp` | Logo, light ground — smallest web copy | 1502 × 1502 |
| `aervexel-logo-light.jpg` | Logo, light ground — JPEG fallback | 1502 × 1502 |
| `aervexel-logo-light-watermarked.webp` | Logo, light ground — large watermarked export | 2048 × 2048 |
| `aervexel-banner-real-time-fluid-and-aero-simulation.webp` | Tagline banner, "Real-Time Fluid & Aero Simulation" | 2720 × 1530 |

## Palette sampled from the dark logo

| Token | Hex | Use |
| :--- | :--- | :--- |
| Deep blue | `#0F4C81` | Brand accent (`cyan-700`, theme colour) |
| Bright blue | `#4E9DDA` | Accent text/controls on dark (`cyan-400`) |
| Dark ground | `#0F1724` | App background |
| Panel navy | `#0B1728` | Instrument panels (`slate-950`) |
| Border navy | `#22374F` | Panel/border lines (`slate-800`) |
| Off-white | `#F4F7FC` | Primary text (`slate-50`) |

The `cyan` and `slate` scales in `tailwind.config.ts` are remapped to these
values so every view inherits the brand without per-component colour classes.
