import type { GridSize3D, GroundMode3D } from '../types/simulation3d';

export const VOXEL_FLAG_FLUID = 0;
export const VOXEL_FLAG_SOLID = 1;
export const VOXEL_FLAG_BOUNDARY_FLUID = 2;
export const VOXEL_FLAG_INLET = 4;
export const VOXEL_FLAG_OUTLET = 8;
export const VOXEL_FLAG_WALL = 16;
export const VOXEL_FLAG_MOVING_GROUND = 32;

// Exact D3Q19 directions matching d3q19.wgsl.ts:
// 0: rest, 1..6: faces, 7..18: edges
export const D3Q19_CX = new Int8Array([
  0, 1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0,
]);
export const D3Q19_CY = new Int8Array([
  0, 0, 0, 1, -1, 0, 0, 1, -1, -1, 1, 0, 0, 0, 0, 1, -1, 1, -1,
]);
export const D3Q19_CZ = new Int8Array([
  0, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0, 1, -1, -1, 1, 1, -1, -1, 1,
]);

export interface VoxelizedTunnel {
  readonly flags: Uint32Array;
  readonly ibbPacked: Uint32Array; // SoA 5 * cellCount u32 words (4 uint8s per word for links 1..18)
  readonly solidCount: number;
  readonly boundaryFluidCount: number;
  readonly touchesBorder: boolean;
  readonly voxelizeMs: number;
}

interface RayHit {
  readonly t: number;
  readonly sign: number;
}

/**
 * Lightweight flat-array Triangle BVH for millisecond ray-triangle & surface voxelization.
 */
class TriangleBvh {
  private readonly positions: Float32Array;
  private readonly indices: Uint32Array;
  private readonly triIndices: Uint32Array;
  private readonly triCenters: Float32Array;
  private readonly triBboxMin: Float32Array;
  private readonly triBboxMax: Float32Array;
  private readonly triNormals: Float32Array;
  // Flat node layout: 6 floats (minX, minY, minZ, maxX, maxY, maxZ) + 2 ints (leftOrFirst, countOrRight)
  private readonly nodeBounds: Float32Array;
  private readonly nodeMeta: Int32Array;
  private nodeCount = 0;

  constructor(positions: Float32Array, indices: Uint32Array, triCount: number) {
    this.positions = positions;
    this.indices = indices;
    this.triIndices = new Uint32Array(triCount);
    this.triCenters = new Float32Array(triCount * 3);
    this.triBboxMin = new Float32Array(triCount * 3);
    this.triBboxMax = new Float32Array(triCount * 3);
    this.triNormals = new Float32Array(triCount * 3);

    for (let t = 0; t < triCount; t += 1) {
      this.triIndices[t] = t;
      const i0 = indices[t * 3 + 0] * 3;
      const i1 = indices[t * 3 + 1] * 3;
      const i2 = indices[t * 3 + 2] * 3;

      const ax = positions[i0];
      const ay = positions[i0 + 1];
      const az = positions[i0 + 2];
      const bx = positions[i1];
      const by = positions[i1 + 1];
      const bz = positions[i1 + 2];
      const cx = positions[i2];
      const cy = positions[i2 + 1];
      const cz = positions[i2 + 2];

      this.triBboxMin[t * 3] = Math.min(ax, bx, cx);
      this.triBboxMin[t * 3 + 1] = Math.min(ay, by, cy);
      this.triBboxMin[t * 3 + 2] = Math.min(az, bz, cz);
      this.triBboxMax[t * 3] = Math.max(ax, bx, cx);
      this.triBboxMax[t * 3 + 1] = Math.max(ay, by, cy);
      this.triBboxMax[t * 3 + 2] = Math.max(az, bz, cz);
      this.triCenters[t * 3] = (ax + bx + cx) / 3;
      this.triCenters[t * 3 + 1] = (ay + by + cy) / 3;
      this.triCenters[t * 3 + 2] = (az + bz + cz) / 3;

      const e1x = bx - ax;
      const e1y = by - ay;
      const e1z = bz - az;
      const e2x = cx - ax;
      const e2y = cy - ay;
      const e2z = cz - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      this.triNormals[t * 3] = nx;
      this.triNormals[t * 3 + 1] = ny;
      this.triNormals[t * 3 + 2] = nz;
    }

    const maxNodes = Math.max(2, triCount * 2 + 2);
    this.nodeBounds = new Float32Array(maxNodes * 6);
    this.nodeMeta = new Int32Array(maxNodes * 2);
    if (triCount > 0) {
      this.buildNode(0, triCount);
    }
  }

