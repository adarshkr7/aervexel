#!/usr/bin/env node
/**
 * Day 3 Test 2 analysis: jitter and open-contour leak metrics for the hostile
 * synthetic capture.
 *
 * Reads the vision traces written by `capture-hostile-vision.cjs`, ignores the
 * calibration frames, and reports:
 *   - frame-to-frame area / centroid jitter (conditioning)
 *   - mask IoU delta and connected-component count (stability / filtering)
 *   - safe-zone removals and domain-border leaks (safety invariant)
 *   - force output while the hand is moving (honesty check, not a claim)
 *
 * The comparison is between the same synthetic scenario with different
 * pipeline settings, so it isolates the pipeline's effect from scene content.
 *
 * Usage:
 *   node scripts/analyze-hostile-vision.mjs [full.json raw.json uncropped.json]
 */

import { readFileSync, writeFileSync } from 'node:fs';

const files = process.argv.slice(2);
if (files.length === 0) {
  files.push(
    'docs/measurements/hostile-full.json',
    'docs/measurements/hostile-raw.json',
    'docs/measurements/hostile-uncropped.json',
    'docs/measurements/hostile-raw-uncropped.json',
    'docs/measurements/hostile-static-full.json',
    'docs/measurements/hostile-static-raw.json',
  );
}

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
const rms = (values) => Math.sqrt(mean(values.map((value) => value * value)));
const max = (values) => (values.length ? Math.max(...values) : 0);
const quantile = (values, q) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[index];
};
const pct = (part, whole) => (whole > 0 ? (100 * part) / whole : 0);
const fmt = (value, digits = 2) => value.toFixed(digits);

/** RMS of the residual after removing a centred moving average (intended motion). */
function residualRms(values, window = 5) {
  if (values.length < window + 2) return 0;
  const half = Math.floor(window / 2);
  const residuals = [];
  for (let i = half; i < values.length - half; i += 1) {
    let sum = 0;
    for (let k = -half; k <= half; k += 1) sum += values[i + k];
    residuals.push(values[i] - sum / window);
  }
  return rms(residuals);
}

function analyze(file) {
  const trace = JSON.parse(readFileSync(file, 'utf8'));
  const { meta, samples } = trace;
  // Drop the calibration frame and a short warm-up: the first post-calibration
  // frames still contain the subject sliding in and EMA/morph settling.
  const stable = trace.samples.filter((sample) => !sample.calibrating).slice(1 + 8);
  if (stable.length < 3) throw new Error(`${file} has too few post-calibration samples`);

  const dx = [];
  const dy = [];
  const dArea = [];
  const iou = [];
  const components = [];
  const outside = [];
  const border = [];
  const borderCandidate = [];
  let touches = 0;
  let empty = 0;

  for (let i = 0; i < stable.length; i += 1) {
    const sample = stable[i];
    if (i > 0) {
      dx.push(sample.centroidX - stable[i - 1].centroidX);
      dy.push(sample.centroidY - stable[i - 1].centroidY);
      dArea.push(sample.areaPx - stable[i - 1].areaPx);
    }
    iou.push(sample.maskIoUDelta);
    components.push(sample.componentCount);
    outside.push(sample.outsideSafePx);
    border.push(sample.borderLeakPx);
    borderCandidate.push(sample.borderCandidatePx);
    if (sample.touchesBorder) touches += 1;
    if (sample.areaPx < 20) empty += 1;
  }

  const area = stable.map((sample) => sample.areaPx);
  const areaMean = mean(area);
  const areaStd = rms(area.map((value) => value - areaMean));
  const resX = residualRms(stable.map((sample) => sample.centroidX));
  const resY = residualRms(stable.map((sample) => sample.centroidY));
  const stepMagnitude = dx.map((value, index) => Math.hypot(value, dy[index]));
  const durationMs = stable[stable.length - 1].scenarioMs - stable[0].scenarioMs;
  const rates = [];
  for (let i = 1; i < stable.length; i += 1) {
    const dt = stable[i].atMs - stable[i - 1].atMs;
    if (dt > 0) rates.push(1000 / dt);
  }

  return {
    file,
    label: `${meta.feed}${meta.raw ? ' · mask=raw' : ''}${meta.crop ? '' : ' · crop=off'}`,
    feed: meta.feed,
    raw: meta.raw,
    crop: meta.crop,
    grid: meta.grid,
    samples: stable.length,
    durationSeconds: durationMs / 1000,
    tickHz: mean(rates),
    area: {
      meanPx: areaMean,
      stdPx: areaStd,
      cvPct: pct(areaStd, Math.max(1, areaMean)),
      stepDeltaRmsPx: rms(dArea),
      stepDeltaMaxPx: max(dArea.map(Math.abs)),
      emptyFramePct: pct(empty, stable.length),
    },
    centroid: {
      dxRmsCells: rms(dx),
      dyRmsCells: rms(dy),
      stepJitterRmsCells: rms(stepMagnitude),
      stepMaxCells: max(stepMagnitude),
    },
    jitterResidual: {
      areaRmsPx: residualRms(area),
      centroidXRmsCells: resX,
      centroidYRmsCells: resY,
      combinedRmsCells: Math.sqrt(resX * resX + resY * resY),
    },
    stability: {
      iouDeltaMean: mean(iou),
      iouDeltaP95: quantile(iou, 0.95),
      iouDeltaMax: max(iou),
      componentMean: mean(components),
      componentMax: max(components),
      multiComponentPct: pct(components.filter((value) => value > 1).length, components.length),
      touchesBorderPct: pct(touches, stable.length),
    },
    safety: {
      outsideSafeMeanPx: mean(outside),
      outsideSafeMaxPx: max(outside),
      outsideSafeFramePct: pct(outside.filter((value) => value > 0).length, outside.length),
      borderCandidateMeanPx: mean(borderCandidate),
      borderCandidateMaxPx: max(borderCandidate),
      borderCandidateFramePct: pct(
        borderCandidate.filter((value) => value > 0).length,
        borderCandidate.length,
      ),
      borderLeakMaxPx: max(border),
      borderLeakFramePct: pct(border.filter((value) => value > 0).length, border.length),
    },
    forces: {
      cdMean: mean(stable.map((sample) => sample.cd)),
      clRms: rms(stable.map((sample) => sample.cl)),
      settledPct: pct(stable.filter((sample) => sample.settled).length, stable.length),
      wakeUnsteadinessMean: mean(stable.map((sample) => sample.wakeUnsteadiness)),
    },
  };
}

