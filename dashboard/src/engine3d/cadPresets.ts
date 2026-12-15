import * as THREE from 'three';
import type { CadMeshData, CadPreset3DId } from '../types/simulation3d';

function fromBufferGeometry(
  id: string,
  name: string,
  presetId: CadPreset3DId,
  geometry: THREE.BufferGeometry,
): CadMeshData {
  if (!geometry.getAttribute('normal')) {
    geometry.computeVertexNormals();
  }
  const nonIndexed = geometry.index ? geometry.toNonIndexed() : geometry;
  nonIndexed.computeBoundingBox();

  const posAttr = nonIndexed.getAttribute('position') as THREE.BufferAttribute;
  const normAttr = nonIndexed.getAttribute('normal') as THREE.BufferAttribute;
  const box = nonIndexed.boundingBox ?? new THREE.Box3();
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  const maxSpan = Math.max(size.x, size.y, size.z, 1e-6);

  const vertCount = posAttr.count;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const indices = new Uint32Array(vertCount);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < vertCount; i += 1) {
    const x = (posAttr.getX(i) - center.x) / maxSpan;
    const y = (posAttr.getY(i) - center.y) / maxSpan;
    const z = (posAttr.getZ(i) - center.z) / maxSpan;
    positions[i * 3 + 0] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;

    const nx = normAttr.getX(i);
    const ny = normAttr.getY(i);
    const nz = normAttr.getZ(i);
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-8 && Number.isFinite(nLen)) {
      normals[i * 3 + 0] = nx / nLen;
      normals[i * 3 + 1] = ny / nLen;
      normals[i * 3 + 2] = nz / nLen;
    } else {
      normals[i * 3 + 1] = 1;
    }
    indices[i] = i;

    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  if (nonIndexed !== geometry) nonIndexed.dispose();
  geometry.dispose();

  return {
    id,
    name,
    presetId,
    positions,
    normals,
    indices,
    triangleCount: Math.floor(vertCount / 3),
    vertexCount: vertCount,
    boundsMin: [minX, minY, minZ],
    boundsMax: [maxX, maxY, maxZ],
  };
}

function buildWatertightExtrudedBody(
  profileXY: readonly [number, number][],
  halfSpanZ: number,
  spanSegments = 16,
  invertWinding = false,
): THREE.BufferGeometry {
  const n = profileXY.length;
  const verts: number[] = [];
  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
  ) => {
    if (invertWinding) {
      verts.push(ax, ay, az, cx, cy, cz, bx, by, bz);
    } else {
      verts.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    }
  };

  // Extruded side skin subdivided along span Z so Surface C_p sampling resolves spanwise pressure drops.
  for (let s = 0; s < spanSegments; s += 1) {
    const z0 = -halfSpanZ + (2 * halfSpanZ * s) / spanSegments;
    const z1 = -halfSpanZ + (2 * halfSpanZ * (s + 1)) / spanSegments;
    for (let i = 0; i < n; i += 1) {
      const [x0, y0] = profileXY[i];
      const [x1, y1] = profileXY[(i + 1) % n];
      pushTri(x0, y0, z0, x1, y1, z0, x1, y1, z1);
      pushTri(x0, y0, z0, x1, y1, z1, x0, y0, z1);
    }
  }

  // Watertight endcaps at z = -halfSpanZ and z = +halfSpanZ via centroid fan.
  let cxMid = 0;
  let cyMid = 0;
  for (let i = 0; i < n; i += 1) {
    cxMid += profileXY[i][0];
    cyMid += profileXY[i][1];
  }
  cxMid /= n;
  cyMid /= n;
  for (let i = 0; i < n; i += 1) {
    const [x0, y0] = profileXY[i];
    const [x1, y1] = profileXY[(i + 1) % n];
    // Front (+Z) cap
    pushTri(cxMid, cyMid, halfSpanZ, x0, y0, halfSpanZ, x1, y1, halfSpanZ);
    // Back (-Z) cap
    pushTri(cxMid, cyMid, -halfSpanZ, x1, y1, -halfSpanZ, x0, y0, -halfSpanZ);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  return geom;
}

