import {
  TELEMETRY_PROFILE_2D,
  type LiveForcePoint,
  type MaskStats,
  type RegimeState,
  type TelemetryPhysicsProfile,
} from '../types/simulation';
import { analyzeSpectrum, findHysteresisCrossingIndices, type SpectralAnalysis } from './SpectralAnalyzer';

export interface SettledForceSample {
  readonly steps: number;
  readonly fx: number;
  readonly fy: number;
  readonly cd: number;
  readonly cl: number;
  readonly convectiveTime: number;
  readonly atMs: number;
}

export interface TelemetryAggregation {
  readonly regimeState: RegimeState;
  readonly settled: boolean;
  readonly settledCd: number;
  readonly settledCl: number;
  readonly clPeakToPeak: number;
  readonly wakeUnsteadiness: number;
  readonly settledSamples: number;
  readonly settledWindowSeconds: number;
  readonly observedPeriods: number;
  readonly requiredConvectiveTime: number;
  readonly strouhal: number | null;
  readonly spectral: SpectralAnalysis;
}

/**
 * Shared unsteady-aware regime detector and cycle-averaged force aggregator
 * used identically by WebGL2MrtBackend and WebGpuLbmBackend.
 */
export function evaluateTelemetryState(params: {
  readonly stats: MaskStats;
  readonly reynolds: number;
  readonly convectiveTime: number;
  readonly chord: number;
  readonly u0: number;
  readonly videoActive: boolean;
  readonly recentForces: readonly LiveForcePoint[];
  readonly settledHistory: readonly SettledForceSample[];
  /** Solver-specific telemetry gates; defaults to the 2D profile. */
  readonly physics?: TelemetryPhysicsProfile;
}): TelemetryAggregation {
  const { stats, reynolds, convectiveTime, chord, u0, videoActive, recentForces, settledHistory } = params;
  const profile: TelemetryPhysicsProfile = params.physics ?? TELEMETRY_PROFILE_2D;
  const hasContour = stats.areaPx > 0;

  const requiredConvectiveTime = videoActive
    ? profile.convectiveSettleTime
    : reynolds >= profile.sheddingReThreshold
      ? profile.unsteadyMinConvectiveTime
      : profile.steadyMinConvectiveTime;
  const pastTimeGate = convectiveTime >= requiredConvectiveTime;

  const computeWindowMetrics = (slice: readonly SettledForceSample[]) => {
    if (slice.length === 0) {
      return { cd: 0, cl: 0, clRms: 0, clPtp: 0 };
    }
    let sumCd = 0;
    let sumCl = 0;
    let minCl = Infinity;
    let maxCl = -Infinity;
    for (const s of slice) {
      sumCd += s.cd;
      sumCl += s.cl;
      if (s.cl < minCl) minCl = s.cl;
      if (s.cl > maxCl) maxCl = s.cl;
    }
    const meanCd = sumCd / slice.length;
    const meanCl = sumCl / slice.length;
    let varCl = 0;
    for (const s of slice) {
      const d = s.cl - meanCl;
      varCl += d * d;
    }
    return {
      cd: meanCd,
      cl: meanCl,
      clRms: Math.sqrt(varCl / slice.length),
      clPtp: maxCl - minCl,
    };
  };

  let regimeState: RegimeState = 'developing';
  let settled = false;
  let evalSamples: readonly SettledForceSample[] = [];
  let observedPeriods = 0;

  const transientFloor = Math.min(8.0, requiredConvectiveTime * 0.45);
  const spectral = analyzeSpectrum(
    recentForces,
    chord,
    u0,
    hasContour && !stats.touchesBorder && pastTimeGate,
    transientFloor,
  );

  const trySettleShedding = (
    pool: readonly SettledForceSample[],
    minCrossings: number,
    minPoolLen: number,
    maxCdDrift: number,
    maxRmsDrift: number,
  ): boolean => {
    if (spectral.strouhal === null || pool.length < minPoolLen) return false;
    const poolMean = computeWindowMetrics(pool);
    const band = Math.max(0.02, 0.25 * poolMean.clRms);
    const crossings = findHysteresisCrossingIndices(
      pool.map((p) => p.cl),
      poolMean.cl,
      band,
    );
    if (crossings.length < minCrossings) return false;
    const endIdx = crossings[crossings.length - 1];
    const startCrossingIdx = Math.max(0, crossings.length - 6);
    const startIdx = crossings[startCrossingIdx];
    observedPeriods = crossings.length - 1 - startCrossingIdx;
    const cycleSlice = pool.slice(startIdx, endIdx + 1);
    const mid = Math.floor(cycleSlice.length / 2);
    const m1 = computeWindowMetrics(cycleSlice.slice(0, mid));
    const m2 = computeWindowMetrics(cycleSlice.slice(mid));
    const mAll = computeWindowMetrics(cycleSlice);
    const cdDrift = Math.abs(m2.cd - m1.cd) / Math.max(Math.abs(mAll.cd), 0.2);
    const rmsDrift = Math.abs(m2.clRms - m1.clRms) / Math.max(mAll.clRms, 0.04);
    if (pastTimeGate && mAll.clRms >= 0.015 && cdDrift < maxCdDrift && rmsDrift < maxRmsDrift) {
      settled = true;
      evalSamples = cycleSlice;
      regimeState = 'shedding';
      return true;
    }
    return false;
  };

  if (!hasContour) {
    regimeState = 'empty';
  } else if (stats.touchesBorder) {
    regimeState = 'open-contour';
  } else if (videoActive) {
    const filtered = settledHistory.filter((s) => s.convectiveTime >= transientFloor);
    const pool = filtered.length >= 16 ? filtered : settledHistory;
    if (!trySettleShedding(pool, 3, 20, 0.08, 0.22)) {
      const window = settledHistory.slice(-profile.settledWindowSamples);
      if (pastTimeGate && window.length >= profile.settledMinSamples) {
        const mid = Math.floor(window.length / 2);
        const m1 = computeWindowMetrics(window.slice(0, mid));
        const m2 = computeWindowMetrics(window.slice(mid));
        const mAll = computeWindowMetrics(window);
        const cdDrift = Math.abs(m2.cd - m1.cd) / Math.max(Math.abs(mAll.cd), 0.2);
        const clDrift = Math.abs(m2.cl - m1.cl);
        const rmsDrift = Math.abs(m2.clRms - m1.clRms) / Math.max(mAll.clRms, 0.04);
        const isShedding = spectral.strouhal !== null && mAll.clRms >= 0.015;
        if (isShedding ? cdDrift < 0.06 && rmsDrift < 0.18 : cdDrift < 0.035 && clDrift < 0.025) {
          settled = true;
          evalSamples = window;
          regimeState = isShedding ? 'shedding' : 'steady';
        }
      }
    }
  } else {
    const filtered = settledHistory.filter((s) => s.convectiveTime >= transientFloor);
    const pool = filtered.length >= 16 ? filtered : settledHistory;
    const minCrossings = Math.max(3, Math.min(profile.minSheddingPeriods + 1, 4));
    trySettleShedding(pool, minCrossings, 32, 0.06, 0.15);

    if (!settled && pool.length >= profile.settledMinSamples) {
      const steadyTail = pool.slice(-20);
      if (pastTimeGate && steadyTail.length >= profile.settledMinSamples) {
        const mid = Math.floor(steadyTail.length / 2);
        const m1 = computeWindowMetrics(steadyTail.slice(0, mid));
        const m2 = computeWindowMetrics(steadyTail.slice(mid));
        const mAll = computeWindowMetrics(steadyTail);
        const cdDrift = Math.abs(m2.cd - m1.cd) / Math.max(Math.abs(mAll.cd), 0.2);
        const clDrift = Math.abs(m2.cl - m1.cl);
        const wakeNotAmplifying = m2.clRms <= Math.max(m1.clRms * 1.25, 0.0025);
        if (mAll.clRms < 0.015 && cdDrift < 0.025 && clDrift < 0.015 && wakeNotAmplifying) {
          settled = true;
          evalSamples = steadyTail;
          regimeState = 'steady';
        }
      }
    }
  }

  const finalMetrics = computeWindowMetrics(evalSamples);
  const settledWindowSeconds =
    evalSamples.length > 1
      ? (evalSamples[evalSamples.length - 1].atMs - evalSamples[0].atMs) / 1000
      : 0;
  const exposedStrouhal =
    regimeState === 'shedding' && spectral.strouhal !== null ? spectral.strouhal : null;

  return {
    regimeState,
    settled,
    settledCd: finalMetrics.cd,
    settledCl: finalMetrics.cl,
    clPeakToPeak: finalMetrics.clPtp,
    wakeUnsteadiness: finalMetrics.clRms,
    settledSamples: evalSamples.length,
    settledWindowSeconds,
    observedPeriods: Math.max(observedPeriods, spectral.observedPeriods),
    requiredConvectiveTime,
    strouhal: exposedStrouhal,
    spectral,
  };
}
