/**
 * Lightweight fluid-filament renderer for Aervexel's hero canvas.
 *
 * Pre-renders bundled divergence-free curl streamlines into two offscreen
 * layer canvases once on init/resize (~6 ms), then composites them with slow
 * breathing luminance and drift (< 0.3 ms/frame) so the page stays fast
 * on integrated GPUs and mobile devices.
 */

interface BundledStrand {
  startXNorm: number;
  startYNorm: number;
  color: string;
  alpha: number;
  lineWidth: number;
  steps: number;
  isCore: boolean;
}

const HERO_LOOP_SECONDS = 24;

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function buildBundledStrands(): BundledStrand[] {
  const rand = createRng(42091);
  const strands: BundledStrand[] = [];

  const bundles = [
    { edge: 'left' as const, pos: 0.14, spread: 0.1, count: 28, core: true },
    { edge: 'left' as const, pos: 0.34, spread: 0.12, count: 34, core: true },
    { edge: 'left' as const, pos: 0.54, spread: 0.13, count: 26, core: false },
    { edge: 'top' as const, pos: 0.38, spread: 0.14, count: 28, core: true },
    { edge: 'bottom' as const, pos: 0.44, spread: 0.18, count: 26, core: true },
  ];

  for (const b of bundles) {
    if (b.core) {
      strands.push({
        startXNorm: b.edge === 'left' ? -0.04 : b.pos,
        startYNorm: b.edge === 'left' ? b.pos : b.edge === 'top' ? -0.04 : 1.04,
        color: 'rgb(46, 129, 194)',
        alpha: 0.11,
        lineWidth: 11,
        steps: 72,
        isCore: false,
      });
    }

    for (let i = 0; i < b.count; i += 1) {
      const u = (rand() + rand() + rand()) / 3 - 0.5;
      const jitter = (rand() - 0.5) * 0.03;

      let startXNorm = -0.04 + jitter;
      let startYNorm = b.pos + u * b.spread * 2.0;

      if (b.edge === 'top') {
        startXNorm = b.pos + u * b.spread * 2.2;
        startYNorm = -0.04 + jitter;
      } else if (b.edge === 'bottom') {
        startXNorm = b.pos + u * b.spread * 2.4;
        startYNorm = 1.04 + jitter;
      }

      const distFromSpine = Math.abs(u) * 2;
      let color = 'rgb(15, 76, 129)'; // #0F4C81
      let alpha = 0.15;
      let lineWidth = 0.95;
      let isCore = false;

      if (b.core && distFromSpine < 0.24) {
        color = 'rgb(133, 188, 231)'; // #85BCE7 luminous ridge
        alpha = 0.28;
        lineWidth = 1.3;
        isCore = true;
      } else if (distFromSpine < 0.48) {
        color = 'rgb(78, 157, 218)'; // #4E9DDA accent
        alpha = 0.22;
        lineWidth = 1.1;
        isCore = true;
      } else if (distFromSpine < 0.75) {
        color = 'rgb(46, 129, 194)'; // #2E81C2 mid-blue
        alpha = 0.16;
        lineWidth = 0.95;
      }

      strands.push({
        startXNorm,
        startYNorm,
        color,
        alpha,
        lineWidth,
        steps: 72,
        isCore,
      });
    }
  }

  return strands;
}

function sampleHeroVelocity(nx: number, ny: number): [number, number] {
  let vx = 0.85;
  let vy = -0.1;

  const a1 = 2.6 * nx + 1.8 * ny + 0.22;
  const b1 = 1.7 * nx - 2.4 * ny + 0.18;
  vx += 0.44 * (1.8 * Math.cos(a1) * Math.cos(b1) + 2.4 * Math.sin(a1) * Math.sin(b1));
  vy += -0.44 * (2.6 * Math.cos(a1) * Math.cos(b1) - 1.7 * Math.sin(a1) * Math.sin(b1));

  const a2 = 5.1 * nx - 3.5 * ny + 0.28;
  const b2 = 3.7 * nx + 4.7 * ny - 0.22;
  vx += 0.16 * (-3.5 * Math.cos(a2) * Math.cos(b2) - 4.7 * Math.sin(a2) * Math.sin(b2));
  vy += -0.16 * (5.1 * Math.cos(a2) * Math.cos(b2) - 3.7 * Math.sin(a2) * Math.sin(b2));

  const mag = Math.hypot(vx, vy) || 1;
  return [vx / mag, vy / mag];
}