function buildAhmedMesh(slantDeg: 25 | 35): CadMeshData {
  // Standard Ahmed body (L=1.044, W=0.389, H=0.288): flow goes +X, nose at -X, slant at +X.
  const L = 1.044;
  const H = 0.288;
  const W = 0.389;
  const noseRadius = 0.085;
  const slantRun = 0.222;
  const slantRad = (slantDeg * Math.PI) / 180;
  const slantDrop = Math.min(H * 0.72, slantRun * Math.tan(slantRad));

  // Build CCW contour in XY plane (flow +X, up +Y)
  const pts: [number, number][] = [];
  const xStart = -L * 0.5;
  const xEnd = L * 0.5;
  const yBot = -H * 0.5;
  const yTop = H * 0.5;

  // Flat underbody from nose-lower curve to rear bottom corner
  pts.push([xStart + noseRadius, yBot]);
  pts.push([xEnd, yBot]);
  // Rear vertical transom up to slant lip
  pts.push([xEnd, yTop - slantDrop]);
  // Rear slant ramp up to roof trailing break
  const slantSteps = 8;
  for (let i = 1; i <= slantSteps; i += 1) {
    const t = i / slantSteps;
    pts.push([xEnd - slantRun * t, yTop - slantDrop + slantDrop * t]);
  }
  // Flat roof toward nose-upper tangent (subdivided for smooth Cp)
  const roofSteps = 12;
  const xRoofEnd = xStart + noseRadius;
  const xRoofStart = xEnd - slantRun;
  for (let i = 1; i <= roofSteps; i += 1) {
    const t = i / roofSteps;
    pts.push([xRoofStart + (xRoofEnd - xRoofStart) * t, yTop]);
  }
  // Rounded upper front chamfer
  const arcSteps = 8;
  for (let i = 1; i < arcSteps; i += 1) {
    const theta = Math.PI * 0.5 + (Math.PI * 0.5 * i) / arcSteps;
    pts.push([xStart + noseRadius + noseRadius * Math.cos(theta), yTop - noseRadius + noseRadius * Math.sin(theta)]);
  }
  // Front vertical lower face + lower chin radius
  pts.push([xStart, yBot + noseRadius]);
  for (let i = 1; i < arcSteps; i += 1) {
    const theta = Math.PI + (Math.PI * 0.5 * i) / arcSteps;
    pts.push([xStart + noseRadius + noseRadius * Math.cos(theta), yBot + noseRadius + noseRadius * Math.sin(theta)]);
  }

  const geom = buildWatertightExtrudedBody(pts, W * 0.5, 16, false);
  return fromBufferGeometry(`ahmed-${slantDeg}`, `Ahmed Body (${slantDeg}°)`, `ahmed-${slantDeg}`, geom);
}

function buildNaca0012WingMesh(): CadMeshData {
  // Finite NACA 0012 wing: chord c = 0.24, span b = 1.0 (AR ~ 4.17), leading edge at -X, trailing at +X.
  const chord = 0.24;
  const halfSpan = 0.5;
  const thickness = 0.12;
  const nHalf = 28;
  const pts: [number, number][] = [];

  // Trailing edge lower -> leading edge -> trailing edge upper (CCW in XY plane)
  for (let i = nHalf; i >= 0; i -= 1) {
    const beta = (Math.PI * i) / nHalf;
    const xc = 0.5 * (1 - Math.cos(beta));
    const yt =
      5 *
      thickness *
      (0.2969 * Math.sqrt(xc) - 0.126 * xc - 0.3516 * xc * xc + 0.2843 * xc ** 3 - 0.1036 * xc ** 4);
    pts.push([(xc - 0.5) * chord, -yt * chord]);
  }
  for (let i = 1; i < nHalf; i += 1) {
    const beta = (Math.PI * i) / nHalf;
    const xc = 0.5 * (1 - Math.cos(beta));
    const yt =
      5 *
      thickness *
      (0.2969 * Math.sqrt(xc) - 0.126 * xc - 0.3516 * xc * xc + 0.2843 * xc ** 3 - 0.1036 * xc ** 4);
    pts.push([(xc - 0.5) * chord, yt * chord]);
  }

  const geom = buildWatertightExtrudedBody(pts, halfSpan, 24, true);
  return fromBufferGeometry('naca0012-wing', 'Finite NACA 0012 Wing (AR 4.2)', 'naca0012-wing', geom);
}

export function createBuiltInCadMesh(presetId: CadPreset3DId): CadMeshData {
  if (presetId === 'sphere') {
    const geom = new THREE.SphereGeometry(0.5, 40, 28);
    return fromBufferGeometry('sphere', 'Canonical Sphere', 'sphere', geom);
  }
  if (presetId === 'ahmed-25') {
    return buildAhmedMesh(25);
  }
  if (presetId === 'ahmed-35') {
    return buildAhmedMesh(35);
  }
  if (presetId === 'naca0012-wing') {
    return buildNaca0012WingMesh();
  }
  const cube = new THREE.BoxGeometry(1, 1, 1, 10, 10, 10);
  return fromBufferGeometry('bluff-cube', 'Bluff Cube', 'bluff-cube', cube);
}
