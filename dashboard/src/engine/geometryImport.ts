import { D2Q9_DIRECTIONS, type GridSize } from '../types/simulation';
import {
  clampBodyCenter,
  createEmptyMask,
  safeZoneFor,
  type BodyPlacement,
  type MaskWithSdf,
} from './presets';

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

/** Parses Selig or Lednicer `.dat` airfoil coordinate text into closed polygon vertices (y-up). */
export function parseAirfoilDat(text: string): Point2D[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  const pairs: Point2D[] = [];
  for (const line of lines) {
    const tokens = line.split(/[\s,;]+/).map(Number);
    if (tokens.length >= 2 && Number.isFinite(tokens[0]) && Number.isFinite(tokens[1])) {
      pairs.push({ x: tokens[0], y: tokens[1] });
    }
  }
  if (pairs.length < 6) {
    throw new Error('Expected at least 6 numeric (x, y) coordinate pairs in .dat file');
  }

  // Detect Lednicer count header (first pair has integers > 2, e.g. "33. 33.")
  const first = pairs[0];
  let pts = pairs;
  if (first.x > 2 && first.y > 2 && Number.isInteger(first.x) && Number.isInteger(first.y)) {
    const upperCount = first.x;
    const body = pairs.slice(1);
    if (body.length >= upperCount + 2) {
      const upper = body.slice(0, upperCount).reverse();
      const lower = body.slice(upperCount);
      pts = [...upper, ...lower];
    } else {
      pts = body;
    }
  }

  if (pts.length < 6) {
    throw new Error('Airfoil polygon needs at least 6 vertices after header parsing');
  }
  return pts;
}

/** Parses clean single-path SVG (<path>, <polygon>, <rect>, <circle>, <ellipse>) into polygon vertices. */
export function parseSvgContour(svgText: string): Point2D[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, 'image/svg+xml');
  const parserError = doc.querySelector('parsererror');
  if (parserError) {
    throw new Error('Invalid SVG XML document');
  }

  // Prefer <path> when present with usable geometry (avoids picking background frame <rect> over airfoil/profile)
  const pathEls = Array.from(doc.querySelectorAll('path'));
  let bestPath: Point2D[] | null = null;
  for (const el of pathEls) {
    const d = el.getAttribute('d');
    if (!d) continue;
    try {
      const parsed = flattenSvgPath(d);
      if (!bestPath || parsed.length > bestPath.length) {
        bestPath = parsed;
      }
    } catch {
      // Try next <path> element
    }
  }
  if (bestPath) return bestPath;

  const poly = doc.querySelector('polygon, polyline');
  if (poly) {
    const raw = (poly.getAttribute('points') ?? '').trim();
    const nums = raw.split(/[\s,]+/).map(Number).filter(Number.isFinite);
    const pts: Point2D[] = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      pts.push({ x: nums[i], y: -nums[i + 1] });
    }
    if (pts.length >= 3) return pts;
  }

  const circle = doc.querySelector('circle');
  if (circle) {
    const cx = Number(circle.getAttribute('cx') ?? 0);
    const cy = -Number(circle.getAttribute('cy') ?? 0);
    const r = Number(circle.getAttribute('r') ?? 10);
    if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(r) && r > 0) {
      return Array.from({ length: 48 }, (_, i) => {
        const a = (2 * Math.PI * i) / 48;
        return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
      });
    }
  }

  const ellipse = doc.querySelector('ellipse');
  if (ellipse) {
    const cx = Number(ellipse.getAttribute('cx') ?? 0);
    const cy = -Number(ellipse.getAttribute('cy') ?? 0);
    const rx = Number(ellipse.getAttribute('rx') ?? 10);
    const ry = Number(ellipse.getAttribute('ry') ?? 5);
    if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(rx) && Number.isFinite(ry) && rx > 0 && ry > 0) {
      return Array.from({ length: 48 }, (_, i) => {
        const a = (2 * Math.PI * i) / 48;
        return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) };
      });
    }
  }

  const rect = doc.querySelector('rect');
  if (rect) {
    const x = Number(rect.getAttribute('x') ?? 0);
    const y = -Number(rect.getAttribute('y') ?? 0);
    const w = Number(rect.getAttribute('width') ?? 10);
    const h = Number(rect.getAttribute('height') ?? 10);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y - h },
        { x, y: y - h },
      ];
    }
  }

  throw new Error('No supported <path>, <polygon>, <circle>, <ellipse>, or <rect> found in SVG');
}