function paintLayer(
  target: HTMLCanvasElement,
  strands: BundledStrand[],
  width: number,
  height: number,
  dpr: number,
  coreOnly: boolean,
): void {
  const ctx = target.getContext('2d');
  if (!ctx) {
    return;
  }

  target.width = Math.floor(width * dpr);
  target.height = Math.floor(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const scale = Math.max(width, height);
  const stepPx = Math.max(14, scale / 62);

  if (!coreOnly) {
    const coreGlow = ctx.createRadialGradient(
      width * 0.58,
      height * 0.44,
      20,
      width * 0.58,
      height * 0.44,
      scale * 0.6,
    );
    coreGlow.addColorStop(0, 'rgba(15, 76, 129, 0.24)');
    coreGlow.addColorStop(0.55, 'rgba(11, 23, 40, 0.08)');
    coreGlow.addColorStop(1, 'rgba(7, 12, 20, 0)');
    ctx.fillStyle = coreGlow;
    ctx.fillRect(0, 0, width, height);
  }

  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let i = 0; i < strands.length; i += 1) {
    const s = strands[i];
    if (s.isCore !== coreOnly) {
      continue;
    }

    let x = s.startXNorm * width;
    let y = s.startYNorm * height;

    const ptsX: number[] = [x];
    const ptsY: number[] = [y];

    for (let k = 0; k < s.steps; k += 1) {
      const [vx1, vy1] = sampleHeroVelocity(x / scale, y / scale);
      const [vx2, vy2] = sampleHeroVelocity(
        (x + vx1 * stepPx * 0.5) / scale,
        (y + vy1 * stepPx * 0.5) / scale,
      );
      x += vx2 * stepPx;
      y += vy2 * stepPx;
      ptsX.push(x);
      ptsY.push(y);
      if (x > width * 1.08 || y < -height * 0.14 || y > height * 1.14) {
        break;
      }
    }

    if (ptsX.length < 4) {
      continue;
    }

    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.lineWidth;
    ctx.globalAlpha = s.alpha;

    ctx.beginPath();
    ctx.moveTo(ptsX[0], ptsY[0]);
    for (let p = 1; p < ptsX.length - 1; p += 1) {
      const xc = (ptsX[p] + ptsX[p + 1]) * 0.5;
      const yc = (ptsY[p] + ptsY[p + 1]) * 0.5;
      ctx.quadraticCurveTo(ptsX[p], ptsY[p], xc, yc);
    }
    const last = ptsX.length - 1;
    ctx.lineTo(ptsX[last], ptsY[last]);
    ctx.stroke();
  }

  // Attenuate filaments behind lower-left headline text
  ctx.globalCompositeOperation = 'destination-out';
  ctx.globalAlpha = 1;
  const pocket = ctx.createRadialGradient(
    width * 0.16,
    height * 0.8,
    10,
    width * 0.18,
    height * 0.78,
    Math.min(width, height) * 0.44,
  );
  pocket.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
  pocket.addColorStop(0.6, 'rgba(0, 0, 0, 0.32)');
  pocket.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = pocket;
  ctx.fillRect(0, 0, width, height);
}

