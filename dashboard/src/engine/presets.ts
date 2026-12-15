import { D2Q9_DIRECTIONS, type GridSize } from '../types/simulation';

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
  stampDiscValue(mask, grid, safe, cx, cy, radius, erase ? 0 : 1);
}

/**
 * Same stamp shape, writing an arbitrary byte value. Used to reset the Bouzidi
 * fraction buffer (128 = centred) wherever the mask is repainted, so stale
 * wall distances from an erased body cannot survive as reflection offsets.
 */
export function stampDiscValue(
  target: Uint8Array,
  grid: GridSize,
  safe: SafeZone,
  cx: number,
  cy: number,
  radius: number,
  value: number,
): void {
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
        target[y * grid.width + x] = value;
      }
    }
  }
}

export interface BodyPlacement {
  readonly cx?: number;
  readonly cy?: number;
}

export interface MaskWithSdf {
  readonly mask: Uint8Array;
  /** Per-cell 8-link Bouzidi sub-cell wall fractions quantized 0..255 (`128` = 0.5 halfway). */
  readonly ibb: Uint8Array;
}

export function createDefaultIbb(grid: GridSize): Uint8Array {
  const ibb = new Uint8Array(grid.width * grid.height * 8);
  ibb.fill(128);
  return ibb;
}

export function clampBodyCenter(
  safe: SafeZone,
  cx: number,
  cy: number,
  marginX = 8,
  marginY = 8,
): { readonly cx: number; readonly cy: number } {
  const minX = Math.min(safe.maxX, safe.minX + marginX);
  const maxX = Math.max(minX, safe.maxX - marginX);
  const minY = Math.min(safe.maxY, safe.minY + marginY);
  const maxY = Math.max(minY, safe.maxY - marginY);
  return {
    cx: Math.max(minX, Math.min(maxX, cx)),
    cy: Math.max(minY, Math.min(maxY, cy)),
  };
}

/** Reuse the exact default cylinder from the Day 1 validation gate (D = 32 @ 384 × 192). */
export function cylinderDiameterFor(grid: GridSize): number {
  return Math.max(12, Math.round((grid.height * 32) / 192));
}

export function createCylinderGeometry(
  grid: GridSize,
  diameterCells?: number,
  placement?: BodyPlacement,
): MaskWithSdf {
  const mask = createEmptyMask(grid);
  const ibb = createDefaultIbb(grid);
  const safe = safeZoneFor(grid);
  const diameter = diameterCells ?? cylinderDiameterFor(grid);
  const radius = diameter / 2;
  // Half-integer center alignment gives exact D x D pixel spans for even diameters
  // (e.g., D = 32 -> FRONTAL H = 32 px and CHORD L = 32.0 px) with symmetric links.
  const center = clampBodyCenter(
    safe,
    placement?.cx ?? Math.round(grid.width * 0.3) + 0.5,
    placement?.cy ?? Math.round(grid.height * 0.5) + 0.5,
    Math.ceil(radius) + 1,
    Math.ceil(radius) + 1,
  );
  stampDisc(mask, grid, safe, center.cx, center.cy, radius, false);

  const r2 = radius * radius;
  const minX = Math.max(0, Math.floor(center.cx - radius - 2));
  const maxX = Math.min(grid.width - 1, Math.ceil(center.cx + radius + 2));
  const minY = Math.max(0, Math.floor(center.cy - radius - 2));
  const maxY = Math.min(grid.height - 1, Math.ceil(center.cy + radius + 2));

  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const cell = y * grid.width + x;
      if (mask[cell] !== 0) continue;
      const rx = x - center.cx;
      const ry = y - center.cy;
      for (let k = 1; k <= 8; k += 1) {
        const dir = D2Q9_DIRECTIONS[k];
        const nx = x + dir.cx;
        const ny = y + dir.cy;
        if (nx < 0 || nx >= grid.width || ny < 0 || ny >= grid.height) continue;
        if (mask[ny * grid.width + nx] === 0) continue;

        const a = dir.cx * dir.cx + dir.cy * dir.cy;
        const b = 2 * (rx * dir.cx + ry * dir.cy);
        const c = rx * rx + ry * ry - r2;
        const disc = b * b - 4 * a * c;
        let q = 0.5;
        if (disc >= 0) {
          const sq = Math.sqrt(disc);
          const t1 = (-b - sq) / (2 * a);
          const t2 = (-b + sq) / (2 * a);
          if (t1 > 0.01 && t1 <= 1.0) q = t1;
          else if (t2 > 0.01 && t2 <= 1.0) q = t2;
        }
        ibb[cell * 8 + (k - 1)] = Math.max(5, Math.min(255, Math.round(q * 255)));
      }
    }
  }
  return { mask, ibb };
}

