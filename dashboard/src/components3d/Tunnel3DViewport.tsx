import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type {
  CadMeshData,
  CadTransform3D,
  CutPlaneData,
  GridSize3D,
  GroundMode3D,
  VisFields3D,
  VisOverlay3D,
} from '../types/simulation3d';
import { transformCadToTunnel } from '../engine3d/cadMetrics';
import { Icon } from '../components/Icons';
import type { StatusInfo } from '../components/TopBar';

function sampleColormap(t: number, mode: 'cp' | 'speed' | 'vorticity'): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  if (mode === 'cp') {
    // Blue (-1) -> Cyan (-0.3) -> Slate (0) -> Amber (+0.5) -> Rose (+1)
    if (c < 0.3) {
      const u = c / 0.3;
      return [0.11 + 0.18 * u, 0.42 + 0.51 * u, 0.98];
    }
    if (c < 0.5) {
      const u = (c - 0.3) / 0.2;
      return [0.29 + 0.08 * u, 0.93 - 0.55 * u, 0.98 - 0.52 * u];
    }
    if (c < 0.78) {
      const u = (c - 0.5) / 0.28;
      return [0.37 + 0.63 * u, 0.38 + 0.24 * u, 0.46 - 0.24 * u];
    }
    const u = (c - 0.78) / 0.22;
    return [1.0, 0.62 - 0.38 * u, 0.22 + 0.2 * u];
  }
  if (mode === 'vorticity') {
    // Transparent black-blue -> Electric cyan -> Warm amber -> Magenta
    if (c < 0.35) {
      const u = c / 0.35;
      return [0.05 + 0.1 * u, 0.12 + 0.65 * u, 0.22 + 0.72 * u];
    }
    if (c < 0.7) {
      const u = (c - 0.35) / 0.35;
      return [0.15 + 0.85 * u, 0.77 - 0.15 * u, 0.94 - 0.7 * u];
    }
    const u = (c - 0.7) / 0.3;
    return [1.0, 0.62 - 0.24 * u, 0.24 + 0.36 * u];
  }
  // Speed |u|/u0: Deep Navy -> Teal/Cyan -> White-Lime -> Amber peak
  if (c < 0.4) {
    const u = c / 0.4;
    return [0.05 + 0.08 * u, 0.08 + 0.32 * u, 0.16 + 0.38 * u];
  }
  if (c < 0.75) {
    const u = (c - 0.4) / 0.35;
    return [0.13 + 0.2 * u, 0.4 + 0.53 * u, 0.54 + 0.39 * u];
  }
  const u = (c - 0.75) / 0.25;
  return [0.33 + 0.65 * u, 0.93 - 0.2 * u, 0.93 - 0.65 * u];
}

/** Allocates lazily-increased dynamic vertex arrays; never re-allocates per frame. */
const VERTEX_GROWTH_STEP = 1 << 15;

/**
 * Writes a fixed-length attribute, reusing the existing buffer when the vertex
 * count already matches. Used for geometry that keeps a constant vertex count
 * but changes position (CAD transforms), where a fresh `BufferAttribute` per
 * update would leave the old GL buffer behind.
 */
function writeFixedAttribute(
  geometry: THREE.BufferGeometry,
  name: 'position' | 'normal' | 'color',
  data: Float32Array,
): void {
  const existing = geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
  if (existing && existing.array.length === data.length) {
    (existing.array as Float32Array).set(data);
    existing.needsUpdate = true;
    return;
  }
  const attr = new THREE.BufferAttribute(data.slice(), 3);
  attr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute(name, attr);
}

