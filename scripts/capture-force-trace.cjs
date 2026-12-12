#!/usr/bin/env node
/**
 * Captures the raw, step-indexed F_y(t) force trace from the running page.
 *
 * Requires the preview server (`npm run preview -- --port 4173`) and
 * `playwright-core` with a local Edge install. The page must be loaded with
 * `?trace=forces`, which installs `window.__aervexelTrace`.
 *
 * Usage:
 *   node scripts/capture-force-trace.cjs [targetSteps] [output.json]
 */

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

const BASE = process.env.AERVEXEL_BASE ?? 'http://localhost:4173';
const TARGET_STEPS = Number(process.argv[2] ?? 140000);
const OUTPUT =
  process.argv[3] ??
  path.join('docs', 'measurements', 'cylinder-forces-re158.json');
const URL = `${BASE}/dashboard/?scene=cylinder&sub=12&trace=forces${
  process.env.AERVEXEL_D ? `&d=${Number(process.env.AERVEXEL_D)}` : ''
}`;

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(window.__aervexelTrace), null, {
    timeout: 30000,
  });

  await page.waitForFunction(
    () => window.__aervexelTrace.getSnapshot().settled,
    null,
    { timeout: 120000, polling: 500 },
  );
  const settledSnapshot = await page.evaluate(() => window.__aervexelTrace.getSnapshot());
  console.log(
    `settled at step ${settledSnapshot.steps} (t* ${settledSnapshot.convectiveTime.toFixed(2)})`,
  );

  const startedAt = Date.now();
  await page.waitForFunction(
    (target) => window.__aervexelTrace.getSnapshot().steps >= target,
    TARGET_STEPS,
    { timeout: 900000, polling: 1000 },
  );
  const elapsedSeconds = (Date.now() - startedAt) / 1000;

  const trace = await page.evaluate(() => window.__aervexelTrace.exportForceTrace());
  const snapshot = await page.evaluate(() => window.__aervexelTrace.getSnapshot());

  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, `${JSON.stringify(trace, null, 2)}\n`);

  console.log(`captured ${trace.samples.length} samples -> ${OUTPUT}`);
  console.log(
    `steps ${trace.meta.firstStep}..${trace.meta.lastStep}, delta ${trace.meta.sampleIntervalSteps} steps/sample`,
  );
  console.log(
    `Re ${trace.meta.reynolds.toFixed(2)}, D ${trace.meta.diameterCells} cells, blockage ${trace.meta.blockagePct.toFixed(2)}%`,
  );
  console.log(
    `wall time for capture window ${elapsedSeconds.toFixed(1)} s, HUD FPS ${snapshot.fps.toFixed(1)}`,
  );
  console.log(`console errors: ${errors.length ? errors.join(' | ') : 'none'}`);

  await browser.close();
  if (errors.length) process.exitCode = 1;
})().catch((error) => {
  console.error('CAPTURE FAILED', error);
  process.exit(1);
});
