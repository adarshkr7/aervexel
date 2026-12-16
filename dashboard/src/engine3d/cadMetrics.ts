import * as THREE from 'three';
import type {
  CadMeshData,
  CadOrientationOp,
  CadTransform3D,
  GridSize3D,
  GroundMode3D,
} from '../types/simulation3d';

export interface TransformedCadData {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly centroid: readonly [number, number, number];
  readonly frontalAreaPx: number;
  readonly planformAreaPx: number;
  readonly charLengthPx: number;
  readonly blockagePct: number;
}

const SIL_RES = 160;
const silGrid = new Uint8Array(SIL_RES * SIL_RES);

function rasterizeSilhouetteArea(
  positions: Float32Array,
  indices: Uint32Array,
  triCount: number,
  axisU: 0 | 1 | 2,
  axisV: 0 | 1 | 2,
  minU: number,
  spanU: number,
  minV: number,
  spanV: number,
): number {
  silGrid.fill(0);
  const invU = SIL_RES / Math.max(spanU, 1e-5);
  const invV = SIL_RES / Math.max(spanV, 1e-5);

  for (let t = 0; t < triCount; t += 1) {
    const i0 = indices[t * 3 + 0] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;

    const u0 = (positions[i0 + axisU] - minU) * invU;
    const v0 = (positions[i0 + axisV] - minV) * invV;
    const u1 = (positions[i1 + axisU] - minU) * invU;
    const v1 = (positions[i1 + axisV] - minV) * invV;
    const u2 = (positions[i2 + axisU] - minU) * invU;
    const v2 = (positions[i2 + axisV] - minV) * invV;

    const bx0 = Math.max(0, Math.floor(Math.min(u0, u1, u2)));
    const bx1 = Math.min(SIL_RES - 1, Math.ceil(Math.max(u0, u1, u2)));
    const by0 = Math.max(0, Math.floor(Math.min(v0, v1, v2)));
    const by1 = Math.min(SIL_RES - 1, Math.ceil(Math.max(v0, v1, v2)));

    const area2 = (u1 - u0) * (v2 - v0) - (v1 - v0) * (u2 - u0);
    if (Math.abs(area2) < 1e-6) continue;
    const sign = area2 >= 0 ? 1 : -1;

    for (let py = by0; py <= by1; py += 1) {
      const cy = py + 0.5;
      for (let px = bx0; px <= bx1; px += 1) {
        const cx = px + 0.5;
        const w0 = ((u1 - u0) * (cy - v0) - (v1 - v0) * (cx - u0)) * sign;
        const w1 = ((u2 - u1) * (cy - v1) - (v2 - v1) * (cx - u1)) * sign;
        const w2 = ((u0 - u2) * (cy - v2) - (v0 - v2) * (cx - u2)) * sign;
        if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
          silGrid[py * SIL_RES + px] = 1;
        }
      }
    }
  }

  let covered = 0;
  for (let i = 0; i < silGrid.length; i += 1) {
    covered += silGrid[i];
  }
  return (covered / (SIL_RES * SIL_RES)) * (spanU * spanV);
}

/**
 * Transform unit CAD mesh into tunnel grid space [0..nx, 0..ny, 0..nz] and evaluate
 * exact orthographic Frontal (YZ) and Planform (XZ) projected areas.
 */
