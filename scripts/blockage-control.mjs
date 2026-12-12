#!/usr/bin/env node
/**
 * Blockage-control summary for the Day 3 cylinder test.
 *
 * Three cylinder diameters share the same 384 × 192 domain. Because both the
 * physical diameter and the blockage ratio change together, the honest
 * comparison is the *ratio* to Roshko's unbounded fit at each run's own Re.
 * A straight-line fit of that excess versus blockage is a consistency check,
 * not a validated blockage correction.
 */

import { readFileSync, writeFileSync } from 'node:fs';

const files = [
  'docs/measurements/cylinder-d33-re158.summary.json',
  'docs/measurements/cylinder-d24-re120.summary.json',
  'docs/measurements/cylinder-d16-re81.summary.json',
];

const rows = files.map((file) => {
  const summary = JSON.parse(readFileSync(file, 'utf8'));
  const beta = summary.model.blockagePct / 100;
  const measured = summary.strouhal.measured;
  const reference = summary.strouhal.roshkoUnbounded;
  return {
    file,
    diameterCells: summary.model.diameterCells,
    blockagePct: summary.model.blockagePct,
    reynolds: summary.model.reynolds,
    stMeasured: measured,
    stRoshko: reference,
    ratio: measured / reference,
    excessPct: ((measured - reference) / reference) * 100,
    cycles: summary.spectral.cycles,
    snrDb: summary.spectral.snrDb,
  };
});

// Least squares for excess = a + b * blockage.
const n = rows.length;
const meanX = rows.reduce((sum, row) => sum + row.blockagePct / 100, 0) / n;
const meanY = rows.reduce((sum, row) => sum + row.excessPct, 0) / n;
let sxx = 0;
let sxy = 0;
for (const row of rows) {
  const dx = row.blockagePct / 100 - meanX;
  sxx += dx * dx;
  sxy += dx * (row.excessPct - meanY);
}
const slope = sxx > 0 ? sxy / sxx : 0;
const intercept = meanY - slope * meanX;

const output = {
  generatedAt: new Date().toISOString(),
  note:
    'Runs share one domain but vary diameter, so blockage and Re change together. ' +
    'Excess is measured St divided by Roshko unbounded St at that run\'s own Re. ' +
    'The linear extrapolation is a consistency check, not a validated correction.',
  rows,
  linearFitExcessPct: { slopePerUnitBlockage: slope, interceptPct: intercept },
  zeroBlockageExtrapolatedRatio: 1 + intercept / 100,
};

const fmt = (value, digits = 3) => value.toFixed(digits);
console.log('D cells  blockage  Re      St(meas)  St(Roshko)  excess   cycles  SNR');
for (const row of rows) {
  console.log(
    `${String(row.diameterCells).padStart(7)}  ${fmt(row.blockagePct, 2).padStart(7)}%  ` +
      `${fmt(row.reynolds, 1).padStart(6)}  ${fmt(row.stMeasured, 4).padStart(8)}  ` +
      `${fmt(row.stRoshko, 4).padStart(10)}  ${fmt(row.excessPct, 1).padStart(6)}%  ` +
      `${fmt(row.cycles, 1).padStart(6)}  ${fmt(row.snrDb, 1)}`,
  );
}
console.log(
  `\nexcess ≈ ${fmt(intercept, 1)}% + ${fmt(slope, 1)} × blockage; ` +
    `zero-blockage extrapolation ${fmt(100 * output.zeroBlockageExtrapolatedRatio, 1)}% of Roshko`,
);
writeFileSync(
  'docs/measurements/cylinder-blockage-control.json',
  `${JSON.stringify(output, null, 2)}\n`,
);
