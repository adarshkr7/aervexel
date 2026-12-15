#!/usr/bin/env node
/**
 * Dependency-free spectral analyzer for an Aervexel force trace.
 *
 * The trace is indexed by lattice steps, so the sampling interval is a known
 * constant (independent of frame rate). That lets us turn an FFT bin directly
 * into a Strouhal number:
 *
 *   St = f_lattice * D / u0,   f_lattice = k / (N_fft * deltaSteps)
 *
 * Pipeline: linear detrend -> Hann window -> zero-pad -> radix-2 FFT ->
 * parabolic peak interpolation. A normalized autocorrelation estimate is
 * computed independently as a cross-check.
 *
 * Usage:
 *   node scripts/analyze-strouhal.mjs <trace.json> [--start-step N]
 *        [--end-step N] [--out summary.json]
 */

import { readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (args.length === 0 || args[0].startsWith('--')) {
  console.error('usage: node scripts/analyze-strouhal.mjs <trace.json> [--start-step N] [--end-step N] [--out file]');
  process.exit(2);
}

const inputPath = args[0];
function option(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  const value = Number(args[index + 1]);
  return Number.isFinite(value) ? value : fallback;
}
const startStep = option('--start-step', 0);
const endStep = option('--end-step', Number.POSITIVE_INFINITY);
const outIndex = args.indexOf('--out');
const outPath = outIndex === -1 ? null : args[outIndex + 1];

const trace = JSON.parse(readFileSync(inputPath, 'utf8'));
const meta = trace.meta;
const samples = trace.samples;

if (!meta || !Array.isArray(samples) || samples.length < 8) {
  console.error('trace is missing meta/samples or has too few samples');
  process.exit(1);
}

const u0 = meta.inletSpeed;
const D = meta.diameterCells;
const nu0 = meta.nu0;
if (!(u0 > 0) || !(D > 0) || !(nu0 > 0)) {
  console.error(`invalid flow metadata: u0=${u0}, D=${D}, nu0=${nu0}`);
  process.exit(1);
}
const Re = (u0 * D) / nu0;
const stRoshko = 0.212 * (1 - 21.2 / Re);

const windowed = samples.filter((s) => s.steps >= startStep && s.steps <= endStep);
if (windowed.length < 8) {
  console.error(`analysis window has only ${windowed.length} samples`);
  process.exit(1);
}

// Derive actual median step cadence from the windowed trace and resample uniformly if irregular.
const diffs = [];
for (let i = 1; i < windowed.length; i += 1) {
  const d = windowed[i].steps - windowed[i - 1].steps;
  if (d > 0) diffs.push(d);
}
diffs.sort((a, b) => a - b);
const deltaSteps = diffs.length > 0 ? diffs[Math.floor(diffs.length / 2)] : meta.sampleIntervalSteps;
if (!(deltaSteps > 0)) {
  console.error('unable to determine positive step sampling interval');
  process.exit(1);
}
const hasIrregularSpacing = diffs.length > 0 && diffs.some((d) => Math.abs(d - deltaSteps) > 0.5);

let uniformSteps;
let x;
if (hasIrregularSpacing) {
  const step0 = windowed[0].steps;
  const stepLast = windowed[windowed.length - 1].steps;
  const count = Math.max(8, Math.floor((stepLast - step0) / deltaSteps) + 1);
  uniformSteps = new Array(count);
  x = new Array(count);
  let srcIdx = 0;
  for (let i = 0; i < count; i += 1) {
    const sTarget = step0 + i * deltaSteps;
    while (srcIdx + 1 < windowed.length - 1 && windowed[srcIdx + 1].steps < sTarget) {
      srcIdx += 1;
    }
    const a = windowed[srcIdx];
    const b = windowed[Math.min(srcIdx + 1, windowed.length - 1)];
    const span = b.steps - a.steps;
    const alpha = span > 0 ? Math.max(0, Math.min(1, (sTarget - a.steps) / span)) : 0;
    uniformSteps[i] = sTarget;
    x[i] = a.fy + alpha * (b.fy - a.fy);
  }
} else {
  uniformSteps = windowed.map((s) => s.steps);
  x = windowed.map((s) => s.fy);
}

const N = x.length;
const t = uniformSteps;
const firstStep = t[0];
const lastStep = t[N - 1];

// ---- linear detrend (remove mean and slow drift) ----------------------------
const meanIndex = (N - 1) / 2;
let meanX = 0;
for (const value of x) meanX += value;
meanX /= N;
let sxx = 0;
let sxy = 0;
for (let i = 0; i < N; i += 1) {
  const di = i - meanIndex;
  sxx += di * di;
  sxy += di * (x[i] - meanX);
}
const slope = sxx > 0 ? sxy / sxx : 0;
const detrended = x.map((value, i) => value - meanX - slope * (i - meanIndex));

// ---- window + zero pad -----------------------------------------------------
let variance = 0;
for (const value of detrended) variance += value * value;
variance /= N;
const rms = Math.sqrt(variance);

function nextPow2(value) {
  let result = 1;
  while (result < value) result <<= 1;
  return result;
}
const nfft = nextPow2(Math.max(N * 8, 4096));
const re = new Float64Array(nfft);
const im = new Float64Array(nfft);
for (let i = 0; i < N; i += 1) {
  const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  re[i] = detrended[i] * hann;
}

// ---- iterative radix-2 Cooley-Tukey ---------------------------------------
function fft(real, imag) {
  const n = real.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let tmp = real[i];
      real[i] = real[j];
      real[j] = tmp;
      tmp = imag[i];
      imag[i] = imag[j];
      imag[j] = tmp;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k += 1) {
        const ar = real[i + k];
        const ai = imag[i + k];
        const br = real[i + k + half] * cr - imag[i + k + half] * ci;
        const bi = real[i + k + half] * ci + imag[i + k + half] * cr;
        real[i + k] = ar + br;
        imag[i + k] = ai + bi;
        real[i + k + half] = ar - br;
        imag[i + k + half] = ai - bi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}
fft(re, im);

const magnitude = new Float64Array(nfft / 2);
for (let k = 0; k < nfft / 2; k += 1) {
  magnitude[k] = Math.hypot(re[k], im[k]);
}

// ---- search only the physically plausible shedding band -------------------
const stMin = 0.03;
const stMax = 0.45;
const freqPerBin = 1 / (nfft * deltaSteps);
const kMin = Math.max(1, Math.ceil((stMin * u0) / D / freqPerBin));
const kMax = Math.min(nfft / 2 - 2, Math.floor((stMax * u0) / D / freqPerBin));

let peakBin = kMin;
for (let k = kMin; k <= kMax; k += 1) {
  if (magnitude[k] > magnitude[peakBin]) peakBin = k;
}

// Parabolic interpolation in log-magnitude when peak has valid in-band neighbors.
let delta = 0;
if (peakBin > kMin && peakBin < kMax) {
  const m0 = Math.log(Math.max(magnitude[peakBin - 1], 1e-30));
  const m1 = Math.log(Math.max(magnitude[peakBin], 1e-30));
  const m2 = Math.log(Math.max(magnitude[peakBin + 1], 1e-30));
  const denom = m0 - 2 * m1 + m2;
  const rawDelta = denom !== 0 ? (0.5 * (m0 - m2)) / denom : 0;
  if (Number.isFinite(rawDelta) && Math.abs(rawDelta) <= 0.5) delta = rawDelta;
}
const peakFreq = (peakBin + delta) * freqPerBin;
const peakSt = (peakFreq * D) / u0;

// Spectral significance: peak amplitude vs median in-band amplitude.
const band = [];
for (let k = kMin; k <= kMax; k += 1) band.push(magnitude[k]);
band.sort((a, b) => a - b);
const medianAmp = band[Math.floor(band.length / 2)] || 1e-30;
const peakAmp = magnitude[peakBin];
const snrDb = 20 * Math.log10(peakAmp / medianAmp);

// ---- independent autocorrelation period estimate ---------------------------
function autocorrelation(signal, maxLag) {
  const n = signal.length;
  const out = new Float64Array(maxLag + 1);
  let norm = 0;
  for (const value of signal) norm += value * value;
  if (norm <= 0) return out;
  for (let lag = 0; lag <= maxLag; lag += 1) {
    let sum = 0;
    for (let i = 0; i + lag < n; i += 1) sum += signal[i] * signal[i + lag];
    out[lag] = sum / norm;
  }
  return out;
}

// Period range in samples for the same St band.
const minPeriodSamples = Math.max(2, Math.floor((D / (stMax * u0)) / deltaSteps));
const maxPeriodSamples = Math.min(Math.floor(N / 2), Math.ceil((D / (stMin * u0)) / deltaSteps));
const acf = autocorrelation(detrended, Math.max(maxPeriodSamples + 1, 2));

let acfLag = -1;
const localMaxima = [];
for (let lag = minPeriodSamples + 1; lag < maxPeriodSamples; lag += 1) {
  if (acf[lag] > acf[lag - 1] && acf[lag] >= acf[lag + 1]) localMaxima.push(lag);
}
// Prefer the shortest lag carrying a strong correlation: an asymmetric
// (sawtooth-like) wake can make the 2-period lag the global maximum, but the
// fundamental is the physically relevant shedding period.
if (localMaxima.length > 0) {
  let globalMax = 0;
  for (const lag of localMaxima) globalMax = Math.max(globalMax, acf[lag]);
  for (const lag of localMaxima) {
    if (acf[lag] >= 0.85 * globalMax) {
      acfLag = lag;
      break;
    }
  }
  if (acfLag === -1) acfLag = localMaxima[0];
}
let acfPeriodSamples = acfLag;
if (acfLag > 0 && acfLag + 1 < acf.length) {
  const y0 = acf[acfLag - 1];
  const y1 = acf[acfLag];
  const y2 = acf[acfLag + 1];
  const d = y0 - 2 * y1 + y2;
  if (d !== 0) acfPeriodSamples = acfLag + (0.5 * (y0 - y2)) / d;
}
const acfSt = acfPeriodSamples > 0 ? (D / (acfPeriodSamples * deltaSteps * u0)) : NaN;

// Rayleigh resolution (independent samples) vs interpolated bin spacing.
const stResolution = D / (N * deltaSteps * u0);
const stBin = D / (nfft * deltaSteps * u0);
const periodSteps = peakFreq > 0 ? 1 / peakFreq : NaN;
const cycles = peakFreq * (lastStep - firstStep);

// Least-squares sine fit at the detected frequency, for amplitude/phase.
let cc = 0;
let ss = 0;
let cs = 0;
for (let i = 0; i < N; i += 1) {
  const phase = 2 * Math.PI * peakFreq * (t[i] - firstStep);
  const c = Math.cos(phase);
  const s = Math.sin(phase);
  cc += c * c;
  ss += s * s;
  cs += c * s;
}
let yc = 0;
let ys = 0;
for (let i = 0; i < N; i += 1) {
  const phase = 2 * Math.PI * peakFreq * (t[i] - firstStep);
  yc += detrended[i] * Math.cos(phase);
  ys += detrended[i] * Math.sin(phase);
}
const fitDenom = cc * ss - cs * cs;
const aCos = fitDenom !== 0 ? (yc * ss - ys * cs) / fitDenom : 0;
const aSin = fitDenom !== 0 ? (ys * cc - yc * cs) / fitDenom : 0;
const fitAmplitude = Math.hypot(aCos, aSin);
const fitPhase = Math.atan2(aSin, aCos);

const summary = {
  input: inputPath,
  analysedAt: new Date().toISOString(),
  model: {
    grid: meta.grid,
    inletSpeed: u0,
    nu0,
    reynolds: Re,
    diameterCells: D,
    chordLength: meta.chordLength,
    frontalHeight: meta.frontalHeight,
    blockagePct: meta.blockagePct,
    smagorinskyEnabled: meta.smagorinskyEnabled,
    substeps: meta.substeps,
  },
  window: {
    samples: N,
    firstStep,
    lastStep,
    spanSteps: lastStep - firstStep,
    deltaSteps,
    convectiveTimes: ((lastStep - firstStep) * u0) / D,
  },
  signal: {
    meanFy: meanX,
    rmsFy: rms,
    peakToPeak: Math.max(...x) - Math.min(...x),
    fitAmplitude,
    fitPhaseRad: fitPhase,
  },
  spectral: {
    nfft,
    freqPerBin,
    peakBin,
    peakFrequencyLattice: peakFreq,
    periodSteps,
    cycles,
    binResolutionSt: stBin,
    rayleighResolutionSt: stResolution,
    snrDb,
  },
  strouhal: {
    measured: peakSt,
    autocorrelation: acfSt,
    acfPeriodSamples,
    acfPeriodSteps: acfPeriodSamples * deltaSteps,
    roshkoUnbounded: stRoshko,
    deviationPct: ((peakSt - stRoshko) / stRoshko) * 100,
  },
};

const fmt = (value, digits = 4) => (Number.isFinite(value) ? value.toFixed(digits) : 'n/a');
console.log('--- Aervexel force-trace Strouhal analysis ---');
console.log(`input              ${inputPath}`);
console.log(`window             ${N} samples, steps ${firstStep}..${lastStep} (${fmt(summary.window.convectiveTimes, 1)} t*)`);
console.log(`sampling           delta = ${deltaSteps} steps/sample`);
console.log(`signal             mean F_y ${fmt(meanX, 4)}, rms ${fmt(rms, 4)}, p2p ${fmt(summary.signal.peakToPeak, 4)}`);
console.log(`model              Re ${fmt(Re, 1)}, D ${D} cells, blockage ${fmt(meta.blockagePct, 1)}%`);
console.log(`dominant peak      bin ${peakBin}, f ${fmt(peakFreq, 6)} /step, period ${fmt(periodSteps, 1)} steps`);
console.log(`                   ${fmt(cycles, 1)} cycles, SNR ${fmt(snrDb, 1)} dB`);
console.log(`Strouhal measured  ${fmt(peakSt, 4)}`);
console.log(`autocorrelation    ${fmt(acfSt, 4)}  (period ${fmt(summary.strouhal.acfPeriodSteps, 1)} steps)`);
console.log(`Roshko unbounded   ${fmt(stRoshko, 4)}  (deviation ${fmt(summary.strouhal.deviationPct, 1)}%)`);
console.log(`resolution         Rayleigh ${fmt(stResolution, 4)}, padded bin ${fmt(stBin, 5)}`);
console.log(`sine-fit amplitude ${fmt(fitAmplitude, 4)}`);

if (outPath) {
  writeFileSync(outPath, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`summary written    ${outPath}`);
}
