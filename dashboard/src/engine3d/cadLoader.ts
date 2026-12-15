import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import type { CadMeshData } from '../types/simulation3d';

interface OcctMesh {
  readonly attributes: {
    readonly position: { readonly array: readonly number[] };
    readonly normal?: { readonly array: readonly number[] };
  };
  readonly index?: { readonly array: readonly number[] };
}

interface OcctResult {
  readonly success: boolean;
  readonly meshes: readonly OcctMesh[];
}

type OcctInitFn = (opts?: { locateFile?: (file: string) => string }) => Promise<{
  ReadStepFile(buffer: Uint8Array, params: unknown): OcctResult;
}>;

let occtRuntimePromise: Promise<{
  ReadStepFile(buffer: Uint8Array, params: unknown): OcctResult;
}> | null = null;

async function getOcctRuntime() {
  if (occtRuntimePromise) return occtRuntimePromise;
  occtRuntimePromise = (async () => {
    const globalObj = window as unknown as { occtimportjs?: OcctInitFn };
    if (typeof globalObj.occtimportjs !== 'function') {
      await new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/wasm/occt-import-js.js';
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('Failed to load /wasm/occt-import-js.js'));
        document.head.appendChild(script);
      });
    }
    const initFn = globalObj.occtimportjs;
    if (typeof initFn !== 'function') {
      throw new Error('occt-import-js runtime did not initialize.');
    }
    return initFn({
      locateFile: (file: string) => `/wasm/${file}`,
    });
  })().catch((err) => {
    occtRuntimePromise = null;
    throw err;
  });
  return occtRuntimePromise;
}

function finalizeGeometries(
  id: string,
  name: string,
  geometries: THREE.BufferGeometry[],
): CadMeshData {
  if (geometries.length === 0) {
    throw new Error(`No drawable triangle meshes found inside "${name}".`);
  }

  let totalVerts = 0;
  const nonIndexedParts: THREE.BufferGeometry[] = [];
  for (const geom of geometries) {
    if (!geom.getAttribute('normal')) {
      geom.computeVertexNormals();
    }
    const flat = geom.index ? geom.toNonIndexed() : geom;
    const pos = flat.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!pos || pos.count < 3) {
      if (flat !== geom) flat.dispose();
      geom.dispose();
      continue;
    }
    totalVerts += pos.count;
    nonIndexedParts.push(flat);
    if (flat !== geom) geom.dispose();
  }

  if (totalVerts < 3) {
    for (const p of nonIndexedParts) p.dispose();
    throw new Error(`Mesh "${name}" contained zero valid triangles.`);
  }

  const rawPos = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const indices = new Uint32Array(totalVerts);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  let cursor = 0;
  for (const part of nonIndexedParts) {
    const pos = part.getAttribute('position') as THREE.BufferAttribute;
    const norm = part.getAttribute('normal') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        for (const p of nonIndexedParts) p.dispose();
        throw new Error(`Mesh "${name}" contains non-finite vertex coordinates.`);
      }
      rawPos[cursor * 3 + 0] = x;
      rawPos[cursor * 3 + 1] = y;
      rawPos[cursor * 3 + 2] = z;
      if (norm) {
        const nx = norm.getX(i);
        const ny = norm.getY(i);
        const nz = norm.getZ(i);
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > 1e-8 && Number.isFinite(nLen)) {
          normals[cursor * 3 + 0] = nx / nLen;
          normals[cursor * 3 + 1] = ny / nLen;
          normals[cursor * 3 + 2] = nz / nLen;
        } else {
          normals[cursor * 3 + 1] = 1;
        }
      } else {
        normals[cursor * 3 + 1] = 1;
      }
      indices[cursor] = cursor;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
      cursor += 1;
    }
    part.dispose();
  }

  const cx = 0.5 * (minX + maxX);
  const cy = 0.5 * (minY + maxY);
  const cz = 0.5 * (minZ + maxZ);
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-6);

  const positions = new Float32Array(totalVerts * 3);
  let nMinX = Infinity;
  let nMinY = Infinity;
  let nMinZ = Infinity;
  let nMaxX = -Infinity;
  let nMaxY = -Infinity;
  let nMaxZ = -Infinity;

  for (let i = 0; i < totalVerts; i += 1) {
    const x = (rawPos[i * 3 + 0] - cx) / span;
    const y = (rawPos[i * 3 + 1] - cy) / span;
    const z = (rawPos[i * 3 + 2] - cz) / span;
    positions[i * 3 + 0] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    if (x < nMinX) nMinX = x;
    if (y < nMinY) nMinY = y;
    if (z < nMinZ) nMinZ = z;
    if (x > nMaxX) nMaxX = x;
    if (y > nMaxY) nMaxY = y;
    if (z > nMaxZ) nMaxZ = z;
  }

  return {
    id,
    name,
    presetId: null,
    positions,
    normals,
    indices,
    triangleCount: Math.floor(totalVerts / 3),
    vertexCount: totalVerts,
    boundsMin: [nMinX, nMinY, nMinZ],
    boundsMax: [nMaxX, nMaxY, nMaxZ],
  };
}

