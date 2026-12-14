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
          ? Math.min(1, val / 0.28)
          : Math.min(1, val / 1.45);
    const [r, g, b] = sampleColormap(norm, mode);
    rgba[i * 4 + 0] = Math.round(r * 255);
    rgba[i * 4 + 1] = Math.round(g * 255);
    rgba[i * 4 + 2] = Math.round(b * 255);
    rgba[i * 4 + 3] = mode === 'vorticity' ? Math.round(Math.min(1, norm * 1.4) * 215) : 205;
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
    renderer.setClearColor(0x05070b, 1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.className = 'block h-full w-full outline-none';
    renderer.domElement.setAttribute('aria-label', 'Aervexel 3D CAD Wind Tunnel viewport');
    container.appendChild(renderer.domElement);
    if (canvasRefOut) canvasRefOut.current = renderer.domElement;

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x05070b, 0.0022);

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
    sliceMeshXZ.rotation.x = -Math.PI / 2;
    sliceMeshYZ.rotation.y = Math.PI / 2;
    scene.add(sliceMeshXY, sliceMeshXZ, sliceMeshYZ);

    const streamGeom = new THREE.BufferGeometry();
    const streamMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const streamLines = new THREE.LineSegments(streamGeom, streamMat);
    scene.add(streamLines);

    const spriteTex = createWakeSpriteTexture();
    const qGeom = new THREE.BufferGeometry();
    const qMat = new THREE.PointsMaterial({
      size: 2.3,
      map: spriteTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const qPoints = new THREE.Points(qGeom, qMat);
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
      spriteTex.dispose();
      streamGeom.dispose();
      streamMat.dispose();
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
  }, [grid.nx, grid.ny, grid.nz, groundMode]);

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
    geom.setAttribute('position', new THREE.BufferAttribute(worldPos, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(tx.normals, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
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

    // GPU Streamlines
    objs.streamLines.visible = visOverlays.streamlines && visFields.streamlineVertices !== null;
    if (visOverlays.streamlines && visFields.streamlineVertices) {
      const cnt = visFields.streamlineCount;
      const trail = visFields.streamlineSegments;
      const segs = cnt * (trail - 1);
      const pos = new Float32Array(segs * 6);
      const col = new Float32Array(segs * 6);
      const raw = visFields.streamlineVertices;

      let cursor = 0;
      for (let i = 0; i < cnt; i += 1) {
        const base = i * trail;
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

          const fadeA = 1 - k / trail;
          const fadeB = 1 - (k + 1) / trail;
          const [ra, ga, ba] = sampleColormap(Math.min(1, raw[a + 3] / 1.4), 'speed');
          const [rb, gb, bb] = sampleColormap(Math.min(1, raw[b + 3] / 1.4), 'speed');
          col[cursor] = ra * fadeA;
          col[cursor + 1] = ga * fadeA;
          col[cursor + 2] = ba * fadeA;
          col[cursor + 3] = rb * fadeB;
          col[cursor + 4] = gb * fadeB;
          col[cursor + 5] = bb * fadeB;
          cursor += 6;
        }
      }
      const g = objs.streamLines.geometry;
      g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, cursor), 3));
      g.setAttribute('color', new THREE.BufferAttribute(col.subarray(0, cursor), 3));
      g.computeBoundingSphere();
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
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.computeBoundingSphere();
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
          ? 'fixed inset-0 z-50 flex flex-col bg-[var(--bg-viewport)]'
          : 'relative min-h-0 flex-1 overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-viewport)] shadow-[0_24px_70px_rgba(0,0,0,0.72)]'
      }
      onDragOver={handleDragOver}
      onDragLeave={() => setDraggingOver(false)}
      onDrop={handleDrop}
    >
      <div ref={containerRef} className="h-full w-full" />

      {draggingOver ? (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center border-2 border-dashed border-[var(--accent-cobalt-hi)] bg-[#05070B]/85 backdrop-blur-sm">
          <div className="rounded-xl border border-[#3B82F6]/45 bg-[var(--bg-panel)] px-5 py-3 text-center">
            <p className="font-mono text-xs font-semibold text-[var(--accent-cobalt-hi)]">DROP 3D CAD MESH</p>
            <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
              .stl · .obj · .glb / .gltf · .step / .stp (OpenCASCADE WASM)
            </p>
          </div>
        </div>
      ) : null}

      {/* Top-left Coordinate & Blockage Indicator */}
      <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2">
        <span className="telemetry-num rounded-md border border-[var(--border-default)] bg-[#0A0F18]/85 px-2.5 py-1 text-[10px] text-[var(--text-secondary)] backdrop-blur-md">
          D3Q19 RR-LBM · {grid.label} · {groundMode === 'moving-ground' ? 'Moving Ground' : 'Free-Air'}
        </span>
        {blockagePct > 10 ? (
          <span className="telemetry-num flex items-center gap-1 rounded-md border border-[#F59E0B]/45 bg-[#0A0F18]/90 px-2 py-1 text-[10px] font-medium text-[var(--status-warn)] backdrop-blur-md">
            <Icon name="alert" className="h-3 w-3 shrink-0" />
            Blockage {blockagePct.toFixed(1)}% &gt; 10%
          </span>
        ) : null}
      </div>

      {/* Top-right Camera Presets & Fullscreen */}
      <div className="absolute right-3 top-3 flex items-center gap-1 rounded-md border border-[var(--border-default)] bg-[#0A0F18]/85 p-1 backdrop-blur-md">
        {(['iso', 'side', 'front', 'top'] as const).map((view) => (
          <button
            key={view}
            type="button"
            onClick={() => setCameraPreset(view)}
            className="rounded px-2 py-0.5 font-mono text-[10px] uppercase text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            {view}
          </button>
        ))}
        <span className="mx-0.5 h-3 w-px bg-[var(--border-subtle)]" />
        <button
          type="button"
          onClick={onToggleFullscreen}
          title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen 3D viewport'}
          className="flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-elevated)]"
        >
          <Icon name={isFullscreen ? 'compress' : 'expand'} className="h-3.5 w-3.5 text-[var(--accent-cobalt-hi)]" />
        </button>
      </div>

      {/* Bottom-left Colormap Legend */}
      <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-3 rounded-md border border-[var(--border-default)] bg-[#0A0F18]/85 px-2.5 py-1.5 font-mono text-[10px] text-[var(--text-secondary)] backdrop-blur-md">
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