export function createCylinderMask(
  grid: GridSize,
  diameterCells?: number,
  placement?: BodyPlacement,
): Uint8Array {
  return createCylinderGeometry(grid, diameterCells, placement).mask;
}

/**
 * Paint an angled flat plate (the "card" starting shape) so the draw scene has a
 * useful non-circular default instead of an empty tunnel.
 */
export function createPlateGeometry(
  grid: GridSize,
  angleDeg = 12,
  placement?: BodyPlacement,
): MaskWithSdf {
  const mask = createEmptyMask(grid);
  const ibb = createDefaultIbb(grid);
  const safe = safeZoneFor(grid);
  const halfLength = Math.round(grid.height * 0.11);
  const halfThickness = Math.max(1, Math.round(grid.height * 0.012));
  const center = clampBodyCenter(
    safe,
    placement?.cx ?? Math.round(grid.width * 0.32),
    placement?.cy ?? Math.round(grid.height * 0.5),
    halfLength + 2,
    halfLength + 2,
  );
  const cx = center.cx;
  const cy = center.cy;
  const theta = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);

  const insidePlate = (x: number, y: number): boolean => {
    if (x < safe.minX || x > safe.maxX || y < safe.minY || y > safe.maxY) return false;
    const dx = x - cx;
    const dy = y - cy;
    const tCoord = dx * cos - dy * sin;
    const sCoord = dx * sin + dy * cos;
    return Math.abs(tCoord) <= halfLength && Math.abs(sCoord) <= halfThickness;
  };

  const bound = halfLength + halfThickness + 3;
  const x0 = Math.max(safe.minX, Math.floor(cx - bound));
  const x1 = Math.min(safe.maxX, Math.ceil(cx + bound));
  const y0 = Math.max(safe.minY, Math.floor(cy - bound));
  const y1 = Math.min(safe.maxY, Math.ceil(cy + bound));

  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (insidePlate(x, y)) mask[y * grid.width + x] = 1;
    }
  }

  for (let y = Math.max(0, y0 - 1); y <= Math.min(grid.height - 1, y1 + 1); y += 1) {
    for (let x = Math.max(0, x0 - 1); x <= Math.min(grid.width - 1, x1 + 1); x += 1) {
      const cell = y * grid.width + x;
      if (mask[cell] !== 0) continue;
      for (let k = 1; k <= 8; k += 1) {
        const dir = D2Q9_DIRECTIONS[k];
        const nx = x + dir.cx;
        const ny = y + dir.cy;
        if (nx < 0 || nx >= grid.width || ny < 0 || ny >= grid.height) continue;
        if (mask[ny * grid.width + nx] === 0) continue;
        let lo = 0;
        let hi = 1;
        for (let iter = 0; iter < 8; iter += 1) {
          const mid = 0.5 * (lo + hi);
          if (insidePlate(x + mid * dir.cx, y + mid * dir.cy)) hi = mid;
          else lo = mid;
        }
        const q = Math.max(0.02, Math.min(1.0, 0.5 * (lo + hi)));
        ibb[cell * 8 + (k - 1)] = Math.max(5, Math.min(255, Math.round(q * 255)));
      }
    }
  }

  return { mask, ibb };
}

export function createPlateMask(
  grid: GridSize,
  angleDeg = 12,
  placement?: BodyPlacement,
): Uint8Array {
  return createPlateGeometry(grid, angleDeg, placement).mask;
}

/** Parse 4-digit NACA code (e.g., "0012", "2412", "4412"). */
export function parseNaca4Digits(code: string): {
  readonly m: number;
  readonly p: number;
  readonly t: number;
} {
  const clean = code.replace(/[^0-9]/g, '').padStart(4, '0').slice(0, 4);
  const d1 = Number(clean[0]) || 0;
  const d2 = Number(clean[1]) || 0;
  const d34 = Number(clean.slice(2, 4)) || 12;
  return {
    m: d1 / 100,
    p: d2 > 0 ? d2 / 10 : 0.4,
    t: Math.max(4, Math.min(30, d34)) / 100,
  };
}