  private buildNode(start: number, count: number): number {
    const id = this.nodeCount++;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (let i = start; i < start + count; i += 1) {
      const t = this.triIndices[i] * 3;
      if (this.triBboxMin[t] < minX) minX = this.triBboxMin[t];
      if (this.triBboxMin[t + 1] < minY) minY = this.triBboxMin[t + 1];
      if (this.triBboxMin[t + 2] < minZ) minZ = this.triBboxMin[t + 2];
      if (this.triBboxMax[t] > maxX) maxX = this.triBboxMax[t];
      if (this.triBboxMax[t + 1] > maxY) maxY = this.triBboxMax[t + 1];
      if (this.triBboxMax[t + 2] > maxZ) maxZ = this.triBboxMax[t + 2];
    }

    const bBase = id * 6;
    this.nodeBounds[bBase] = minX;
    this.nodeBounds[bBase + 1] = minY;
    this.nodeBounds[bBase + 2] = minZ;
    this.nodeBounds[bBase + 3] = maxX;
    this.nodeBounds[bBase + 4] = maxY;
    this.nodeBounds[bBase + 5] = maxZ;

    if (count <= 4) {
      this.nodeMeta[id * 2] = start;
      this.nodeMeta[id * 2 + 1] = count;
      return id;
    }

    const dx = maxX - minX;
    const dy = maxY - minY;
    const dz = maxZ - minZ;
    const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2;
    const splitPos =
      0.5 * (this.nodeBounds[bBase + axis] + this.nodeBounds[bBase + 3 + axis]);

    let left = start;
    let right = start + count - 1;
    while (left <= right) {
      const t = this.triIndices[left];
      if (this.triCenters[t * 3 + axis] < splitPos) {
        left += 1;
      } else {
        const tmp = this.triIndices[left];
        this.triIndices[left] = this.triIndices[right];
        this.triIndices[right] = tmp;
        right -= 1;
      }
    }

    let mid = left - start;
    if (mid === 0 || mid === count) {
      mid = count >> 1;
    }

    const leftChild = this.buildNode(start, mid);
    const rightChild = this.buildNode(start + mid, count - mid);
    // Negative count marks internal node storing ~leftChild, rightChild
    this.nodeMeta[id * 2] = leftChild;
    this.nodeMeta[id * 2 + 1] = -rightChild;
    return id;
  }

  private intersectTriangle(
    t: number,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    twoSided: boolean,
  ): RayHit | null {
    const i0 = this.indices[t * 3 + 0] * 3;
    const i1 = this.indices[t * 3 + 1] * 3;
    const i2 = this.indices[t * 3 + 2] * 3;

    const ax = this.positions[i0];
    const ay = this.positions[i0 + 1];
    const az = this.positions[i0 + 2];
    const e1x = this.positions[i1] - ax;
    const e1y = this.positions[i1 + 1] - ay;
    const e1z = this.positions[i1 + 2] - az;
    const e2x = this.positions[i2] - ax;
    const e2y = this.positions[i2 + 1] - ay;
    const e2z = this.positions[i2 + 2] - az;

    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-8) return null;

    const invDet = 1 / det;
    const tx = ox - ax;
    const ty = oy - ay;
    const tz = oz - az;
    const u = (tx * px + ty * py + tz * pz) * invDet;
    if (u < -1e-5 || u > 1 + 1e-5) return null;

    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * invDet;
    if (v < -1e-5 || u + v > 1 + 1e-5) return null;

