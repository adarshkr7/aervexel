import type { MaskStats } from '../types/simulation';

/**
 * Display-only smoothing for the silhouette readout.
 *
 * The vision pipeline already conditions the mask with a confidence-adaptive
 * EMA. A fast hand still moves the instantaneous `areaPx`/centroid, so the HUD
 * values (not the physics mask, not Baseline A, not the pin gate) get a short
 * wall-clock EMA here. Keep this constant in sync with
 * `DISPLAY_TAU_MS` in `scripts/analyze-hostile-vision.mjs`.
 */
export const SILHOUETTE_DISPLAY_TAU_MS = 450;

/** Above this fractional one-tick area change, treat it as a re-acquisition. */
const SNAP_RELATIVE_AREA_JUMP = 0.5;

export interface SmoothedSilhouette {
  readonly areaPx: number;
  readonly centroidX: number;
  readonly centroidY: number;
}

export const EMPTY_SILHOUETTE: SmoothedSilhouette = {
  areaPx: 0,
  centroidX: 0,
  centroidY: 0,
};

/**
 * One display tick of the silhouette EMA.
 *
 * Snaps instead of smoothing on the first sample, when the subject disappears,
 * and on a large area jump (snap/freeze, scene switch, new contour). A frozen
 * or newly acquired silhouette should read exactly, not drift in over half a
 * second.
 *
 * @param previous previous displayed value, or null after a reset
 * @param stats current (already conditioned) mask stats
 * @param dtMs wall-clock time since the previous display tick
 */
export function smoothSilhouette(
  previous: SmoothedSilhouette | null,
  stats: MaskStats,
  dtMs: number,
): SmoothedSilhouette {
  const current: SmoothedSilhouette = {
    areaPx: stats.areaPx,
    centroidX: stats.centroidX,
    centroidY: stats.centroidY,
  };

  if (previous === null || previous.areaPx === 0 || current.areaPx === 0) return current;

  const relativeJump =
    Math.abs(current.areaPx - previous.areaPx) / Math.max(previous.areaPx, 1);
  if (relativeJump > SNAP_RELATIVE_AREA_JUMP) return current;

  // A non-positive dt means a duplicate tick (e.g. a React double effect); the
  // value must not move twice for one sample.
  if (!(dtMs > 0)) return previous;

  const alpha = 1 - Math.exp(-dtMs / SILHOUETTE_DISPLAY_TAU_MS);
  return {
    areaPx: previous.areaPx + alpha * (current.areaPx - previous.areaPx),
    centroidX: previous.centroidX + alpha * (current.centroidX - previous.centroidX),
    centroidY: previous.centroidY + alpha * (current.centroidY - previous.centroidY),
  };
}
