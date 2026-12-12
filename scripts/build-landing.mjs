/**
 * Promote the Vite-built landing page from dist/landing/index.html to
 * dist/index.html so the deployed root URL resolves directly to it while
 * keeping /assets/* bundles shared cleanly under dist/assets/.
 */
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const builtLanding = resolve('dist/landing/index.html');
const target = resolve('dist/index.html');
const builtLandingDir = resolve('dist/landing');

if (!existsSync(builtLanding)) {
  throw new Error(`Expected Vite landing output at ${builtLanding}`);
}

mkdirSync(resolve('dist'), { recursive: true });
renameSync(builtLanding, target);
rmSync(builtLandingDir, { recursive: true, force: true });

console.log('landing: dist/landing/index.html -> dist/index.html');