    const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
    if (dist < 0) return null;

    if (!twoSided) return { t: dist, sign: 1 };
    const nDotD =
      this.triNormals[t * 3] * dx +
      this.triNormals[t * 3 + 1] * dy +
      this.triNormals[t * 3 + 2] * dz;
    return { t: dist, sign: nDotD < 0 ? 1 : -1 };
  }

  /**
   * Axis-aligned ray query collecting all positive hits `(t, orientation)` along +X/+Y/+Z.
   */
  collectAxisHits(axis: 0 | 1 | 2, ox: number, oy: number, oz: number, out: RayHit[]): void {
    out.length = 0;
    if (this.nodeCount === 0) return;

    const dx = axis === 0 ? 1 : 0;
    const dy = axis === 1 ? 1 : 0;
    const dz = axis === 2 ? 1 : 0;
    const uCoord = axis === 0 ? oy : axis === 1 ? ox : ox;
    const vCoord = axis === 0 ? oz : axis === 1 ? oz : oy;
    const uIdx = axis === 0 ? 1 : axis === 1 ? 0 : 0;
    const vIdx = axis === 0 ? 2 : axis === 1 ? 2 : 1;

    const stack = [0];
    while (stack.length > 0) {
      const node = stack.pop()!;
      const b = node * 6;
      if (
        uCoord < this.nodeBounds[b + uIdx] - 1e-4 ||
        uCoord > this.nodeBounds[b + 3 + uIdx] + 1e-4 ||
        vCoord < this.nodeBounds[b + vIdx] - 1e-4 ||
        vCoord > this.nodeBounds[b + 3 + vIdx] + 1e-4
      ) {
        continue;
      }

      const meta0 = this.nodeMeta[node * 2];
      const meta1 = this.nodeMeta[node * 2 + 1];
      if (meta1 > 0) {
        for (let k = meta0; k < meta0 + meta1; k += 1) {
          const hit = this.intersectTriangle(this.triIndices[k], ox, oy, oz, dx, dy, dz, true);
          if (hit) out.push(hit);
        }
      } else {
        stack.push(meta0);
        stack.push(-meta1);
      }
    }
  }

  /**
   * Shortest distance along arbitrary ray (dx, dy, dz) in range (0, maxT].
   */
  closestHit(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxT: number,
  ): number {
    if (this.nodeCount === 0) return -1;
    const invX = Math.abs(dx) > 1e-8 ? 1 / dx : 1e12;
    const invY = Math.abs(dy) > 1e-8 ? 1 / dy : 1e12;
    const invZ = Math.abs(dz) > 1e-8 ? 1 / dz : 1e12;

    let best = maxT + 1e-5;
    const stack = [0];
    while (stack.length > 0) {
      const node = stack.pop()!;
      const b = node * 6;
      const t1 = (this.nodeBounds[b] - ox) * invX;
      const t2 = (this.nodeBounds[b + 3] - ox) * invX;
      const t3 = (this.nodeBounds[b + 1] - oy) * invY;
      const t4 = (this.nodeBounds[b + 4] - oy) * invY;
      const t5 = (this.nodeBounds[b + 2] - oz) * invZ;
      const t6 = (this.nodeBounds[b + 5] - oz) * invZ;
      const tmin = Math.max(Math.min(t1, t2), Math.min(t3, t4), Math.min(t5, t6));
      const tmax = Math.min(Math.max(t1, t2), Math.max(t3, t4), Math.max(t5, t6));
      if (tmax < 0 || tmin > tmax || tmin > best) continue;

      const meta0 = this.nodeMeta[node * 2];
      const meta1 = this.nodeMeta[node * 2 + 1];
      if (meta1 > 0) {
        for (let k = meta0; k < meta0 + meta1; k += 1) {
          const hit = this.intersectTriangle(this.triIndices[k], ox, oy, oz, dx, dy, dz, false);
          if (hit && hit.t > 1e-4 && hit.t < best) {
            best = hit.t;
          }
        }
      } else {
        stack.push(meta0);
        stack.push(-meta1);
      }
    }
    return best <= maxT ? best : -1;
  }
}