function flattenSvgPath(d: string): Point2D[] {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g);
  if (!tokens) throw new Error('Empty SVG path data');

  const subpaths: Point2D[][] = [];
  let pts: Point2D[] = [];
  let idx = 0;
  let cmd = 'M';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCubicCtrl: { x: number; y: number } | null = null;
  let lastQuadCtrl: { x: number; y: number } | null = null;

  const hasNums = (count: number): boolean => {
    if (idx + count > tokens.length) return false;
    for (let k = 0; k < count; k += 1) {
      if (!Number.isFinite(Number(tokens[idx + k]))) return false;
    }
    return true;
  };
  const nextNum = () => Number(tokens[idx++]);
  const push = (x: number, y: number) => {
    if (Number.isFinite(x) && Number.isFinite(y)) {
      pts.push({ x, y: -y });
    }
  };

  /** Endpoint -> centre parameterisation, sampled into `push`. */
  const pushArc = (
    x0: number,
    y0: number,
    rxIn: number,
    ryIn: number,
    rotDeg: number,
    largeArc: boolean,
    sweep: boolean,
    x: number,
    y: number,
  ) => {
    let rx = Math.abs(rxIn);
    let ry = Math.abs(ryIn);
    if (rx < 1e-6 || ry < 1e-6) {
      push(x, y);
      return;
    }
    const phi = (rotDeg * Math.PI) / 180;
    const cosPhi = Math.cos(phi);
    const sinPhi = Math.sin(phi);
    const dx2 = (x0 - x) / 2;
    const dy2 = (y0 - y) / 2;
    const x1p = cosPhi * dx2 + sinPhi * dy2;
    const y1p = -sinPhi * dx2 + cosPhi * dy2;
    const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lambda > 1) {
      const scale = Math.sqrt(lambda);
      rx *= scale;
      ry *= scale;
    }
    const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
    const coef = (largeArc === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / Math.max(den, 1e-12)));
    const cxp = (coef * (rx * y1p)) / ry;
    const cyp = (coef * -(ry * x1p)) / rx;
    const ccx = cosPhi * cxp - sinPhi * cyp + (x0 + x) / 2;
    const ccy = sinPhi * cxp + cosPhi * cyp + (y0 + y) / 2;

    const unitAngle = (ux: number, uy: number, vx: number, vy: number) => {
      const dot = ux * vx + uy * vy;
      const len = Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1;
      const angle = Math.acos(Math.min(1, Math.max(-1, dot / len)));
      return ux * vy - uy * vx < 0 ? -angle : angle;
    };

    const ux = (x1p - cxp) / rx;
    const uy = (y1p - cyp) / ry;
    const vx = (-x1p - cxp) / rx;
    const vy = (-y1p - cyp) / ry;
    const theta1 = unitAngle(1, 0, ux, uy);
    let dTheta = unitAngle(ux, uy, vx, vy);
    if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
    if (sweep && dTheta < 0) dTheta += 2 * Math.PI;

    const steps = Math.max(6, Math.min(64, Math.ceil(Math.abs(dTheta) / (Math.PI / 16))));
    for (let s = 1; s <= steps; s += 1) {
      const t = theta1 + (dTheta * s) / steps;
      push(
        ccx + rx * Math.cos(t) * cosPhi - ry * Math.sin(t) * sinPhi,
        ccy + rx * Math.cos(t) * sinPhi + ry * Math.sin(t) * cosPhi,
      );
    }
  };

  while (idx < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[idx])) {
      cmd = tokens[idx++];
      if (cmd === 'Z' || cmd === 'z') {
        cx = sx;
        cy = sy;
        push(cx, cy);
        lastCubicCtrl = null;
        lastQuadCtrl = null;
        continue;
      }
    }

    if (cmd === 'M' || cmd === 'm') {
      if (!hasNums(2)) { idx += 1; continue; }
      if (pts.length >= 3) {
        subpaths.push(pts);
        pts = [];
      } else {
        pts = [];
      }
      const rel = cmd === 'm';
      cx = (rel ? cx : 0) + nextNum();
      cy = (rel ? cy : 0) + nextNum();
      sx = cx;
      sy = cy;
      push(cx, cy);
      cmd = rel ? 'l' : 'L';
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (cmd === 'L' || cmd === 'l') {
      if (!hasNums(2)) { idx += 1; continue; }
      const rel = cmd === 'l';
      cx = (rel ? cx : 0) + nextNum();
      cy = (rel ? cy : 0) + nextNum();
      push(cx, cy);
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (cmd === 'H' || cmd === 'h') {
      if (!hasNums(1)) { idx += 1; continue; }
      cx = (cmd === 'h' ? cx : 0) + nextNum();
      push(cx, cy);
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (cmd === 'V' || cmd === 'v') {
      if (!hasNums(1)) { idx += 1; continue; }
      cy = (cmd === 'v' ? cy : 0) + nextNum();
      push(cx, cy);
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (cmd === 'C' || cmd === 'c') {
      if (!hasNums(6)) { idx += 1; continue; }
      const rel = cmd === 'c';
      const x0 = cx;
      const y0 = cy;
      const x1 = (rel ? x0 : 0) + nextNum();
      const y1 = (rel ? y0 : 0) + nextNum();
      const x2 = (rel ? x0 : 0) + nextNum();
      const y2 = (rel ? y0 : 0) + nextNum();
      const x3 = (rel ? x0 : 0) + nextNum();
      const y3 = (rel ? y0 : 0) + nextNum();
      for (let s = 1; s <= 10; s += 1) {
        const t = s / 10;
        const u = 1 - t;
        const px = u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
        const py = u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
        push(px, py);
      }
      cx = x3;
      cy = y3;
      lastCubicCtrl = { x: x2, y: y2 };
      lastQuadCtrl = null;
    } else if (cmd === 'S' || cmd === 's') {
      if (!hasNums(4)) { idx += 1; continue; }
      const rel = cmd === 's';
      const x0 = cx;
      const y0 = cy;
      const ctrlC = lastCubicCtrl;
      const x1: number = ctrlC ? 2 * x0 - ctrlC.x : x0;
      const y1: number = ctrlC ? 2 * y0 - ctrlC.y : y0;
      const x2 = (rel ? x0 : 0) + nextNum();
      const y2 = (rel ? y0 : 0) + nextNum();
      const x3 = (rel ? x0 : 0) + nextNum();
      const y3 = (rel ? y0 : 0) + nextNum();
      for (let s = 1; s <= 10; s += 1) {
        const t = s / 10;
        const u = 1 - t;
        const px = u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
        const py = u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
        push(px, py);
      }
      cx = x3;
      cy = y3;
      lastCubicCtrl = { x: x2, y: y2 };
      lastQuadCtrl = null;
    } else if (cmd === 'Q' || cmd === 'q') {
      if (!hasNums(4)) { idx += 1; continue; }
      const rel = cmd === 'q';
      const x0 = cx;
      const y0 = cy;
      const x1 = (rel ? x0 : 0) + nextNum();
      const y1 = (rel ? y0 : 0) + nextNum();
      const x2 = (rel ? x0 : 0) + nextNum();
      const y2 = (rel ? y0 : 0) + nextNum();
      for (let s = 1; s <= 8; s += 1) {
        const t = s / 8;
        const u = 1 - t;
        push(u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2);
      }
      cx = x2;
      cy = y2;
      lastQuadCtrl = { x: x1, y: y1 };
      lastCubicCtrl = null;
    } else if (cmd === 'T' || cmd === 't') {
      if (!hasNums(2)) { idx += 1; continue; }
      const rel = cmd === 't';
      const x0 = cx;
      const y0 = cy;
      const ctrlQ = lastQuadCtrl;
      const x1: number = ctrlQ ? 2 * x0 - ctrlQ.x : x0;
      const y1: number = ctrlQ ? 2 * y0 - ctrlQ.y : y0;
      const x2 = (rel ? x0 : 0) + nextNum();
      const y2 = (rel ? y0 : 0) + nextNum();
      for (let s = 1; s <= 8; s += 1) {
        const t = s / 8;
        const u = 1 - t;
        push(u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2);
      }
      cx = x2;
      cy = y2;
      lastQuadCtrl = { x: x1, y: y1 };
      lastCubicCtrl = null;
    } else if (cmd === 'A' || cmd === 'a') {
      if (!hasNums(7)) { idx += 1; continue; }
      const rel = cmd === 'a';
      const rx = nextNum();
      const ry = nextNum();
      const rot = nextNum();
      const largeArc = nextNum() !== 0;
      const sweep = nextNum() !== 0;
      const x = (rel ? cx : 0) + nextNum();
      const y = (rel ? cy : 0) + nextNum();
      pushArc(cx, cy, rx, ry, rot, largeArc, sweep, x, y);
      cx = x;
      cy = y;
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else {
      // Advance unknown command token safely
      idx += 1;
    }
  }

  if (pts.length >= 3) {
    subpaths.push(pts);
  }
  if (subpaths.length === 0) {
    throw new Error(
      'Parsed SVG path has fewer than 3 points — supported commands are M L H V C S Q T A Z',
    );
  }
  // Return the largest bounding-area subpath cleanly without synthesizing diagonal bridges across M jumps.
  let best = subpaths[0];
  let bestSpan = 0;
  for (const sp of subpaths) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of sp) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const area = (maxX - minX) * (maxY - minY);
    if (area > bestSpan) {
      bestSpan = area;
      best = sp;
    }
  }
  return best;
}

function pointInPolygon(px: number, py: number, poly: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Normalizes a closed 2D polygon into the tunnel safe zone with optional AoA & center,
 * rasterizes the binary mask, and computes exact Bouzidi per-link wall fractions q in (0, 1].
 */
export function buildPolygonGeometry(
  grid: GridSize,
  rawPolygon: readonly Point2D[],
  angleDeg = 0,
  targetChord?: number,
  placement?: BodyPlacement,
): MaskWithSdf {
  if (rawPolygon.length < 3) {
    throw new Error('Contour polygon must contain at least 3 vertices');
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pt of rawPolygon) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  const spanX = Math.max(maxX - minX, 1e-6);
  const spanY = Math.max(maxY - minY, 1e-6);
  const maxSpan = Math.max(spanX, spanY);
  const safe = safeZoneFor(grid);
  const safeH = Math.max(8, safe.maxY - safe.minY - 6);
  const safeW = Math.max(8, safe.maxX - safe.minX - 6);
  const chord = Math.min(
    targetChord ?? Math.max(36, Math.round((grid.height * 56) / 192)),
    Math.min(safeH, safeW),
  );
  const scale = chord / maxSpan;
  const cxRaw = 0.5 * (minX + maxX);
  const cyRaw = 0.5 * (minY + maxY);

  // Positive AoA pitches leading edge (left, -x) up (+y) relative to trailing edge.
  const theta = (-angleDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);

  const rotatedLocal: Point2D[] = [];
  let rMinX = Infinity;
  let rMaxX = -Infinity;
  let rMinY = Infinity;
  let rMaxY = -Infinity;
  for (const pt of rawPolygon) {
    const lx = (pt.x - cxRaw) * scale;
    const ly = (pt.y - cyRaw) * scale;
    const rx = lx * cos - ly * sin;
    const ry = lx * sin + ly * cos;
    rotatedLocal.push({ x: rx, y: ry });
    if (rx < rMinX) rMinX = rx;
    if (rx > rMaxX) rMaxX = rx;
    if (ry < rMinY) rMinY = ry;
    if (ry > rMaxY) rMaxY = ry;
  }

  const halfW = Math.ceil(Math.max(Math.abs(rMinX), Math.abs(rMaxX))) + 3;
  const halfH = Math.ceil(Math.max(Math.abs(rMinY), Math.abs(rMaxY))) + 3;
  const center = clampBodyCenter(
    safe,
    placement?.cx ?? Math.round(grid.width * 0.34),
    placement?.cy ?? Math.round(grid.height * 0.5),
    halfW,
    halfH,
  );

  const worldPoly: Point2D[] = rotatedLocal.map((pt) => ({
    x: center.cx + pt.x,
    y: center.cy + pt.y,
  }));

  const mask = createEmptyMask(grid);
  const total = grid.width * grid.height;
  const ibb = new Uint8Array(total * 8);
  ibb.fill(128);

  const bx0 = Math.max(safe.minX, Math.floor(center.cx + rMinX) - 2);
  const bx1 = Math.min(safe.maxX, Math.ceil(center.cx + rMaxX) + 2);
  const by0 = Math.max(safe.minY, Math.floor(center.cy + rMinY) - 2);
  const by1 = Math.min(safe.maxY, Math.ceil(center.cy + rMaxY) + 2);

  for (let y = by0; y <= by1; y += 1) {
    for (let x = bx0; x <= bx1; x += 1) {
      if (pointInPolygon(x, y, worldPoly)) {
        mask[y * grid.width + x] = 1;
      }
    }
  }

  for (let y = Math.max(0, by0 - 2); y <= Math.min(grid.height - 1, by1 + 2); y += 1) {
    for (let x = Math.max(0, bx0 - 2); x <= Math.min(grid.width - 1, bx1 + 2); x += 1) {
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
          if (pointInPolygon(x + mid * dir.cx, y + mid * dir.cy, worldPoly)) hi = mid;
          else lo = mid;
        }
        const q = Math.max(0.02, Math.min(1.0, 0.5 * (lo + hi)));
        ibb[cell * 8 + (k - 1)] = Math.max(5, Math.min(255, Math.round(q * 255)));
      }
    }
  }

  return { mask, ibb };
}
