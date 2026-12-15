import type { LiveForcePoint, SpectralBin } from '../types/simulation';

export interface SpectralAnalysis {
  readonly strouhal: number | null;
  readonly observedPeriods: number;
  readonly clRms: number;
  readonly bins: readonly SpectralBin[];
}

/**
 * Counts complete periodic oscillation cycles using a Schmitt-trigger hysteresis
 * band around `mean` so small acoustic micro-ripples never count as shedding cycles.
 */
export function countHysteresisCycles(
  values: readonly number[],
  mean: number,
  band: number,
): number {
  let armedHigh = false;
  let crossings = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i] - mean;
    if (!armedHigh && v <= -band) {
      armedHigh = true;
    } else if (armedHigh && v >= band) {
      crossings += 1;
      armedHigh = false;
    }
  }
  return crossings;
}

/** Counts indices of upward crossings with Schmitt-trigger hysteresis around `mean`. */
export function findHysteresisCrossingIndices(
  values: readonly number[],
  mean: number,
  band: number,
): number[] {
  const indices: number[] = [];
  let armed = false;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i] - mean;
    if (!armed && v <= -band) {
      armed = true;
    } else if (armed && v >= band) {
      indices.push(i);
      armed = false;
    }
  }
  return indices;
}

/**
 * In-place iterative Cooley-Tukey radix-2 FFT over real/imag arrays of length N (power of 2).
 */
function fftRadix2(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      const ti = im[i];
      re[i] = re[j];
      im[i] = im[j];
      re[j] = tr;
      im[j] = ti;
    }
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const stepAngle = (-2 * Math.PI) / size;
    const wStepRe = Math.cos(stepAngle);
    const wStepIm = Math.sin(stepAngle);
    for (let start = 0; start < n; start += size) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k += 1) {
        const even = start + k;
        const odd = even + half;
        const tRe = wRe * re[odd] - wIm * im[odd];
        const tIm = wRe * im[odd] + wIm * re[odd];
        re[odd] = re[even] - tRe;
        im[odd] = im[even] - tIm;
        re[even] += tRe;
        im[even] += tIm;
        const nextRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextRe;
      }
    }
  }
}

/**
 * Computes a Hann-windowed FFT power spectrum over the step-indexed `c_l(t)`
 * series and extracts the dominant Strouhal number only when a genuine
 * periodic shedding peak clears both c_l RMS and peak-to-median prominence gates.
 */