function fillInteriorAxisIntervals(
  hits: RayHit[],
  axisLen: number,
  markInside: (coord: number) => void,
): void {
  if (hits.length === 0) return;
  hits.sort((a, b) => a.t - b.t);
  const filtered: RayHit[] = [];
  for (let i = 0; i < hits.length; i += 1) {
    const cur = hits[i];
    if (filtered.length > 0) {
      const prev = filtered[filtered.length - 1];
      if (Math.abs(cur.t - prev.t) < 2e-3 && cur.sign === prev.sign) {
        continue;
      }
      if (Math.abs(cur.t - prev.t) < 1e-4 && cur.sign === -prev.sign) {
        filtered.pop();
        continue;
      }
    }
    filtered.push(cur);
  }
  if (filtered.length < 2) return;

  let netWinding = 0;
  for (let i = 0; i < filtered.length; i += 1) netWinding += filtered[i].sign;

  if (netWinding !== 0) {
    // Non-watertight or flipped face along this ray: validate even entry/exit pairs cleanly,
    // or skip an odd broken ray so the other 2 orthogonal axes determine votes safely.
    if (filtered.length % 2 !== 0) return;
    for (let i = 0; i + 1 < filtered.length; i += 2) {
      const start = Math.max(0, Math.min(axisLen, Math.ceil(filtered[i].t - 0.5)));
      const end = Math.max(0, Math.min(axisLen, Math.ceil(filtered[i + 1].t - 0.5)));
      for (let c = start; c < end; c += 1) markInside(c);
    }
    return;
  }

  let winding = 0;
  let prevCoord = 0;
  for (let i = 0; i < filtered.length; i += 1) {
    const nextCoord = Math.max(0, Math.min(axisLen, Math.ceil(filtered[i].t - 0.5)));
    if (winding !== 0) {
      for (let c = prevCoord; c < nextCoord; c += 1) {
        markInside(c);
      }
    }
    winding += filtered[i].sign;
    prevCoord = nextCoord;
  }
}

function pointToTriangleSqDist(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const rx = px - (ax + v * abx);
    const ry = py - (ay + v * aby);
    const rz = pz - (az + v * abz);
    return rx * rx + ry * ry + rz * rz;
  }

  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const rx = px - (ax + w * acx);
    const ry = py - (ay + w * acy);
    const rz = pz - (az + w * acz);
    return rx * rx + ry * ry + rz * rz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const rx = px - (bx + w * (cx - bx));
    const ry = py - (by + w * (cy - by));
    const rz = pz - (bz + w * (cz - bz));
    return rx * rx + ry * ry + rz * rz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const rx = px - (ax + abx * v + acx * w);
  const ry = py - (ay + aby * v + acy * w);
  const rz = pz - (az + abz * v + acz * w);
  return rx * rx + ry * ry + rz * rz;
}

/**
 * Watertight 3D CAD -> Tunnel Grid voxelizer + sub-grid Curved IBB distances.
 * Combines 3-axis signed ray winding votes (leak-proof even on non-manifold STLs)
 * with conservative surface triangle stamping and exact BVH link distance q in (0, 1].
 */