export function initHeroStreamlines(canvas: HTMLCanvasElement): () => void {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return () => {};
  }

  const strands = buildBundledStrands();
  const baseLayer = document.createElement('canvas');
  const coreLayer = document.createElement('canvas');
  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  interface FlowTracer {
    x: number;
    y: number;
    prevX: number;
    prevY: number;
    speed: number;
    alpha: number;
    life: number;
    maxLife: number;
  }

  const tracerRng = createRng(90317);
  const tracers: FlowTracer[] = Array.from({ length: 42 }, () => ({
    x: tracerRng(),
    y: tracerRng(),
    prevX: 0,
    prevY: 0,
    speed: 0.14 + tracerRng() * 0.14,
    alpha: 0.25 + tracerRng() * 0.45,
    life: tracerRng() * 100,
    maxLife: 80 + tracerRng() * 90,
  }));

  const resetTracer = (t: FlowTracer, fromEdge: boolean): void => {
    t.x = fromEdge ? -0.02 : tracerRng() * 0.9;
    t.y = 0.08 + tracerRng() * 0.84;
    t.prevX = t.x;
    t.prevY = t.y;
    t.life = 0;
    t.maxLife = 80 + tracerRng() * 90;
  };

  let width = 0;
  let height = 0;
  let dpr = 1;
  let rafId = 0;
  let isVisible = true;
  let startMs = performance.now();
  let lastDrawMs = 0;

  const rebuildBuffers = (): void => {
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    width = Math.max(1, Math.floor(rect.width));
    height = Math.max(1, Math.floor(rect.height));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    paintLayer(baseLayer, strands, width, height, dpr, false);
    paintLayer(coreLayer, strands, width, height, dpr, true);
  };

  const compositeFrame = (elapsedSec: number, dtSec: number): void => {
    if (width === 0 || height === 0) {
      return;
    }

    const phase = ((elapsedSec % HERO_LOOP_SECONDS) / HERO_LOOP_SECONDS) * Math.PI * 2;
    const driftX = Math.sin(phase) * 8;
    const driftY = Math.cos(phase) * 5;
    const coreAlpha = 0.84 + 0.16 * Math.sin(phase);

    ctx.clearRect(0, 0, width, height);
    ctx.globalAlpha = 1;
    ctx.drawImage(baseLayer, 0, 0, width, height);

    ctx.globalAlpha = coreAlpha;
    ctx.drawImage(coreLayer, driftX, driftY, width, height);

    if (!reducedMotionQuery.matches && dtSec > 0) {
      const scale = Math.max(width, height);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      ctx.lineWidth = 1.6;
      for (let i = 0; i < tracers.length; i += 1) {
        const t = tracers[i];
        t.prevX = t.x;
        t.prevY = t.y;
        const [vx, vy] = sampleHeroVelocity((t.x * width) / scale, (t.y * height) / scale);
        t.x += vx * t.speed * dtSec;
        t.y += vy * t.speed * dtSec * (width / Math.max(1, height));
        t.life += 1;

        if (t.x > 1.04 || t.y < -0.05 || t.y > 1.05 || t.life > t.maxLife) {
          resetTracer(t, true);
          continue;
        }

        const fadeIn = Math.min(1, t.life / 14);
        const fadeOut = Math.min(1, (t.maxLife - t.life) / 18);
        const tailX = t.x - vx * 0.022;
        const tailY = t.y - vy * 0.022 * (width / Math.max(1, height));

        ctx.globalAlpha = t.alpha * fadeIn * fadeOut;
        ctx.strokeStyle = 'rgb(168, 210, 242)';
        ctx.beginPath();
        ctx.moveTo(tailX * width, tailY * height);
        ctx.lineTo(t.x * width, t.y * height);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.globalAlpha = 1;
  };

  const tick = (now: number): void => {
    if (!isVisible || reducedMotionQuery.matches) {
      rafId = 0;
      return;
    }
    const elapsed = now - lastDrawMs;
    if (elapsed >= 24) {
      const dtSec = Math.min(0.06, elapsed / 1000);
      lastDrawMs = now;
      compositeFrame((now - startMs) / 1000, dtSec);
    }
    rafId = window.requestAnimationFrame(tick);
  };

  const startOrStatic = (): void => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (reducedMotionQuery.matches) {
      compositeFrame(3.2, 0);
      return;
    }
    if (isVisible) {
      startMs = performance.now();
      lastDrawMs = startMs;
      compositeFrame(0, 0);
      rafId = window.requestAnimationFrame(tick);
    }
  };

  const visibilityObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      isVisible = entry ? entry.isIntersecting : true;
      if (isVisible && !reducedMotionQuery.matches && rafId === 0) {
        rafId = window.requestAnimationFrame(tick);
      } else if (!isVisible && rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    },
    { threshold: 0.05 },
  );

  let resizeTimer = 0;
  const onResize = (): void => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      rebuildBuffers();
      if (reducedMotionQuery.matches) {
        compositeFrame(3.2, 0);
      } else if (isVisible) {
        compositeFrame((performance.now() - startMs) / 1000, 0);
      }
    }, 120);
  };

  rebuildBuffers();
  visibilityObserver.observe(canvas);
  window.addEventListener('resize', onResize, { passive: true });
  reducedMotionQuery.addEventListener('change', startOrStatic);
  startOrStatic();

  return () => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
    }
    window.clearTimeout(resizeTimer);
    visibilityObserver.disconnect();
    window.removeEventListener('resize', onResize);
    reducedMotionQuery.removeEventListener('change', startOrStatic);
  };
}