export function transformCadToTunnel(
  mesh: CadMeshData,
  transform: CadTransform3D,
  grid: GridSize3D,
  groundMode: GroundMode3D,
): TransformedCadData {
  const scaleCells = Math.max(8, transform.modelScale * grid.ny);

  // Intrinsic aerospace orientation:
  // Pitch (+alpha nose-up) rotates around -Z? Flow moves +X, nose is -X.
  // A positive nose-up AoA lifts leading edge (-X) upward (+Y): Euler Z = -pitchRad!
  const euler = new THREE.Euler(
    THREE.MathUtils.degToRad(transform.rollDeg),
    THREE.MathUtils.degToRad(transform.yawDeg),
    THREE.MathUtils.degToRad(-transform.pitchDeg),
    'YXZ',
  );
  const quat = new THREE.Quaternion().setFromEuler(euler);
  const rotMat = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(quat));
  const m = rotMat.elements;

  const vCount = mesh.vertexCount;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < vCount; i += 1) {
    const px = mesh.positions[i * 3 + 0] * scaleCells;
    const py = mesh.positions[i * 3 + 1] * scaleCells;
    const pz = mesh.positions[i * 3 + 2] * scaleCells;

    const rx = m[0] * px + m[3] * py + m[6] * pz;
    const ry = m[1] * px + m[4] * py + m[7] * pz;
    const rz = m[2] * px + m[5] * py + m[8] * pz;

    positions[i * 3 + 0] = rx;
    positions[i * 3 + 1] = ry;
    positions[i * 3 + 2] = rz;

    const nx = mesh.normals[i * 3 + 0];
    const ny = mesh.normals[i * 3 + 1];
    const nz = mesh.normals[i * 3 + 2];
    const rnx = m[0] * nx + m[3] * ny + m[6] * nz;
    const rny = m[1] * nx + m[4] * ny + m[7] * nz;
    const rnz = m[2] * nx + m[5] * ny + m[8] * nz;
    const len = Math.hypot(rnx, rny, rnz) || 1;
    normals[i * 3 + 0] = rnx / len;
    normals[i * 3 + 1] = rny / len;
    normals[i * 3 + 2] = rnz / len;

    if (rx < minX) minX = rx;
    if (ry < minY) minY = ry;
    if (rz < minZ) minZ = rz;
    if (rx > maxX) maxX = rx;
    if (ry > maxY) maxY = ry;
    if (rz > maxZ) maxZ = rz;
  }

  // Clamp center cleanly into safe tunnel domain [inlet margin .. wake space]
  const rawCenterX = grid.nx * 0.34;
  const cxMin = 10 - minX;
  const cxMax = Math.max(cxMin, grid.nx - 24 - maxX);
  const cx = Math.max(cxMin, Math.min(cxMax, rawCenterX));

  const czMin = 2 - minZ;
  const czMax = Math.max(czMin, grid.nz - 2 - maxZ);
  const cz = Math.max(czMin, Math.min(czMax, grid.nz * 0.5));

  const minSafeFloorY = groundMode === 'moving-ground' ? 1.5 + transform.groundClearance : 4.0;
  const cyLower = groundMode === 'moving-ground' ? Math.max(minSafeFloorY - minY, 2.0 - minY) : 4.0 - minY;
  const cyUpper = Math.max(cyLower, grid.ny - 4.0 - maxY);
  const cy =
    groundMode === 'moving-ground'
      ? Math.min(cyUpper, cyLower)
      : Math.max(cyLower, Math.min(cyUpper, grid.ny * 0.5 + transform.groundClearance * 0.4));

  for (let i = 0; i < vCount; i += 1) {
    positions[i * 3 + 0] += cx;
    positions[i * 3 + 1] += cy;
    positions[i * 3 + 2] += cz;
  }

  // Clipped extents inside the fluid domain [1..nx-2, 1..ny-2, 1..nz-2]
  const gMin: readonly [number, number, number] = [
    Math.max(1, minX + cx),
    Math.max(1, minY + cy),
    Math.max(1, minZ + cz),
  ];
  const gMax: readonly [number, number, number] = [
    Math.min(grid.nx - 2, maxX + cx),
    Math.min(grid.ny - 2, maxY + cy),
    Math.min(grid.nz - 2, maxZ + cz),
  ];
  const spanX = Math.max(gMax[0] - gMin[0], 1e-4);
  const spanY = Math.max(gMax[1] - gMin[1], 1e-4);
  const spanZ = Math.max(gMax[2] - gMin[2], 1e-4);

  const frontalAreaPx = rasterizeSilhouetteArea(
    positions,
    mesh.indices,
    mesh.triangleCount,
    1,
    2,
    gMin[1],
    spanY,
    gMin[2],
    spanZ,
  );
  const planformAreaPx = rasterizeSilhouetteArea(
    positions,
    mesh.indices,
    mesh.triangleCount,
    0,
    2,
    gMin[0],
    spanX,
    gMin[2],
    spanZ,
  );
  const blockagePct = (frontalAreaPx / Math.max(grid.ny * grid.nz, 1)) * 100;
  const unrotatedChord = Math.max((mesh.boundsMax[0] - mesh.boundsMin[0]) * scaleCells, 1);

  return {
    positions,
    normals,
    min: gMin,
    max: gMax,
    centroid: [
      (gMin[0] + gMax[0]) * 0.5,
      (gMin[1] + gMax[1]) * 0.5,
      (gMin[2] + gMax[2]) * 0.5,
    ],
    frontalAreaPx: Math.max(frontalAreaPx, 1),
    planformAreaPx: Math.max(planformAreaPx, 1),
    charLengthPx: unrotatedChord,
    blockagePct,
  };
}

