import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Aervexel build config.
 *
 * The deployed site has two surfaces:
 *   /            landing page  (landing/index.html + landing/src, moved to
 *                               dist/index.html by scripts/build-landing.mjs)
 *   /dashboard/  the wind tunnel (dashboard/index.html + dashboard/src)
 *
 * Keeping the landing page outside the dashboard entry lets it stay lightweight
 * and framework-free while still compiling its TypeScript and CSS through Vite.
 *
 * GLSL is imported with Vite's native `?raw` suffix, e.g.
 *   import lbmStepFrag from './shaders/lbmStep.frag.glsl?raw';
 * `?raw` is built into Vite, so no extra GLSL plugin is required or wanted.
 * Do NOT add a blanket `assetsInclude` glob for .glsl files: plain .glsl
 * imports would then resolve to asset URLs instead of shader source strings.
 *
 * Dual-backend compute architecture: 2D D2Q9 runs on WebGL2 MRT (RGBA32F) or
 * WebGPU compute (WGSL); 3D D3Q19 runs on WebGPU compute with Three.js display.
 */
export default defineConfig({
  plugins: [
    react(),
    {
      // In dev there is no root index.html, so `/` would 404. Serve the landing
      // page there, matching what the deployed site does.
      name: 'aervexel-landing-at-root',
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          // `@types/node` is not a dependency here, so address the request
          // through a minimal structural type instead of pulling Node types in.
          const request = req as unknown as { url?: string };
          if (request.url === '/' || request.url === '/index.html') {
            request.url = '/landing/index.html';
          }
          next();
        });
      },
      configurePreviewServer(server) {
        // dist/ has no single-page fallback for /dashboard, and `/dashboard`
        // without the trailing slash would otherwise resolve to the landing
        // page. Redirect it the same way a static host does.
        server.middlewares.use((req, res, next) => {
          const request = req as unknown as { url?: string };
          if (request.url === '/dashboard') {
            const response = res as unknown as {
              statusCode: number;
              setHeader(name: string, value: string): void;
              end(): void;
            };
            response.statusCode = 308;
            response.setHeader('Location', '/dashboard/');
            response.end();
            return;
          }
          next();
        });
      },
    },
  ],
  server: {
    host: true,
    port: 5173,
  },
  build: {
    target: 'es2020',
    sourcemap: false,
    rollupOptions: {
      input: {
        landing: 'landing/index.html',
        dashboard: 'dashboard/index.html',
      },
    },
  },
});
