/**
 * Copy the static landing page to dist/index.html.
 *
 * Vite only builds the dashboard entry (dist/dashboard/index.html), because the
 * landing page is intentionally plain HTML. Keeping this as a post-build step
 * means the landing page can be edited without touching the simulation build,
 * and the deployed root URL still resolves to it.
 */
import { copyFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const source = resolve('landing/index.html');
const target = resolve('dist/index.html');

mkdirSync(resolve('dist'), { recursive: true });
copyFileSync(source, target);

console.log('landing: landing/index.html -> dist/index.html');