export function voxelizeCadToTunnel(
  positions: Float32Array,
  indices: Uint32Array,
  triCount: number,
  bboxMin: readonly [number, number, number],
  bboxMax: readonly [number, number, number],
  grid: GridSize3D,
  groundMode: GroundMode3D,
  computeIbb: boolean,
): VoxelizedTunnel {
  const t0 = performance.now();
  const { nx, ny, nz } = grid;
  const cellCount = nx * ny * nz;
  const flags = new Uint32Array(cellCount);
  const votes = new Uint8Array(cellCount);
  const surfaceStamp = new Uint8Array(cellCount);

  const bvh = new TriangleBvh(positions, indices, triCount);
  const hits: RayHit[] = [];

  const minX = Math.max(2, Math.floor(bboxMin[0]) - 1);
  const maxX = Math.min(nx - 3, Math.ceil(bboxMax[0]) + 1);
  const minY = Math.max(1, Math.floor(bboxMin[1]) - 1);
  const maxY = Math.min(ny - 2, Math.ceil(bboxMax[1]) + 1);
  const minZ = Math.max(1, Math.floor(bboxMin[2]) - 1);
  const maxZ = Math.min(nz - 2, Math.ceil(bboxMax[2]) + 1);

  // Axis X rays
  for (let z = minZ; z <= maxZ; z += 1) {
    const pz = z + 0.5;
    for (let y = minY; y <= maxY; y += 1) {
      bvh.collectAxisHits(0, 0, y + 0.5, pz, hits);
      fillInteriorAxisIntervals(hits, nx, (x) => {
        if (x >= minX && x <= maxX) votes[x + nx * (y + ny * z)] += 1;
      });
    }
  }

  // Axis Y rays
  for (let z = minZ; z <= maxZ; z += 1) {
    const pz = z + 0.5;
    for (let x = minX; x <= maxX; x += 1) {
      bvh.collectAxisHits(1, x + 0.5, 0, pz, hits);
      fillInteriorAxisIntervals(hits, ny, (y) => {
        if (y >= minY && y <= maxY) votes[x + nx * (y + ny * z)] += 1;
      });
    }
  }

  // Axis Z rays
  for (let y = minY; y <= maxY; y += 1) {
    const py = y + 0.5;
    for (let x = minX; x <= maxX; x += 1) {
      bvh.collectAxisHits(2, x + 0.5, py, 0, hits);
      fillInteriorAxisIntervals(hits, nz, (z) => {
        if (z >= minZ && z <= maxZ) votes[x + nx * (y + ny * z)] += 1;
      });
    }
  }

  // 0.55 cell radius guarantees 6/26-connected closure for thin plates and oblique edges.
  const surfaceRadiusSq = 0.55 * 0.55;
  for (let t = 0; t < triCount; t += 1) {
    const i0 = indices[t * 3 + 0] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;

    const ax = positions[i0];
    const ay = positions[i0 + 1];
    const az = positions[i0 + 2];
    const bx = positions[i1];
    const by = positions[i1 + 1];
    const bz = positions[i1 + 2];
    const cx = positions[i2];
    const cy = positions[i2 + 1];
    const cz = positions[i2 + 2];

    const tx0 = Math.max(minX, Math.floor(Math.min(ax, bx, cx) - 0.6));
    const tx1 = Math.min(maxX, Math.ceil(Math.max(ax, bx, cx) + 0.6));
    const ty0 = Math.max(minY, Math.floor(Math.min(ay, by, cy) - 0.6));
    const ty1 = Math.min(maxY, Math.ceil(Math.max(ay, by, cy) + 0.6));
    const tz0 = Math.max(minZ, Math.floor(Math.min(az, bz, cz) - 0.6));
    const tz1 = Math.min(maxZ, Math.ceil(Math.max(az, bz, cz) + 0.6));

    for (let z = tz0; z <= tz1; z += 1) {
      for (let y = ty0; y <= ty1; y += 1) {
        for (let x = tx0; x <= tx1; x += 1) {
          const idx = x + nx * (y + ny * z);
          if (surfaceStamp[idx]) continue;
          const d2 = pointToTriangleSqDist(
            x + 0.5,
            y + 0.5,
            z + 0.5,
            ax,
            ay,
            az,
            bx,
            by,
            bz,
            cx,
            cy,
            cz,
          );
          if (d2 <= surfaceRadiusSq) {
            surfaceStamp[idx] = 1;
          }
        }
      }
    }
  }

  let touchesBorder =
    bboxMin[0] < 2 ||
    bboxMax[0] > nx - 3 ||
    bboxMax[1] > ny - 2 ||
    bboxMin[2] < 1 ||
    bboxMax[2] > nz - 2 ||
    (groundMode === 'free-air' && bboxMin[1] < 1);

  let solidCount = 0;
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      for (let x = 0; x < nx; x += 1) {
        const idx = x + nx * (y + ny * z);
        const isSolid = votes[idx] >= 2 || surfaceStamp[idx] === 1;
        if (x === 0) {
          if (isSolid) touchesBorder = true;
          flags[idx] = VOXEL_FLAG_INLET;
        } else if (x === nx - 1) {
          if (isSolid) touchesBorder = true;
          flags[idx] = VOXEL_FLAG_OUTLET;
        } else if (y === ny - 1 || z === 0 || z === nz - 1) {
          if (isSolid) touchesBorder = true;
          flags[idx] = VOXEL_FLAG_WALL;
        } else if (y === 0) {
          if (isSolid && groundMode === 'free-air') touchesBorder = true;
          flags[idx] =
            groundMode === 'moving-ground' ? VOXEL_FLAG_MOVING_GROUND : VOXEL_FLAG_WALL;
        } else if (isSolid) {
          if (
            x <= 1 ||
            x >= nx - 2 ||
            y >= ny - 2 ||
            z <= 1 ||
            z >= nz - 2 ||
            (groundMode === 'free-air' && y <= 1)
          ) {
            touchesBorder = true;
          }
          flags[idx] = VOXEL_FLAG_SOLID;
          solidCount += 1;
        }
      }
    }
  }

  // Detect BOUNDARY_FLUID cells + optional Curved IBB q distance packing
  const ibbPacked = new Uint32Array(computeIbb ? 5 * cellCount : 5);
  let boundaryFluidCount = 0;

  const bx0 = Math.max(1, minX - 1);
  const bx1 = Math.min(nx - 2, maxX + 1);
  const by0 = Math.max(1, minY - 1);
  const by1 = Math.min(ny - 2, maxY + 1);
  const bz0 = Math.max(1, minZ - 1);
  const bz1 = Math.min(nz - 2, maxZ + 1);

  for (let z = bz0; z <= bz1; z += 1) {
    for (let y = by0; y <= by1; y += 1) {
      for (let x = bx0; x <= bx1; x += 1) {
        const idx = x + nx * (y + ny * z);
        if ((flags[idx] & VOXEL_FLAG_SOLID) !== 0) continue;

        let hasSolidNbr = false;
        for (let d = 1; d < 19; d += 1) {
          const qx = x + D3Q19_CX[d];
          const qy = y + D3Q19_CY[d];
          const qz = z + D3Q19_CZ[d];
          const nIdx = qx + nx * (qy + ny * qz);
          if ((flags[nIdx] & VOXEL_FLAG_SOLID) !== 0) {
            hasSolidNbr = true;
            if (computeIbb) {
              const cx = D3Q19_CX[d];
              const cy = D3Q19_CY[d];
              const cz = D3Q19_CZ[d];
              const len = Math.hypot(cx, cy, cz);
              const hitDist = bvh.closestHit(
                x + 0.5,
                y + 0.5,
                z + 0.5,
                cx / len,
                cy / len,
                cz / len,
                len * 1.1,
              );
              const qFrac =
                hitDist > 0 ? Math.max(0.05, Math.min(1.0, hitDist / len)) : 0.5;
              const qByte = Math.max(1, Math.min(255, Math.round(qFrac * 255)));
              const word = (d - 1) >> 2;
              const shift = ((d - 1) & 3) * 8;
              ibbPacked[word * cellCount + idx] |= qByte << shift;
            }
          }
        }
        if (hasSolidNbr) {
          flags[idx] |= VOXEL_FLAG_BOUNDARY_FLUID;
          boundaryFluidCount += 1;
        }
      }
    }
  }

  return {
    flags,
    ibbPacked,
    solidCount,
    boundaryFluidCount,
    touchesBorder,
    voxelizeMs: performance.now() - t0,
  };
}