const runs = files.map((file) => analyze(file));
const keyOf = (run) => `${run.feed}|${run.crop ? 'crop' : 'nocrop'}|${run.raw ? 'raw' : 'full'}`;
const byKey = Object.fromEntries(runs.map((run) => [keyOf(run), run]));
const motionFull = byKey['hostile|crop|full'];
const motionRaw = byKey['hostile|crop|raw'];
const motionUncropped = byKey['hostile|nocrop|full'];
const motionRawUncropped = byKey['hostile|nocrop|raw'];
const staticFull = byKey['hostile-static|crop|full'];
const staticRaw = byKey['hostile-static|crop|raw'];

const reduction = (from, to, key) => {
  if (!from || !to) return null;
  const before = from.centroid[key];
  const after = to.centroid[key];
  return before > 0 ? (100 * (before - after)) / before : 0;
};

const residualReduction = (from, to, key) => {
  if (!from || !to) return null;
  const before = from.jitterResidual[key];
  const after = to.jitterResidual[key];
  return before > 0 ? (100 * (before - after)) / before : 0;
};

const compareJitter = (rawRun, fullRun) => ({
  centroidJitterReductionPct: reduction(rawRun, fullRun, 'stepJitterRmsCells'),
  dxJitterReductionPct: reduction(rawRun, fullRun, 'dxRmsCells'),
  dyJitterReductionPct: reduction(rawRun, fullRun, 'dyRmsCells'),
  residualCentroidReductionPct: residualReduction(rawRun, fullRun, 'combinedRmsCells'),
  residualAreaReductionPct: residualReduction(rawRun, fullRun, 'areaRmsPx'),
  areaStepDeltaReductionPct:
    rawRun && fullRun && rawRun.area.stepDeltaRmsPx > 0
      ? (100 * (rawRun.area.stepDeltaRmsPx - fullRun.area.stepDeltaRmsPx)) /
        rawRun.area.stepDeltaRmsPx
      : null,
  iouDeltaReductionPct:
    rawRun && fullRun && rawRun.stability.iouDeltaMean > 0
      ? (100 * (rawRun.stability.iouDeltaMean - fullRun.stability.iouDeltaMean)) /
        rawRun.stability.iouDeltaMean
      : null,
  rawMultiComponentPct: rawRun?.stability.multiComponentPct ?? null,
  fullMultiComponentPct: fullRun?.stability.multiComponentPct ?? null,
});

const comparison = {
  fullVsRaw: compareJitter(motionRaw, motionFull),
  staticFullVsRaw: compareJitter(staticRaw, staticFull),
  leakPrevention: {
    fullBorderCandidateMaxPx: motionFull?.safety.borderCandidateMaxPx ?? null,
    rawBorderCandidateMaxPx: motionRaw?.safety.borderCandidateMaxPx ?? null,
    uncroppedBorderCandidateMaxPx: motionUncropped?.safety.borderCandidateMaxPx ?? null,
    rawUncroppedBorderCandidateMaxPx: motionRawUncropped?.safety.borderCandidateMaxPx ?? null,
    fullBorderLeakMaxPx: motionFull?.safety.borderLeakMaxPx ?? null,
    rawBorderLeakMaxPx: motionRaw?.safety.borderLeakMaxPx ?? null,
    uncroppedBorderLeakMaxPx: motionUncropped?.safety.borderLeakMaxPx ?? null,
    uncroppedBorderLeakFramePct: motionUncropped?.safety.borderLeakFramePct ?? null,
    rawUncroppedBorderLeakMaxPx: motionRawUncropped?.safety.borderLeakMaxPx ?? null,
    rawUncroppedBorderLeakFramePct: motionRawUncropped?.safety.borderLeakFramePct ?? null,
    fullOutsideSafeFramePct: motionFull?.safety.outsideSafeFramePct ?? null,
    rawOutsideSafeFramePct: motionRaw?.safety.outsideSafeFramePct ?? null,
  },
};