function writeVertexData(
  geometry: THREE.BufferGeometry,
  positions: Float32Array,
  colors: Float32Array,
  usedFloats: number,
): void {
  const target = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  const colorTarget = geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!target || !colorTarget || target.array.length < usedFloats || colorTarget.array.length < usedFloats) {
    let capacity =
      Math.max(VERTEX_GROWTH_STEP, Math.ceil(usedFloats / VERTEX_GROWTH_STEP) * VERTEX_GROWTH_STEP);
    // Keep capacity a whole number of vertices so `count` stays an integer.
    capacity += (3 - (capacity % 3)) % 3;
    const positionAttr = new THREE.BufferAttribute(new Float32Array(capacity), 3);
    positionAttr.setUsage(THREE.DynamicDrawUsage);
    const colorAttr = new THREE.BufferAttribute(new Float32Array(capacity), 3);
    colorAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', positionAttr);
    geometry.setAttribute('color', colorAttr);
  }

  const positionAttr = geometry.getAttribute('position') as THREE.BufferAttribute;
  const colorAttr = geometry.getAttribute('color') as THREE.BufferAttribute;
  (positionAttr.array as Float32Array).set(positions.subarray(0, usedFloats));
  (colorAttr.array as Float32Array).set(colors.subarray(0, usedFloats));
  positionAttr.needsUpdate = true;
  colorAttr.needsUpdate = true;
  geometry.setDrawRange(0, Math.floor(usedFloats / 3));
  // A per-frame bounding-sphere rebuild is O(vertices); these overlays are
  // always in (or around) the view, so one generous static sphere is enough.
  if (!geometry.boundingSphere || geometry.boundingSphere.radius < 1e5) {
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e6);
  }
}