export function analyzeSpectrum(
  series: readonly LiveForcePoint[],
  chord: number,
  u0: number,
  settled: boolean,
  transientConvectiveTime = 2.0,
): SpectralAnalysis {
  const postTransient = series.filter((pt) => pt.convectiveTime >= transientConvectiveTime);
  let source = postTransient.length >= 32 ? postTransient : series;
  if (source.length < 32 || chord <= 0 || u0 <= 0) {
    return { strouhal: null, observedPeriods: 0, clRms: 0, bins: [] };
  }

  // If the trailing half is vigorously shedding while earlier startup samples
  // were still flat/acoustic, focus the FFT on the active trailing segment
  // using equal-length demeaned variances.
  if (source.length >= 96) {
    const half = Math.floor(source.length / 2);
    const tailStart = source.length - half;
    let headMean = 0;
    let tailMean = 0;
    for (let i = 0; i < half; i += 1) headMean += source[i].cl;
    for (let i = tailStart; i < source.length; i += 1) tailMean += source[i].cl;
    headMean /= half;
    tailMean /= half;
    let headVar = 0;
    let tailVar = 0;
    for (let i = 0; i < half; i += 1) {
      const d = source[i].cl - headMean;
      headVar += d * d;
    }
    for (let i = tailStart; i < source.length; i += 1) {
      const d = source[i].cl - tailMean;
      tailVar += d * d;
    }
    if (tailVar > headVar * 4 && half >= 64) {
      source = source.slice(tailStart);
    }
  }

  const count = source.length >= 256 ? 256 : source.length >= 128 ? 128 : source.length >= 64 ? 64 : 32;
  const rawTail = source.slice(-count);

  const stepDiffs: number[] = [];
  for (let i = 1; i < rawTail.length; i += 1) {
    const dt = rawTail[i].steps - rawTail[i - 1].steps;
    if (dt > 0) stepDiffs.push(dt);
  }
  if (stepDiffs.length < count - 2) {
    return { strouhal: null, observedPeriods: 0, clRms: 0, bins: [] };
  }
  stepDiffs.sort((a, b) => a - b);
  const dtSteps = stepDiffs[Math.floor(stepDiffs.length / 2)];
  if (!(dtSteps > 0)) return { strouhal: null, observedPeriods: 0, clRms: 0, bins: [] };

  // Linearly resample onto a uniform step grid if samples were dropped or cadence changed.
  const tailStartStep = rawTail[0].steps;
  const tailEndStep = rawTail[rawTail.length - 1].steps;
  const totalSpan = tailEndStep - tailStartStep;
  const uniformDt = totalSpan > 0 ? totalSpan / (count - 1) : dtSteps;
  const needsResample = stepDiffs.some((d) => Math.abs(d - dtSteps) > 1);
  const uniformCl = new Float64Array(count);
  if (!needsResample) {
    for (let i = 0; i < count; i += 1) uniformCl[i] = rawTail[i].cl;
  } else {
    let cursor = 0;
    for (let i = 0; i < count; i += 1) {
      const targetStep = tailStartStep + i * uniformDt;
      while (cursor + 1 < rawTail.length - 1 && rawTail[cursor + 1].steps < targetStep) {
        cursor += 1;
      }
      const p0 = rawTail[cursor];
      const p1 = rawTail[Math.min(cursor + 1, rawTail.length - 1)];
      const span = p1.steps - p0.steps;
      const t = span > 0 ? Math.max(0, Math.min(1, (targetStep - p0.steps) / span)) : 0;
      uniformCl[i] = p0.cl + t * (p1.cl - p0.cl);
    }
  }
  const effectiveDtSteps = needsResample ? uniformDt : dtSteps;

  // Ordinary least-squares linear detrend to strip mean & slow drift before FFT.
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  for (let i = 0; i < count; i += 1) {
    const y = uniformCl[i];
    sumX += i;
    sumY += y;
    sumXX += i * i;
    sumXY += i * y;
  }
  const denomSlope = count * sumXX - sumX * sumX;
  const slope = Math.abs(denomSlope) > 1e-12 ? (count * sumXY - sumX * sumY) / denomSlope : 0;
  const intercept = (sumY - slope * sumX) / count;

  const detrended: number[] = new Array(count);
  let clVar = 0;
  for (let i = 0; i < count; i += 1) {
    const val = uniformCl[i] - (intercept + slope * i);
    detrended[i] = val;
    clVar += val * val;
  }
  const clRms = Math.sqrt(clVar / count);
  const hysteresisBand = Math.max(0.02, 0.25 * clRms);
  const observedCrossings = countHysteresisCycles(detrended, 0, hysteresisBand);

  const fftN = count >= 256 ? 256 : 128;
  const re = new Float64Array(fftN);
  const im = new Float64Array(fftN);
  let hannSqSum = 0;
  for (let i = 0; i < count; i += 1) {
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (count - 1)));
    const windowed = detrended[i] * hann;
    re[i] = windowed;
    hannSqSum += windowed * windowed;
  }
  const hannClRms = Math.sqrt(((8 / 3) * hannSqSum) / count);

  fftRadix2(re, im);

  const halfN = fftN >> 1;
  const psd = new Float64Array(halfN);
  let maxPower = 0;
  let peakBin = 0;
  let maxFilledBin = 0;

  const stPerBin = chord / (fftN * effectiveDtSteps * u0);
  const powers: number[] = [];

  for (let k = 1; k < halfN; k += 1) {
    const st = k * stPerBin;
    if (st > 0.85) break;
    const pwr = re[k] * re[k] + im[k] * im[k];
    psd[k] = pwr;
    maxFilledBin = k;
    powers.push(pwr);
    if (pwr > maxPower) {
      maxPower = pwr;
      peakBin = k;
    }
  }

  const normMax = Math.max(maxPower, 1e-12);
  const bins: SpectralBin[] = [];
  for (let i = 0; i < powers.length; i += 1) {
    const k = i + 1;
    bins.push({ st: k * stPerBin, power: psd[k] / normMax });
  }

  let strouhal: number | null = null;
  let observedPeriods = observedCrossings;
  if (
    settled &&
    clRms >= 0.015 &&
    hannClRms >= 0.015 &&
    powers.length >= 6 &&
    peakBin >= 2 &&
    peakBin + 1 <= maxFilledBin
  ) {
    const sorted = powers.slice().sort((a, b) => a - b);
    const medianPower = sorted[Math.floor(sorted.length / 2)];
    const prominence = maxPower / Math.max(medianPower, 1e-18);
    const isLocalPeak = psd[peakBin] > psd[peakBin - 1] && psd[peakBin] >= psd[peakBin + 1];

    if (isLocalPeak && prominence >= 6.0) {
      const y0 = psd[peakBin - 1];
      const y1 = psd[peakBin];
      const y2 = psd[peakBin + 1];
      const denom = y0 - 2 * y1 + y2;
      const delta = Math.abs(denom) > 1e-18 ? 0.5 * ((y0 - y2) / denom) : 0;
      const interpBin = peakBin + Math.max(-0.5, Math.min(0.5, delta));
      const st = interpBin * stPerBin;
      const cyclesInWindow = (count * effectiveDtSteps * u0 * st) / chord;
      observedPeriods = observedCrossings;
      if (st > 0.04 && st < 0.85 && cyclesInWindow >= 2.5 && observedCrossings >= 2) {
        strouhal = st;
      }
    }
  }

  return { strouhal, observedPeriods, clRms, bins };
}