function collectObjectMeshes(root: THREE.Object3D): THREE.BufferGeometry[] {
  root.updateMatrixWorld(true);
  const geoms: THREE.BufferGeometry[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BufferGeometry) {
      const cloned = obj.geometry.clone();
      cloned.applyMatrix4(obj.matrixWorld);
      if (obj.matrixWorld.determinant() < 0 && cloned.index === null) {
        // Flip triangle winding on negative-scale world transforms before normal calculation
        const pos = cloned.getAttribute('position') as THREE.BufferAttribute | undefined;
        if (pos) {
          for (let i = 0; i + 2 < pos.count; i += 3) {
            const x1 = pos.getX(i + 1);
            const y1 = pos.getY(i + 1);
            const z1 = pos.getZ(i + 1);
            pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
            pos.setXYZ(i + 2, x1, y1, z1);
          }
          pos.needsUpdate = true;
        }
      }
      geoms.push(cloned);
      obj.geometry.dispose();
    }
  });
  return geoms;
}

export async function loadCadFile(file: File): Promise<CadMeshData> {
  const lower = file.name.toLowerCase();
  const baseName = file.name.replace(/\.(stl|obj|glb|gltf|step|stp)$/i, '');
  const id = `cad-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  if (lower.endsWith('.stl')) {
    const buf = await file.arrayBuffer();
    const geom = new STLLoader().parse(buf);
    return finalizeGeometries(id, baseName, [geom]);
  }

  if (lower.endsWith('.obj')) {
    const text = await file.text();
    const group = new OBJLoader().parse(text);
    return finalizeGeometries(id, baseName, collectObjectMeshes(group));
  }

  if (lower.endsWith('.glb') || lower.endsWith('.gltf')) {
    const buf = await file.arrayBuffer();
    const loader = new GLTFLoader();
    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      loader.parse(buf, '', resolve, reject);
    });
    return finalizeGeometries(id, baseName, collectObjectMeshes(gltf.scene));
  }

  if (lower.endsWith('.step') || lower.endsWith('.stp')) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const occt = await getOcctRuntime();
    const res = occt.ReadStepFile(buf, null);
    if (!res.success || res.meshes.length === 0) {
      throw new Error(`OpenCASCADE WASM could not tessellate "${file.name}".`);
    }
    const geoms: THREE.BufferGeometry[] = [];
    for (const m of res.meshes) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(m.attributes.position.array, 3));
      if (m.attributes.normal) {
        g.setAttribute('normal', new THREE.Float32BufferAttribute(m.attributes.normal.array, 3));
      }
      if (m.index) {
        g.setIndex(Array.from(m.index.array));
      }
      geoms.push(g);
    }
    return finalizeGeometries(id, baseName, geoms);
  }

  throw new Error(
    `Unsupported CAD format "${file.name}". Supported: .stl, .obj, .glb, .gltf, .step, .stp.`,
  );
}