const output = {
  generatedAt: new Date().toISOString(),
  note:
    'Synthetic hostile feed; no physical camera is available in this environment. ' +
    'All runs share the same scene and differ only in pipeline flags, so the ' +
    'comparison isolates the pipeline. Force values are shown for honesty only: ' +
    'a moving hand is not a steady aerodynamic body.',
  runs,
  comparison,
};

console.log('run          crop  samples  Hz   areaRMS  centroidRMS  IoUmean  multi%  borderLeakMax');
for (const run of runs) {
  console.log(
    `${run.label.padEnd(28)} ${run.crop ? 'on ' : 'off'} ` +
      `${String(run.samples).padStart(6)}  ${fmt(run.tickHz, 1).padStart(4)}  ` +
      `${fmt(run.area.stepDeltaRmsPx, 2).padStart(7)}  ` +
      `${fmt(run.centroid.stepJitterRmsCells, 3).padStart(11)}  ` +
      `${fmt(run.stability.iouDeltaMean, 4).padStart(7)}  ` +
      `${fmt(run.stability.multiComponentPct, 1).padStart(5)}  ` +
      `${String(run.safety.borderLeakMaxPx).padStart(12)}`,
  );
}

const c = comparison.fullVsRaw;
const s = comparison.staticFullVsRaw;
const lowerBetter = (value) =>
  value === null ? 'n/a' : value >= 0 ? `${fmt(value, 1)}% lower` : `${fmt(-value, 1)}% higher`;
console.log('\nfull vs raw, moving hostile scene:');
console.log(`  centroid step jitter  ${lowerBetter(c.centroidJitterReductionPct)} with full pipeline`);
console.log(
  `  high-frequency residual ${lowerBetter(c.residualCentroidReductionPct)} centroid, ` +
    `${lowerBetter(c.residualAreaReductionPct)} area`,
);
console.log(
  `  per-axis dx/dy        ${lowerBetter(c.dxJitterReductionPct)} / ${lowerBetter(c.dyJitterReductionPct)}`,
);
console.log(`  area step delta       ${lowerBetter(c.areaStepDeltaReductionPct)}`);
console.log(`  mean IoU delta        ${lowerBetter(c.iouDeltaReductionPct)}`);
console.log(
  `  multi-component frames ${fmt(c.rawMultiComponentPct, 1)}% raw -> ${fmt(c.fullMultiComponentPct, 1)}% full`,
);

console.log('\nfull vs raw, static subject (sensor/lighting jitter only):');
console.log(`  centroid step jitter  ${lowerBetter(s.centroidJitterReductionPct)} with full pipeline`);
console.log(
  `  high-frequency residual ${lowerBetter(s.residualCentroidReductionPct)} centroid, ` +
    `${lowerBetter(s.residualAreaReductionPct)} area`,
);
console.log(`  area step delta       ${lowerBetter(s.areaStepDeltaReductionPct)}`);
console.log(`  mean IoU delta        ${lowerBetter(s.iouDeltaReductionPct)}`);

const l = comparison.leakPrevention;
console.log('\nopen-contour leak check:');
console.log(
  `  border candidates before filtering: full ${l.fullBorderCandidateMaxPx}, ` +
    `raw ${l.rawBorderCandidateMaxPx}, crop=off ${l.uncroppedBorderCandidateMaxPx}, ` +
    `raw+crop=off ${l.rawUncroppedBorderCandidateMaxPx} cells`,
);
console.log(
  `  border cells in uploaded mask: full ${l.fullBorderLeakMaxPx}, raw ${l.rawBorderLeakMaxPx}, ` +
    `raw+crop=off ${l.rawUncroppedBorderLeakMaxPx} (${fmt(l.rawUncroppedBorderLeakFramePct, 1)}% of frames)`,
);
console.log(
  `  crop isolation: same raw path leaks ${l.rawUncroppedBorderLeakMaxPx} border cells with crop off ` +
    `and ${l.rawBorderLeakMaxPx} with crop on`,
);
console.log(
  `  crop=off full pipeline: ${l.uncroppedBorderLeakMaxPx} border cells — conditioning and the ` +
    `component filter already remove the disconnected hand`,
);
console.log(
  `  safe-zone removals entered on ${fmt(l.fullOutsideSafeFramePct, 1)}% of full frames, ` +
    `${fmt(l.rawOutsideSafeFramePct, 1)}% of raw frames`,
);

const outPath = 'docs/measurements/hostile-summary.json';
writeFileSync(outPath, `${JSON.stringify(output, null, 2)}\n`);
console.log(`\nsummary written      ${outPath}`);
