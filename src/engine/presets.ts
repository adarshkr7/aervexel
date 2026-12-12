import type { GridSize } from '../types/simulation';

/**
 * CPU mask generators for the Day 1 solver slice.
 *
 * Row 0 of every mask array is lattice y = 0 (WebGL bottom-left origin). The
 * draw brush converts pointer coordinates into this space in LbmEngine so the
 * y-axis flip lives in exactly one place.
 */

export interface SafeZone {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

/** 24-cell inlet / 48-cell outlet / 12-cell wall margins at 384 × 192. */
export function safeZoneFor(grid: GridSize): SafeZone {
  const inlet = Math.max(2, Math.round((grid.width * 24) / 384));
  const outlet = Math.max(inlet + 1, Math.round((grid.width * 48) / 384));
  const wall = Math.max(2, Math.round((grid.height * 12) / 192));
  return {
    minX: inlet,
    maxX: grid.width - outlet,
    minY: wall,
    maxY: grid.height - wall,
  };
}

export function createEmptyMask(grid: GridSize): Uint8Array {
  return new Uint8Array(grid.width * grid.height);
}

/** Solid capsule/disc stamp clipped to the safe zone. */
export function stampDisc(
  mask: Uint8Array,
  grid: GridSize,
  safe: SafeZone,
  cx: number,
  cy: number,
  radius: number,
  erase: boolean,
): void {
  const value = erase ? 0 : 1;
  const r = Math.max(1, Math.round(radius));
  const r2 = r * r;
  const x0 = Math.max(safe.minX, Math.floor(cx) - r);
  const x1 = Math.min(safe.maxX, Math.floor(cx) + r);
  const y0 = Math.max(safe.minY, Math.floor(cy) - r);
  const y1 = Math.min(safe.maxY, Math.floor(cy) + r);

  for (let y = y0; y <= y1; y += 1) {
    const dy = y - cy;
    for (let x = x0; x <= x1; x += 1) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) {
        mask[y * grid.width + x] = value;
      }
    }
  }
}

/** Reuse the exact default cylinder from the Day 1 validation gate (D = 32 @ 384 × 192). */
export function cylinderDiameterFor(grid: GridSize): number {
  return Math.max(12, Math.round((grid.height * 32) / 192));
}

export function createCylinderMask(grid: GridSize, diameterCells?: number): Uint8Array {
  const mask = createEmptyMask(grid);
  const safe = safeZoneFor(grid);
  // Optional override exists for the Day 3 blockage-control runs; the default
  // is still the locked D = 32 @ 384 × 192 validation body.
  const diameter = diameterCells ?? cylinderDiameterFor(grid);
  const radius = diameter / 2;
  stampDisc(mask, grid, safe, Math.round(grid.width * 0.3), Math.round(grid.height * 0.5), radius, false);
  return mask;
}

/**
 * Paint an angled flat plate (the "card" starting shape) so the draw scene has a
 * useful non-circular default instead of an empty tunnel.
 */
export function createPlateMask(grid: GridSize, angleDeg = 12): Uint8Array {
  const mask = createEmptyMask(grid);
  const safe = safeZoneFor(grid);
  const cx = Math.round(grid.width * 0.32);
  const cy = Math.round(grid.height * 0.5);
  const halfLength = Math.round(grid.height * 0.11);
  const halfThickness = Math.max(1, Math.round(grid.height * 0.012));
  const theta = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);

  // Positive angle = leading edge (left, upstream) higher than the trailing
  // edge, i.e. positive angle of attack, so the settled lift index is +F_y.
  for (let t = -halfLength; t <= halfLength; t += 1) {
    for (let s = -halfThickness; s <= halfThickness; s += 1) {
      const x = Math.round(cx + t * cos + s * sin);
      const y = Math.round(cy - t * sin + s * cos);
      if (x >= safe.minX && x <= safe.maxX && y >= safe.minY && y <= safe.maxY) {
        mask[y * grid.width + x] = 1;
      }
    }
  }
  return mask;
}