/**
 * Parametric 4-digit NACA airfoil rasterizer inside the safe zone with exact
 * Bouzidi sub-cell wall fractions for Curved IBB.
 */
export function createNacaAirfoilGeometry(
  grid: GridSize,
  nacaCode = '2412',
  angleDeg = 6,
  chordCells?: number,
  placement?: BodyPlacement,
): MaskWithSdf {
  const mask = createEmptyMask(grid);
  const ibb = createDefaultIbb(grid);
  const safe = safeZoneFor(grid);
  const chord = chordCells ?? Math.max(36, Math.round((grid.height * 56) / 192));
  const { m, p, t } = parseNaca4Digits(nacaCode);
  const halfChord = chord * 0.5;
  const center = clampBodyCenter(
    safe,
    placement?.cx ?? Math.round(grid.width * 0.34),
    placement?.cy ?? Math.round(grid.height * 0.5),
    Math.ceil(halfChord) + 2,
    Math.ceil(halfChord * 0.65) + 4,
  );
  const cx = center.cx;
  const cy = center.cy;
  const theta = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);

  const insideAirfoil = (x: number, y: number): boolean => {
    if (x < safe.minX || x > safe.maxX || y < safe.minY || y > safe.maxY) return false;
    const dx = x - cx;
    const dy = y - cy;
    const xBody = dx * cos - dy * sin;
    const yBody = dx * sin + dy * cos;
    const xc = xBody / chord + 0.5;
    if (xc < 0 || xc > 1) return false;

    const yt =
      5 *
      t *
      (0.2969 * Math.sqrt(Math.max(xc, 0)) -
        0.126 * xc -
        0.3516 * xc * xc +
        0.2843 * xc * xc * xc -
        0.1036 * xc * xc * xc * xc);

    let yc = 0;
    if (m > 0 && p > 0 && p < 1) {
      if (xc < p) {
        yc = (m / (p * p)) * (2 * p * xc - xc * xc);
      } else {
        yc = (m / ((1 - p) * (1 - p))) * (1 - 2 * p + 2 * p * xc - xc * xc);
      }
    }

    const yNorm = yBody / chord;
    const halfThick = Math.max(yt, 0.7 / chord);
    return yNorm >= yc - halfThick && yNorm <= yc + halfThick;
  };

  const bound = Math.ceil(halfChord + 6);
  const x0 = Math.max(safe.minX, Math.floor(cx - bound));
  const x1 = Math.min(safe.maxX, Math.ceil(cx + bound));
  const y0 = Math.max(safe.minY, Math.floor(cy - bound));
  const y1 = Math.min(safe.maxY, Math.ceil(cy + bound));

  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (insideAirfoil(x, y)) {
        mask[y * grid.width + x] = 1;
      }
    }
  }

  for (let y = Math.max(0, y0 - 2); y <= Math.min(grid.height - 1, y1 + 2); y += 1) {
    for (let x = Math.max(0, x0 - 2); x <= Math.min(grid.width - 1, x1 + 2); x += 1) {
      const cell = y * grid.width + x;
      if (mask[cell] !== 0) continue;
      for (let k = 1; k <= 8; k += 1) {
        const dir = D2Q9_DIRECTIONS[k];
        const nx = x + dir.cx;
        const ny = y + dir.cy;
        if (nx < 0 || nx >= grid.width || ny < 0 || ny >= grid.height) continue;
        if (mask[ny * grid.width + nx] === 0) continue;

        let lo = 0;
        let hi = 1;
        for (let iter = 0; iter < 9; iter += 1) {
          const mid = 0.5 * (lo + hi);
          if (insideAirfoil(x + mid * dir.cx, y + mid * dir.cy)) hi = mid;
          else lo = mid;
        }
        const q = Math.max(0.02, Math.min(1.0, 0.5 * (lo + hi)));
        ibb[cell * 8 + (k - 1)] = Math.max(5, Math.min(255, Math.round(q * 255)));
      }
    }
  }

  return { mask, ibb };
}

export function createNacaAirfoilMask(
  grid: GridSize,
  nacaCode = '2412',
  angleDeg = 6,
  chordCells?: number,
  placement?: BodyPlacement,
): Uint8Array {
  return createNacaAirfoilGeometry(grid, nacaCode, angleDeg, chordCells, placement).mask;
}
