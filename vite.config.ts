import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Aervexel build config.
 *
 * GLSL is imported with Vite's native `?raw` suffix, e.g.
 *   import lbmStepFrag from './shaders/lbmStep.frag.glsl?raw';
 * `?raw` is built into Vite, so no extra GLSL plugin is required or wanted.
 * Do NOT add a blanket `assetsInclude` glob for .glsl files: plain .glsl
 * imports would then resolve to asset URLs instead of shader source strings.
 *
 * WebGL2 only. There is no WebGPU/WGSL backend in this project, by design.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
  },
  build: {
    target: 'es2020',
    sourcemap: false,
  },
});