function updateSliceTexture(
  plane: CutPlaneData,
  mode: 'speed' | 'vorticity' | 'cp',
  existingTex: THREE.DataTexture | null,
): THREE.DataTexture {
  const { width, height, values } = plane;
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const val = values[i];
    if (val < -500) {
      rgba[i * 4 + 3] = 0;
      continue;
    }
    const norm =
      mode === 'cp'
        ? (val + 1.0) / 2.0
        : mode === 'vorticity'
          ? Math.min(1, val / 0.22)
          : Math.min(1, val / 1.45);
    const [r, g, b] = sampleColormap(norm, mode);
    rgba[i * 4 + 0] = Math.round(r * 255);
    rgba[i * 4 + 1] = Math.round(g * 255);
    rgba[i * 4 + 2] = Math.round(b * 255);
    if (mode === 'vorticity') {
      rgba[i * 4 + 3] = Math.round(Math.min(1, Math.pow(Math.max(norm, 0), 0.65) * 1.35) * 225);
    } else if (mode === 'cp') {
      const mag = Math.min(1, Math.abs(val) / 0.65);
      rgba[i * 4 + 3] = Math.round((0.22 + 0.62 * mag) * 255);
    } else {
      const dev = Math.min(1, Math.abs(val - 1.0) / 0.45);
      rgba[i * 4 + 3] = Math.round((0.28 + 0.54 * dev) * 255);
    }
  }
  if (
    existingTex &&
    existingTex.image &&
    (existingTex.image as { width: number }).width === width &&
    (existingTex.image as { height: number }).height === height
  ) {
    const imgData = existingTex.image as { data: Uint8Array };
    imgData.data.set(rgba);
    existingTex.needsUpdate = true;
    return existingTex;
  }
  existingTex?.dispose();
  const tex = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function createWakeSpriteTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.4, 'rgba(255,255,255,0.65)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export function Tunnel3DViewport({
  grid,
  mesh,
  transform,
  groundMode,
  visOverlays,
  visFields,
  blockagePct,
  status,
  cdValue,
  clValue,
  onDropCadFile,
  isFullscreen,
  onToggleFullscreen,
  canvasRefOut,
}: {
  readonly grid: GridSize3D;
  readonly mesh: CadMeshData;
  readonly transform: CadTransform3D;
  readonly groundMode: GroundMode3D;
  readonly visOverlays: VisOverlay3D;
  readonly visFields: VisFields3D;
  readonly blockagePct: number;
  readonly status?: StatusInfo;
  readonly cdValue?: string;
  readonly clValue?: string;
  readonly onDropCadFile: (file: File) => void;
  readonly isFullscreen: boolean;
  readonly onToggleFullscreen: () => void;
  readonly canvasRefOut?: { current: HTMLCanvasElement | null };
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneObjsRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    cadMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    bboxHelper: THREE.LineSegments;
    tunnelWire: THREE.LineSegments;
    floorGrid: THREE.GridHelper;
    windArrows: THREE.Group;
    sliceMeshXY: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
    sliceMeshXZ: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
    sliceMeshYZ: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
    texXY: THREE.DataTexture | null;
    texXZ: THREE.DataTexture | null;
    texYZ: THREE.DataTexture | null;
    streamLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
    streamHeads: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
    qPoints: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  } | null>(null);
  const [draggingOver, setDraggingOver] = useState(false);

  const setCameraPreset = (view: 'iso' | 'side' | 'front' | 'top') => {
    const objs = sceneObjsRef.current;
    if (!objs) return;
    const { camera, controls } = objs;
    const tx = -grid.nx * 0.16;
    controls.target.set(tx, 0, 0);
    const dist = Math.max(grid.nx, grid.ny, grid.nz) * 0.92;
    if (view === 'iso') {
      camera.position.set(tx + dist * 0.55, grid.ny * 0.45, dist * 0.65);
    } else if (view === 'side') {
      camera.position.set(tx, 0, dist * 0.85);
    } else if (view === 'front') {
      camera.position.set(tx - dist * 0.85, grid.ny * 0.08, 0);
    } else {
      camera.position.set(tx, dist * 0.9, 0.01);
    }
    controls.update();
  };

  // Mount Three.js scene cleanly once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x0b1f4d, 1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.className = 'block h-full w-full outline-none';
    renderer.domElement.setAttribute('aria-label', 'Aervexel 3D CAD Wind Tunnel viewport');
    container.appendChild(renderer.domElement);
    if (canvasRefOut) canvasRefOut.current = renderer.domElement;

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x0b1f4d, 0.0022);

    const camera = new THREE.PerspectiveCamera(44, 16 / 9, 0.5, 1200);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxDistance = 420;
    controls.minDistance = 12;

    // Crisp 3-point studio lighting so metallic/Cp CAD geometry pops
    scene.add(new THREE.AmbientLight(0xcbd5e1, 0.85));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
    keyLight.position.set(-45, 85, 65);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x3b82f6, 0.55);
    rimLight.position.set(70, -25, -60);
    scene.add(rimLight);

    const cadGeom = new THREE.BufferGeometry();
    const cadMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.18,
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    const cadMesh = new THREE.Mesh(cadGeom, cadMat);
    scene.add(cadMesh);

    const bboxHelper = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.25 }),
    );
    scene.add(bboxHelper);

    const tunnelWire = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ color: 0x26344d, transparent: true, opacity: 0.75 }),
    );
    scene.add(tunnelWire);

    const floorGrid = new THREE.GridHelper(128, 16, 0x26344d, 0x1b2538);
    scene.add(floorGrid);

    const windArrows = new THREE.Group();
    for (const dy of [-0.25, 0.25]) {
      for (const dz of [-0.25, 0.25]) {
        const arrow = new THREE.ArrowHelper(
          new THREE.Vector3(1, 0, 0),
          new THREE.Vector3(0, dy, dz),
          10,
          0x3b82f6,
          2.6,
          1.4,
        );
        windArrows.add(arrow);
      }
    }
    scene.add(windArrows);

    const sliceMeshXY = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    const sliceMeshXZ = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    const sliceMeshYZ = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    sliceMeshXZ.rotation.x = Math.PI / 2;
    sliceMeshYZ.rotation.y = -Math.PI / 2;
    sliceMeshXY.renderOrder = 1;
    sliceMeshXZ.renderOrder = 1;
    sliceMeshYZ.renderOrder = 1;
    scene.add(sliceMeshXY, sliceMeshXZ, sliceMeshYZ);

    const streamGeom = new THREE.BufferGeometry();
    const streamMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.42,
      blending: THREE.NormalBlending,
      depthWrite: false,
    });
    const streamLines = new THREE.LineSegments(streamGeom, streamMat);
    streamLines.renderOrder = 2;
    scene.add(streamLines);

    const spriteTex = createWakeSpriteTexture();
    const streamHeadGeom = new THREE.BufferGeometry();
    const streamHeadMat = new THREE.PointsMaterial({
      size: 1.45,
      map: spriteTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const streamHeads = new THREE.Points(streamHeadGeom, streamHeadMat);
    streamHeads.renderOrder = 3;
    scene.add(streamHeads);

    const qGeom = new THREE.BufferGeometry();
    const qMat = new THREE.PointsMaterial({
      size: 1.7,
      map: spriteTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const qPoints = new THREE.Points(qGeom, qMat);
    qPoints.renderOrder = 3;
    scene.add(qPoints);

    sceneObjsRef.current = {
      renderer,
      scene,
      camera,
      controls,
      cadMesh,
      bboxHelper,
      tunnelWire,
      floorGrid,
      windArrows,
      sliceMeshXY,
      sliceMeshXZ,
      sliceMeshYZ,
      texXY: null,
      texXZ: null,
      texYZ: null,
      streamLines,
      streamHeads,
      qPoints,
    };

    const resize = () => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w <= 0 || h <= 0) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    let raf = 0;
    const renderLoop = () => {
      controls.update();
      renderer.render(scene, camera);
      raf = requestAnimationFrame(renderLoop);
    };
    raf = requestAnimationFrame(renderLoop);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      cadGeom.dispose();
      cadMat.dispose();
      bboxHelper.geometry.dispose();
      (bboxHelper.material as THREE.Material).dispose();
      tunnelWire.geometry.dispose();
      (tunnelWire.material as THREE.Material).dispose();
      floorGrid.geometry.dispose();
      const fgMats = Array.isArray(floorGrid.material) ? floorGrid.material : [floorGrid.material];
      fgMats.forEach((m) => m.dispose());
      windArrows.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
        const mat = (obj as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
      sliceMeshXY.geometry.dispose();
      sliceMeshXY.material.dispose();
      sliceMeshXZ.geometry.dispose();
      sliceMeshXZ.material.dispose();
      sliceMeshYZ.geometry.dispose();
      sliceMeshYZ.material.dispose();
      spriteTex.dispose();
      streamGeom.dispose();
      streamMat.dispose();
      streamHeadGeom.dispose();
      streamHeadMat.dispose();
      qGeom.dispose();
      qMat.dispose();
      sceneObjsRef.current?.texXY?.dispose();
      sceneObjsRef.current?.texXZ?.dispose();
      sceneObjsRef.current?.texYZ?.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      if (canvasRefOut) canvasRefOut.current = null;
      sceneObjsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update tunnel scale, floor grid, camera target, & wind arrows when grid or groundMode updates
  useEffect(() => {
    const objs = sceneObjsRef.current;
    if (!objs) return;
    objs.tunnelWire.scale.set(grid.nx, grid.ny, grid.nz);

    const floorMats = objs.floorGrid.material as THREE.Material | THREE.Material[];
    const color = groundMode === 'moving-ground' ? 0x3b82f6 : 0x26344d;
    if (Array.isArray(floorMats)) {
      floorMats.forEach((m) => (m as THREE.LineBasicMaterial).color.setHex(color));
    } else {
      (floorMats as THREE.LineBasicMaterial).color.setHex(color);
    }
    objs.floorGrid.scale.set(grid.nx / 128, 1, grid.nz / 128);
    objs.floorGrid.position.set(0, -grid.ny * 0.5 + 0.05, 0);

    objs.windArrows.children.forEach((child, idx) => {
      const ySign = idx < 2 ? -1 : 1;
      const zSign = idx % 2 === 0 ? -1 : 1;
      child.position.set(-grid.nx * 0.5 + 2, ySign * grid.ny * 0.25, zSign * grid.nz * 0.25);
    });

    setCameraPreset('iso');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grid.nx, grid.ny, grid.nz]);

  useEffect(() => {
    const objs = sceneObjsRef.current;
    if (!objs) return;
    const floorMats = objs.floorGrid.material as THREE.Material | THREE.Material[];
    const color = groundMode === 'moving-ground' ? 0x3b82f6 : 0x26344d;
    if (Array.isArray(floorMats)) {
      floorMats.forEach((m) => (m as THREE.LineBasicMaterial).color.setHex(color));
    } else {
      (floorMats as THREE.LineBasicMaterial).color.setHex(color);
    }
  }, [groundMode]);

  // Update transformed CAD geometry + Surface C_p vertex colors
  useEffect(() => {
    const objs = sceneObjsRef.current;
    if (!objs) return;

    const tx = transformCadToTunnel(mesh, transform, grid, groundMode);
    const vCount = mesh.vertexCount;
    const worldPos = new Float32Array(vCount * 3);
    const colors = new Float32Array(vCount * 3);

    const hx = grid.nx * 0.5;
    const hy = grid.ny * 0.5;
    const hz = grid.nz * 0.5;
    const cpArr = visOverlays.surfaceCp ? visFields.vertexCp : null;

    for (let i = 0; i < vCount; i += 1) {
      worldPos[i * 3 + 0] = tx.positions[i * 3 + 0] - hx;
      worldPos[i * 3 + 1] = tx.positions[i * 3 + 1] - hy;
      worldPos[i * 3 + 2] = tx.positions[i * 3 + 2] - hz;

      if (cpArr && cpArr.length === vCount) {
        const norm = (cpArr[i] + 1.0) / 2.0;
        const [r, g, b] = sampleColormap(norm, 'cp');
        colors[i * 3 + 0] = r;
        colors[i * 3 + 1] = g;
        colors[i * 3 + 2] = b;
      } else {
        colors[i * 3 + 0] = 0.64;
        colors[i * 3 + 1] = 0.69;
        colors[i * 3 + 2] = 0.76;
      }
    }

    const geom = objs.cadMesh.geometry;
    // Vertex count is fixed for a given mesh, so reuse the buffers across
    // transforms (a drag fires dozens of these) instead of reallocating.
    writeFixedAttribute(geom, 'position', worldPos);
    writeFixedAttribute(geom, 'normal', tx.normals);
    writeFixedAttribute(geom, 'color', colors);
    geom.computeBoundingSphere();

    const sx = Math.max(tx.max[0] - tx.min[0], 0.5);
    const sy = Math.max(tx.max[1] - tx.min[1], 0.5);
    const sz = Math.max(tx.max[2] - tx.min[2], 0.5);
    objs.bboxHelper.scale.set(sx, sy, sz);
    objs.bboxHelper.position.set(
      0.5 * (tx.min[0] + tx.max[0]) - hx,
      0.5 * (tx.min[1] + tx.max[1]) - hy,
      0.5 * (tx.min[2] + tx.max[2]) - hz,
    );
  }, [mesh, transform, grid, groundMode, visOverlays.surfaceCp, visFields.vertexCp]);

  // Update Cut Planes, GPU Streamlines, & Q-Criterion Wake
  useEffect(() => {
    const objs = sceneObjsRef.current;
    if (!objs) return;
    const hx = grid.nx * 0.5;
    const hy = grid.ny * 0.5;
    const hz = grid.nz * 0.5;

    // XY plane (normal Z)
    objs.sliceMeshXY.visible = visOverlays.sliceXY && visFields.sliceXY !== null;
    if (visOverlays.sliceXY && visFields.sliceXY) {
      objs.texXY = updateSliceTexture(visFields.sliceXY, visOverlays.sliceField, objs.texXY);
      objs.sliceMeshXY.material.map = objs.texXY;
      objs.sliceMeshXY.material.needsUpdate = true;
      objs.sliceMeshXY.scale.set(grid.nx, grid.ny, 1);
      objs.sliceMeshXY.position.set(0, 0, (visOverlays.sliceZNorm - 0.5) * grid.nz);
    }

    // XZ plane (normal Y)
    objs.sliceMeshXZ.visible = visOverlays.sliceXZ && visFields.sliceXZ !== null;
    if (visOverlays.sliceXZ && visFields.sliceXZ) {
      objs.texXZ = updateSliceTexture(visFields.sliceXZ, visOverlays.sliceField, objs.texXZ);
      objs.sliceMeshXZ.material.map = objs.texXZ;
      objs.sliceMeshXZ.material.needsUpdate = true;
      objs.sliceMeshXZ.scale.set(grid.nx, grid.nz, 1);
      objs.sliceMeshXZ.position.set(0, (visOverlays.sliceYNorm - 0.5) * grid.ny, 0);
    }

    // YZ plane (normal X)
    objs.sliceMeshYZ.visible = visOverlays.sliceYZ && visFields.sliceYZ !== null;
    if (visOverlays.sliceYZ && visFields.sliceYZ) {
      objs.texYZ = updateSliceTexture(visFields.sliceYZ, visOverlays.sliceField, objs.texYZ);
      objs.sliceMeshYZ.material.map = objs.texYZ;
      objs.sliceMeshYZ.material.needsUpdate = true;
      objs.sliceMeshYZ.scale.set(grid.nz, grid.ny, 1);
      objs.sliceMeshYZ.position.set((visOverlays.sliceXNorm - 0.5) * grid.nx, 0, 0);
    }

    // GPU Streamlines + glowing head tracers
    const showStreams = visOverlays.streamlines && visFields.streamlineVertices !== null;
    objs.streamLines.visible = showStreams;
    objs.streamHeads.visible = showStreams;
    if (showStreams && visFields.streamlineVertices) {
      const cnt = visFields.streamlineCount;
      const trail = visFields.streamlineSegments;
      const stride = 3;
      const shownCnt = Math.ceil(cnt / stride);
      const segs = shownCnt * (trail - 1);
      const pos = new Float32Array(segs * 6);
      const col = new Float32Array(segs * 6);
      const headPos = new Float32Array(shownCnt * 3);
      const headCol = new Float32Array(shownCnt * 3);
      const raw = visFields.streamlineVertices;

      let cursor = 0;
      let headCursor = 0;
      for (let i = 0; i < cnt; i += stride) {
        const base = i * trail;
        const hIdx = base * 4;
        const hxRaw = raw[hIdx];
        const hyRaw = raw[hIdx + 1];
        const hzRaw = raw[hIdx + 2];
        const [rh, gh, bh] = sampleColormap(Math.min(1, 0.25 + raw[hIdx + 3] / 1.45), 'speed');
        headPos[headCursor] = hxRaw - hx;
        headPos[headCursor + 1] = hyRaw - hy;
        headPos[headCursor + 2] = hzRaw - hz;
        headCol[headCursor] = Math.min(1, rh * 1.2 + 0.12);
        headCol[headCursor + 1] = Math.min(1, gh * 1.2 + 0.15);
        headCol[headCursor + 2] = Math.min(1, bh * 1.2 + 0.18);
        headCursor += 3;

        for (let k = 0; k < trail - 1; k += 1) {
          const a = (base + k) * 4;
          const b = (base + k + 1) * 4;
          const dx = raw[a] - raw[b];
          const dy = raw[a + 1] - raw[b + 1];
          const dz = raw[a + 2] - raw[b + 2];
          // Skip wrapped segments when particle respawns back to inlet
          if (dx * dx + dy * dy + dz * dz > 160) continue;

          pos[cursor] = raw[a] - hx;
          pos[cursor + 1] = raw[a + 1] - hy;
          pos[cursor + 2] = raw[a + 2] - hz;
          pos[cursor + 3] = raw[b] - hx;
          pos[cursor + 4] = raw[b + 1] - hy;
          pos[cursor + 5] = raw[b + 2] - hz;

          const fadeA = 0.24 + 0.76 * (1 - k / trail);
          const fadeB = 0.24 + 0.76 * (1 - (k + 1) / trail);
          const [ra, ga, ba] = sampleColormap(Math.min(1, 0.22 + raw[a + 3] / 1.45), 'speed');
          const [rb, gb, bb] = sampleColormap(Math.min(1, 0.22 + raw[b + 3] / 1.45), 'speed');
          col[cursor] = Math.min(1, (ra * 1.15 + 0.08) * fadeA);
          col[cursor + 1] = Math.min(1, (ga * 1.15 + 0.1) * fadeA);
          col[cursor + 2] = Math.min(1, (ba * 1.15 + 0.12) * fadeA);
          col[cursor + 3] = Math.min(1, (rb * 1.15 + 0.08) * fadeB);
          col[cursor + 4] = Math.min(1, (gb * 1.15 + 0.1) * fadeB);
          col[cursor + 5] = Math.min(1, (bb * 1.15 + 0.12) * fadeB);
          cursor += 6;
        }
      }
      writeVertexData(objs.streamLines.geometry, pos, col, cursor);
      writeVertexData(objs.streamHeads.geometry, headPos, headCol, headCursor);
    }

    // Q-Criterion Wake Structure
    objs.qPoints.visible = visOverlays.qWake && visFields.qWakePointCount > 0;
    if (visOverlays.qWake && visFields.qWakePoints && visFields.qWakePointCount > 0) {
      const cnt = visFields.qWakePointCount;
      const pos = new Float32Array(cnt * 3);
      const col = new Float32Array(cnt * 3);
      const raw = visFields.qWakePoints;
      for (let i = 0; i < cnt; i += 1) {
        pos[i * 3 + 0] = raw[i * 4 + 0] - hx;
        pos[i * 3 + 1] = raw[i * 4 + 1] - hy;
        pos[i * 3 + 2] = raw[i * 4 + 2] - hz;
        const t = Math.min(1, (raw[i * 4 + 3] - visOverlays.qThreshold) / 2.5);
        const [r, g, b] = sampleColormap(0.35 + 0.65 * t, 'vorticity');
        col[i * 3 + 0] = r;
        col[i * 3 + 1] = g;
        col[i * 3 + 2] = b;
      }
      const g = objs.qPoints.geometry;
      writeVertexData(g, pos, col, cnt * 3);
    }
  }, [grid, visOverlays, visFields]);

  const handleDragOver = (e: ReactDragEvent<HTMLDivElement>) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      setDraggingOver(true);
    }
  };

  const handleDrop = (e: ReactDragEvent<HTMLDivElement>) => {
    setDraggingOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    e.preventDefault();
    onDropCadFile(file);
  };

  return (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 flex flex-col bg-[var(--bg-tunnel)]'
          : 'relative min-h-0 flex-1 overflow-hidden rounded-[22px] border border-white/80 bg-[var(--bg-tunnel)] ring-4 ring-white/35 shadow-[0_28px_72px_rgba(10,32,72,0.32)]'
      }
      onDragOver={handleDragOver}
      onDragLeave={() => setDraggingOver(false)}
      onDrop={handleDrop}
    >
      <div ref={containerRef} className="h-full w-full" />

      {draggingOver ? (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center border-2 border-dashed border-[var(--accent-cobalt)] bg-white/55 backdrop-blur-md">
          <div className="liquid-glass rounded-2xl px-5 py-3 text-center">
            <p className="font-mono text-xs font-semibold text-[var(--accent-cobalt)]">DROP 3D CAD MESH</p>
            <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
              .stl · .obj · .glb / .gltf · .step / .stp (OpenCASCADE WASM)
            </p>
          </div>
        </div>
      ) : null}

      {/* Top HUD Bar: Coordinate & Blockage Indicator + Camera Presets & Fullscreen */}
      <div className="pointer-events-none absolute inset-x-3 top-3 flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {isFullscreen ? (
            <span className="flex items-center gap-2 rounded-xl border border-white/75 bg-white/80 px-2.5 py-1 backdrop-blur-xl shadow-sm">
              <img
                src="/logo.png"
                alt=""
                width={16}
                height={16}
                className="h-4 w-4 rounded-sm object-cover"
              />
              <span className="font-display text-[13px] font-semibold text-[var(--text-primary)]">
                Aervexel
              </span>
              <span className="h-3 w-px bg-[var(--border-default)]" />
              <span className="telemetry-num text-[10px] text-[var(--text-secondary)]">
                D3Q19 · {grid.label} · {groundMode === 'moving-ground' ? 'Moving Ground' : 'Free-Air'}
              </span>
            </span>
          ) : (
            <span className="telemetry-num rounded-xl border border-white/75 bg-white/80 px-2.5 py-1 text-[10px] font-medium text-[var(--text-primary)] backdrop-blur-xl shadow-sm">
              D3Q19 · {grid.label} · {groundMode === 'moving-ground' ? 'Moving Ground' : 'Free-Air'}
            </span>
          )}
          {blockagePct > 10 ? (
            <span className="telemetry-num flex items-center gap-1 rounded-xl border border-[#D97706]/40 bg-white/85 px-2.5 py-1 text-[10px] font-medium text-[var(--status-warn)] backdrop-blur-xl shadow-sm">
              <Icon name="alert" className="h-3 w-3 shrink-0" />
              Blockage {blockagePct.toFixed(1)}% &gt; 10%
            </span>
          ) : null}
        </div>

        <div className="pointer-events-auto ml-auto flex items-center gap-1.5">
          {isFullscreen && status ? (
            <div className="hidden items-center gap-2.5 rounded-xl border border-white/75 bg-white/80 px-2.5 py-1 font-mono text-[11px] backdrop-blur-xl shadow-sm sm:flex">
              <span className={`flex items-center gap-1.5 font-sans font-medium ${status.toneClass}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${status.dotClass}`} />
                {status.label}
              </span>
              <span className="h-3 w-px bg-[var(--border-default)]" />
              <span className="telemetry-num text-[var(--text-secondary)]">
                C<sub>D</sub> <strong className="font-medium text-[var(--text-primary)]">{cdValue ?? '—'}</strong>
              </span>
              <span className="telemetry-num text-[var(--text-secondary)]">
                C<sub>L</sub> <strong className="font-medium text-[var(--text-primary)]">{clValue ?? '—'}</strong>
              </span>
            </div>
          ) : null}

          <div className="flex items-center gap-1 rounded-xl border border-white/75 bg-white/80 p-1 backdrop-blur-xl shadow-sm">
            {(['iso', 'side', 'front', 'top'] as const).map((view) => (
              <button
                key={view}
                type="button"
                onClick={() => setCameraPreset(view)}
                title={`Snap camera to ${view.toUpperCase()} view`}
                className="rounded-lg px-2 py-0.5 font-mono text-[10px] uppercase text-[var(--text-secondary)] transition-colors hover:bg-white hover:text-[var(--text-primary)]"
              >
                {view}
              </button>
            ))}
            <span className="mx-0.5 h-3 w-px bg-[var(--border-default)]" />
            <button
              type="button"
              onClick={onToggleFullscreen}
              title={isFullscreen ? 'Exit fullscreen (F / Esc)' : 'Fullscreen 3D viewport (F)'}
              aria-label={isFullscreen ? 'Exit 3D fullscreen' : 'Open 3D fullscreen'}
              className="flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-elevated)]"
            >
              <Icon name={isFullscreen ? 'compress' : 'expand'} className="h-3.5 w-3.5 text-[var(--accent-cobalt-hi)]" />
              <span className="hidden sm:inline">{isFullscreen ? 'Exit' : 'Fullscreen'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Bottom-left Colormap Legend */}
      <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-3 rounded-xl border border-white/75 bg-white/80 px-3 py-1.5 font-mono text-[10.5px] text-[var(--text-primary)] shadow-sm backdrop-blur-xl">
        {visOverlays.surfaceCp ? (
          <div className="telemetry-num flex items-center gap-1.5">
            <span>
              C<sub>p</sub>
            </span>
            <span className="text-[#1D6FFF]">−1.0</span>
            <span className="h-1.5 w-16 rounded-full bg-gradient-to-r from-[#1D6FFF] via-[#4BEEEE] via-[#5F6D80] to-[#FF3B6B]" />
            <span className="text-[#FF3B6B]">+1.0</span>
          </div>
        ) : null}
        {(visOverlays.sliceXY || visOverlays.sliceXZ || visOverlays.sliceYZ) ? (
          <div className="flex items-center gap-1.5">
            <span>
              {visOverlays.sliceField === 'vorticity' ? (
                <>
                  |ω|L/u<sub>0</sub>
                </>
              ) : visOverlays.sliceField === 'cp' ? (
                <>
                  Slice C<sub>p</sub>
                </>
              ) : (
                <>
                  |u|/u<sub>0</sub>
                </>
              )}
            </span>
            <span className="h-1.5 w-12 rounded-full bg-gradient-to-r from-[#0C1429] via-[#4BEEEE] to-[#FF9E38]" />
          </div>
        ) : null}
        <span className="hidden text-[var(--text-muted)] sm:inline">Orbit · Right-drag Pan · Scroll Zoom</span>
      </div>
    </div>
  );
}