/**
 * Reorients a normalized unit CAD mesh in-place (90° turn or axis mirror) while
 * maintaining outward triangle winding and unit bounding bounds.
 */
export function reorientCadMesh(mesh: CadMeshData, op: CadOrientationOp): CadMeshData {
  const vCount = mesh.vertexCount;
  const triCount = mesh.triangleCount;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const indices = mesh.indices.slice();

  const transformVec = (x: number, y: number, z: number): [number, number, number] => {
    switch (op) {
      case 'turn-left':
        // +90 deg around +Y
        return [z, y, -x];
      case 'turn-right':
        // -90 deg around +Y
        return [-z, y, x];
      case 'turn-up':
        // +90 deg nose-up around -Z (moves -X nose toward +Y)
        return [y, -x, z];
      case 'turn-down':
        // -90 deg nose-down around -Z (moves -X nose toward -Y)
        return [-y, x, z];
      case 'flip-vertical':
        return [x, -y, z];
      case 'flip-horizontal':
        return [-x, y, z];
    }
  };

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < vCount; i += 1) {
    const [tx, ty, tz] = transformVec(
      mesh.positions[i * 3 + 0],
      mesh.positions[i * 3 + 1],
      mesh.positions[i * 3 + 2],
    );
    positions[i * 3 + 0] = tx;
    positions[i * 3 + 1] = ty;
    positions[i * 3 + 2] = tz;

    if (tx < minX) minX = tx;
    if (ty < minY) minY = ty;
    if (tz < minZ) minZ = tz;
    if (tx > maxX) maxX = tx;
    if (ty > maxY) maxY = ty;
    if (tz > maxZ) maxZ = tz;

    const [tnx, tny, tnz] = transformVec(
      mesh.normals[i * 3 + 0],
      mesh.normals[i * 3 + 1],
      mesh.normals[i * 3 + 2],
    );
    const nLen = Math.hypot(tnx, tny, tnz);
    if (nLen > 1e-8 && Number.isFinite(nLen)) {
      normals[i * 3 + 0] = tnx / nLen;
      normals[i * 3 + 1] = tny / nLen;
      normals[i * 3 + 2] = tnz / nLen;
    } else {
      normals[i * 3 + 1] = 1;
    }
  }

  // Reflections reverse handedness (det = -1); swap v1 <-> v2 per triangle so winding remains outward.
  if (op === 'flip-vertical' || op === 'flip-horizontal') {
    let isSequential = indices.length === vCount;
    if (isSequential) {
      for (let i = 0; i < vCount; i += 1) {
        if (indices[i] !== i) {
          isSequential = false;
          break;
        }
      }
    }
    if (isSequential) {
      for (let t = 0; t < triCount; t += 1) {
        const a = (t * 3 + 1) * 3;
        const b = (t * 3 + 2) * 3;
        for (let k = 0; k < 3; k += 1) {
          const tmpPos = positions[a + k];
          positions[a + k] = positions[b + k];
          positions[b + k] = tmpPos;
          const tmpNrm = normals[a + k];
          normals[a + k] = normals[b + k];
          normals[b + k] = tmpNrm;
        }
      }
    } else {
      for (let t = 0; t < triCount; t += 1) {
        const i1 = t * 3 + 1;
        const i2 = t * 3 + 2;
        const tmp = indices[i1];
        indices[i1] = indices[i2];
        indices[i2] = tmp;
      }
    }
  }

  return {
    ...mesh,
    positions,
    normals,
    indices,
    boundsMin: vCount > 0 ? [minX, minY, minZ] : [0, 0, 0],
    boundsMax: vCount > 0 ? [maxX, maxY, maxZ] : [0, 0, 0],
  };
}
