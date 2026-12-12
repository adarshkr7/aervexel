#!/usr/bin/env node
/**
 * Captures the vision pipeline under the Day 3 hostile synthetic feed.
 *
 * Requires the preview server (`npm run preview -- --port 4173`) and
 * `playwright-core` with a local Edge install. The page is loaded with
 * `/dashboard/?scene=desk&feed=hostile&trace=vision`, which installs
 * `window.__aervexelVision`.
 *
 * Scenarios:
 *   full       default pipeline (EMA + hysteresis + morph + largest component
 *              + safe-zone crop)
 *   raw        `?mask=raw` (no conditioning or component filter, crop still on)
 *   uncropped  default pipeline with `?crop=off`, to show what conditioning and
 *              the component filter still remove on their own
 *   raw-uncropped  `?mask=raw&crop=off`, the explicit unsafe failure capture
 *              that exposes open-contour border contact
 *
 * Usage:
 *   node scripts/capture-hostile-vision.cjs [full|raw|uncropped|raw-uncropped] [seconds] [output.json]
 */

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

const BASE = process.env.AERVEXEL_BASE ?? 'http://localhost:4173';
const SCENARIO = process.argv[2] ?? 'full';
const DURATION_SECONDS = Number(process.argv[3] ?? 18);
const OUTPUT =
  process.argv[4] ?? path.join('docs', 'measurements', `hostile-${SCENARIO}.json`);
const PNG = OUTPUT.replace(/\.json$/, '.png');

const SCENARIOS = {
  full: { feed: 'hostile', flags: '' },
  raw: { feed: 'hostile', flags: '&mask=raw' },
  uncropped: { feed: 'hostile', flags: '&crop=off' },
  'raw-uncropped': { feed: 'hostile', flags: '&mask=raw&crop=off' },
  'static-full': { feed: 'hostile-static', flags: '' },
  'static-raw': { feed: 'hostile-static', flags: '&mask=raw' },
  'static-raw-uncropped': { feed: 'hostile-static', flags: '&mask=raw&crop=off' },
};
if (!(SCENARIO in SCENARIOS)) {
  console.error(`unknown scenario "${SCENARIO}"; expected ${Object.keys(SCENARIOS).join(', ')}`);
  process.exit(1);
}
const CONFIG = SCENARIOS[SCENARIO];

const URL = `${BASE}/dashboard/?scene=desk&sub=12&feed=${CONFIG.feed}&trace=vision${CONFIG.flags}`;

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
const rms = (values) => Math.sqrt(mean(values.map((value) => value * value)));

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));

  console.log(`scenario ${SCENARIO}: ${URL}`);
  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(window.__aervexelVision), null, {
    timeout: 30000,
  });

  // Calibration hides the subject for 8 averaged frames; wait for the first
  // post-calibration sample so the analysis window contains the hostile feed.
  await page.waitForFunction(
    () => {
      const trace = window.__aervexelVision.exportVisionTrace();
      return trace.samples.some((sample) => !sample.calibrating);
    },
    null,
    { timeout: 30000, polling: 250 },
  );

  const startedAt = Date.now();
  await page.waitForTimeout(DURATION_SECONDS * 1000);
  const wallSeconds = (Date.now() - startedAt) / 1000;

  const trace = await page.evaluate(() => window.__aervexelVision.exportVisionTrace());
  await page.screenshot({ path: PNG });

  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, `${JSON.stringify(trace, null, 2)}\n`);

  const stable = trace.samples.filter((sample) => !sample.calibrating).slice(9);
  const area = stable.map((sample) => sample.areaPx);
  const dx = [];
  const dy = [];
  const dArea = [];
  for (let i = 1; i < stable.length; i += 1) {
    dx.push(stable[i].centroidX - stable[i - 1].centroidX);
    dy.push(stable[i].centroidY - stable[i - 1].centroidY);
    dArea.push(stable[i].areaPx - stable[i - 1].areaPx);
  }
  const outside = stable.map((sample) => sample.outsideSafePx);
  const border = stable.map((sample) => sample.borderLeakPx);
  const borderCandidate = stable.map((sample) => sample.borderCandidatePx);
  const iou = stable.map((sample) => sample.maskIoUDelta);
  const components = stable.map((sample) => sample.componentCount);

  console.log(`captured ${trace.samples.length} samples (${stable.length} post-calibration)`);
  console.log(
    `tick rate ${(stable.length / Math.max(0.001, wallSeconds)).toFixed(1)} Hz, wall ${wallSeconds.toFixed(1)} s`,
  );
  console.log(
    `area mean ${mean(area).toFixed(1)} px, RMS ${rms(dArea).toFixed(2)} px/tick; ` +
      `centroid jitter RMS dx ${rms(dx).toFixed(2)} dy ${rms(dy).toFixed(2)} cells/tick`,
  );
  console.log(
    `IoU delta mean ${mean(iou).toFixed(4)} (max ${Math.max(0, ...iou).toFixed(4)}); ` +
      `components mean ${mean(components).toFixed(2)} (max ${Math.max(0, ...components)})`,
  );
  console.log(
    `outside-safe mean ${mean(outside).toFixed(1)} px (max ${Math.max(0, ...outside)}); ` +
      `border candidates mean ${mean(borderCandidate).toFixed(1)} (max ${Math.max(0, ...borderCandidate)}); ` +
      `domain-border leak mean ${mean(border).toFixed(1)} px (max ${Math.max(0, ...border)}); ` +
      `touchesBorder ${stable.filter((sample) => sample.touchesBorder).length}/${stable.length}`,
  );
  console.log(`screenshot -> ${PNG}`);
  console.log(`console errors: ${errors.length ? errors.join(' | ') : 'none'}`);

  await browser.close();
  if (errors.length) process.exitCode = 1;
})().catch((error) => {
  console.error('CAPTURE FAILED', error);
  process.exit(1);
});
