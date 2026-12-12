/**
 * Unified camera/desk feed for MaskPipeline.
 *
 * The repo intentionally ships no recorded desk footage: this environment
 * cannot film the three physical clips described by the spec. The synthetic
 * feed is a clearly-labelled stand-in that exercises the exact same pixels ->
 * segmentation -> contour path as a real clip or webcam. `createClipSource`
 * accepts a user-supplied MP4/WebM, and `openWebcamSource` uses
 * `getUserMedia` when the browser grants it.
 */

export type VisionSourceKind = 'synthetic' | 'clip' | 'webcam';

export interface VisionFrameSource {
  readonly kind: VisionSourceKind;
  readonly label: string;
  readonly detail: string;
  readonly element: CanvasImageSource;
  readonly ready: boolean;
  /** Clear the stage before the 8-frame background average. */
  beginCalibration?(): void;
  /** Restore the moving subject once the background average is complete. */
  endCalibration?(): void;
  dispose(): void;
}

const SYNTHETIC_WIDTH = 640;
const SYNTHETIC_HEIGHT = 320;
const CARD_SLIDE_MS = 260;

export type SyntheticFeedMode = 'standard' | 'hostile' | 'hostile-static';

function smoothstep(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

/** Small deterministic PRNG for per-frame sensor grain. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pitchAt(seconds: number): number {
  // 20 s loop: a long flat hold so the convective settling gate (t* ≥ 2) can
  // actually unlock on hardware, then a smooth 12° tilt and a 26° stall.
  const t = seconds % 20;
  if (t < 10) return 2;
  if (t < 12) return 2 + 12 * smoothstep((t - 10) / 2);
  if (t < 14) return 14;
  if (t < 16) return 14 + 12 * smoothstep((t - 14) / 2);
  if (t < 18) return 26;
  return 26 - 24 * smoothstep((t - 18) / 2);
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
}

/**
 * Paint one synthetic desk frame. Everything outside the card/pencil is
 * static, so Empty-Desk Diff sees only the physical object — exactly like a
 * real clip filmed against a plain wall.
 */
function drawSyntheticFrame(
  ctx: CanvasRenderingContext2D,
  elapsedSeconds: number,
  cardVisible: number,
): void {
  const w = SYNTHETIC_WIDTH;
  const h = SYNTHETIC_HEIGHT;

  // Warm wall with a soft overhead light falloff.
  const wall = ctx.createLinearGradient(0, 0, 0, h);
  wall.addColorStop(0, '#d9dbd4');
  wall.addColorStop(0.62, '#c9ccc4');
  wall.addColorStop(1, '#adafa8');
  ctx.fillStyle = wall;
  ctx.fillRect(0, 0, w, h);

  const glow = ctx.createRadialGradient(w * 0.38, h * 0.18, 20, w * 0.38, h * 0.18, w * 0.75);
  glow.addColorStop(0, 'rgba(255,255,255,0.34)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  // Fixed speckles give the background texture without introducing motion.
  ctx.fillStyle = 'rgba(80,86,80,0.22)';
  for (let i = 0; i < 150; i += 1) {
    const x = (i * 137 + 41) % w;
    const y = (i * 89 + 17) % (h - 54);
    ctx.fillRect(x, y, 1, 1);
  }

  // Desk plane is deliberately below the lattice Safe Zone (top-down rows
  // 178+), so a zero-calibration silhouette cannot grab a giant dark slab.
  const desk = ctx.createLinearGradient(0, h - 24, 0, h);
  desk.addColorStop(0, '#d0ccc3');
  desk.addColorStop(1, '#b9b4aa');
  ctx.fillStyle = desk;
  ctx.fillRect(0, h - 24, w, 24);
  ctx.fillStyle = 'rgba(255,250,236,0.16)';
  ctx.fillRect(0, h - 24, w, 1);

  if (cardVisible <= 0.01) return;

  const angle = pitchAt(elapsedSeconds);
  // Positive canvas rotation lifts the leading (left) edge, matching the +12°
  // plate preset convention.
  const radians = (angle * Math.PI) / 180;
  // Static position: the pitch change is the only intentional mask motion, so
  // the mask-IoU settling gate is not fighting synthetic hand jitter.
  const cx = w * 0.48;
  const cy = h * 0.5;
  const halfChord = 112;
  const halfThickness = 11;

  ctx.save();
  ctx.globalAlpha = cardVisible;
  ctx.translate(cx, cy);
  ctx.rotate(radians);

  // Brown cardboard cutout: bright wall + dark object makes both Empty-Desk
  // Diff and the zero-calibration silhouette (Y < T) work out of the box.
  const cardGrad = ctx.createLinearGradient(-halfChord, -halfThickness, halfChord, halfThickness);
  cardGrad.addColorStop(0, '#bd9464');
  cardGrad.addColorStop(1, '#9c7348');
  ctx.fillStyle = cardGrad;
  drawRoundedRect(ctx, -halfChord, -halfThickness, halfChord * 2, halfThickness * 2, 4);
  ctx.fill();
  ctx.strokeStyle = 'rgba(87, 62, 38, 0.9)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Ruled line, welded to the card so it is not a separate contour.
  ctx.strokeStyle = 'rgba(66, 46, 28, 0.38)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-halfChord + 8, -halfThickness + 7);
  ctx.lineTo(halfChord - 8, -halfThickness + 7);
  ctx.stroke();

  ctx.restore();
}

/**
 * Day 3 hostile-capture stand-in: dim overhead light, animated sensor grain,
 * exposure flicker, a rapidly swept card, a wrist that periodically taps the
 * bottom frame border, and a bare hand that reaches in from the bottom edge
 * every few seconds. It runs through the real MaskPipeline; no physical camera
 * is available in this environment.
 */
function drawHostileSubject(
  ctx: CanvasRenderingContext2D,
  elapsedSeconds: number,
  alpha: number,
): void {
  const w = SYNTHETIC_WIDTH;
  const h = SYNTHETIC_HEIGHT;

  const sweep = (2 * Math.PI * elapsedSeconds) / 1.15;
  const cx = w * 0.5 + 72 * Math.sin(sweep) + 12 * Math.sin(2.3 * sweep);
  const cy = h * 0.47 + 14 * Math.sin((2 * Math.PI * elapsedSeconds) / 2.4);
  const angle = ((8 * Math.sin((2 * Math.PI * elapsedSeconds) / 1.9)) * Math.PI) / 180;

  // Narrow pulse: the wrist is inside the frame most of the time and taps the
  // bottom border only near the peak of each 3.1 s cycle. The endpoint is
  // deliberately beyond the canvas so the forearm is clipped by the border.
  const tap = Math.pow(Math.max(0, Math.sin((2 * Math.PI * elapsedSeconds) / 3.1)), 4);
  const wristY = h * 0.72 + 170 * tap;
  const wristX = cx + 52 + 16 * Math.sin((2 * Math.PI * elapsedSeconds) / 0.9);

  ctx.save();
  ctx.globalAlpha = alpha;

  // Forearm behind the card. Skin is lighter than the dark wall so it still
  // segments near the vignetted bottom edge, where the test needs a real
  // border contact rather than a low-contrast fade-out.
  ctx.strokeStyle = '#b58f70';
  ctx.lineWidth = 30;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx + 46, cy + 22);
  ctx.lineTo(wristX, wristY);
  ctx.stroke();

  // Hand gripping the lower-right edge.
  ctx.fillStyle = '#c39b7a';
  ctx.beginPath();
  ctx.ellipse(cx + 44, cy + 18, 27, 21, 0.2, 0, Math.PI * 2);
  ctx.fill();

  // Low-contrast cardboard card.
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  const halfChord = 96;
  const halfThickness = 13;
  const cardGrad = ctx.createLinearGradient(-halfChord, -halfThickness, halfChord, halfThickness);
  cardGrad.addColorStop(0, '#7a6c4e');
  cardGrad.addColorStop(1, '#655a40');
  ctx.fillStyle = cardGrad;
  drawRoundedRect(ctx, -halfChord, -halfThickness, halfChord * 2, halfThickness * 2, 4);
  ctx.fill();
  ctx.strokeStyle = 'rgba(24, 19, 12, 0.8)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Ruled line welded to the card.
  ctx.strokeStyle = 'rgba(30, 24, 15, 0.5)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-halfChord + 8, -halfThickness + 7);
  ctx.lineTo(halfChord - 8, -halfThickness + 7);
  ctx.stroke();
  ctx.restore();

  // Thumb over the card edge.
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = '#ac876b';
  ctx.beginPath();
  ctx.ellipse(cx + 70, cy - 2, 12, 8, 0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // A bare hand reaches in from the bottom-left border every 4 s. Its forearm
  // is clipped by the bottom edge, so the raw mask contains an open contour
  // touching the boundary. The full pipeline's largest-component filter should
  // reject the disconnected hand, and the safe-zone crop should remove it.
  const occlusion = elapsedSeconds % 4;
  if (occlusion < 1.2) {
    const progress = occlusion / 1.2;
    const x = 70 + 8 * Math.sin(progress * Math.PI);
    const y = h * 0.62 - 40 * Math.sin(progress * Math.PI);
    ctx.save();
    ctx.globalAlpha = alpha;

    // Forearm enters from below the canvas.
    ctx.strokeStyle = '#b58f70';
    ctx.lineWidth = 14;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x + 10, h + 46);
    ctx.lineTo(x, y + 10);
    ctx.stroke();

    // Palm and a few fingers. Deliberately smaller than the card so the
    // largest-component filter keeps the card, not the intruding hand.
    ctx.fillStyle = '#c39b7a';
    ctx.beginPath();
    ctx.ellipse(x, y, 14, 11, -0.25, 0, Math.PI * 2);
    ctx.fill();
    for (let finger = 0; finger < 4; finger += 1) {
      const fx = x - 12 + finger * 7;
      ctx.beginPath();
      ctx.roundRect(fx - 2.5, y - 26, 5, 16, 2.5);
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawHostileFrame(
  ctx: CanvasRenderingContext2D,
  elapsedSeconds: number,
  subjectVisible: number,
  staticSubject = false,
): void {
  const w = SYNTHETIC_WIDTH;
  const h = SYNTHETIC_HEIGHT;

  // Dim, uneven wall.
  const wall = ctx.createLinearGradient(0, 0, 0, h);
  wall.addColorStop(0, '#33362f');
  wall.addColorStop(0.55, '#282b26');
  wall.addColorStop(1, '#1e211d');
  ctx.fillStyle = wall;
  ctx.fillRect(0, 0, w, h);

  // Weak overhead pool.
  const pool = ctx.createRadialGradient(w * 0.5, -60, 30, w * 0.5, -60, w * 0.95);
  pool.addColorStop(0, 'rgba(255, 240, 205, 0.22)');
  pool.addColorStop(0.5, 'rgba(255, 240, 205, 0.06)');
  pool.addColorStop(1, 'rgba(255, 240, 205, 0)');
  ctx.fillStyle = pool;
  ctx.fillRect(0, 0, w, h);

  // Heavy vignette from the poor overhead light.
  const vignette = ctx.createRadialGradient(
    w * 0.5,
    h * 0.5,
    h * 0.25,
    w * 0.5,
    h * 0.5,
    w * 0.72,
  );
  vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
  vignette.addColorStop(1, 'rgba(0, 0, 0, 0.34)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, w, h);

  if (subjectVisible > 0.01) {
    // A frozen subject isolates sensor/lighting jitter from hand motion: the
    // grain, flicker and exposure still animate, but the body does not move.
    drawHostileSubject(ctx, staticSubject ? 0.6 : elapsedSeconds, subjectVisible);
  }

  // Animated per-frame sensor grain. Random every frame, so the 8-frame
  // calibration average cannot remove it completely.
  const frame = Math.floor(elapsedSeconds * 60);
  const rand = mulberry32((Math.imul(frame, 2654435761) >>> 0) || 1);
  for (let i = 0; i < 700; i += 1) {
    const x = rand() * w;
    const y = rand() * h;
    const bright = rand() > 0.5;
    ctx.fillStyle = bright ? 'rgba(255,255,255,0.055)' : 'rgba(0,0,0,0.075)';
    const size = rand() < 0.15 ? 2 : 1;
    ctx.fillRect(x, y, size, size);
  }

  // Auto-exposure / mains flicker.
  const flicker =
    0.1 +
    0.05 * Math.sin((2 * Math.PI * elapsedSeconds) / 3.1) +
    0.03 * Math.sin((2 * Math.PI * elapsedSeconds) / 0.27);
  ctx.fillStyle = `rgba(0, 0, 0, ${Math.max(0, flicker).toFixed(3)})`;
  ctx.fillRect(0, 0, w, h);
}

/** Clearly-labelled synthetic desk capture used when no real clip is bundled. */
export function createSyntheticDeskSource(
  mode: SyntheticFeedMode = 'standard',
): VisionFrameSource {
  const canvas = document.createElement('canvas');
  canvas.width = SYNTHETIC_WIDTH;
  canvas.height = SYNTHETIC_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D is unavailable for the synthetic desk feed');

  const start = performance.now();
  let hidden = true;
  let visibleFrom = start;
  let raf = 0;

  const render = (now: number) => {
    const elapsed = (now - start) / 1000;
    const cardVisible = hidden
      ? 0
      : Math.min(1, Math.max(0, (now - visibleFrom) / CARD_SLIDE_MS));
    if (mode === 'hostile' || mode === 'hostile-static') {
      drawHostileFrame(ctx, elapsed, cardVisible, mode === 'hostile-static');
    } else {
      drawSyntheticFrame(ctx, elapsed, cardVisible);
    }
    raf = requestAnimationFrame(render);
  };

  if (mode === 'hostile' || mode === 'hostile-static') {
    drawHostileFrame(ctx, 0, 0, mode === 'hostile-static');
  } else {
    drawSyntheticFrame(ctx, 0, 0);
  }
  raf = requestAnimationFrame(render);

  const hostile = mode === 'hostile' || mode === 'hostile-static';
  return {
    kind: 'synthetic',
    label: mode === 'hostile-static' ? 'Hostile Static Feed' : hostile ? 'Hostile Demo Feed' : 'Demo Feed',
    detail: hostile
      ? 'Synthetic hostile capture — dim light, sweeps, wrist taps the bottom border. No physical footage is bundled.'
      : 'Synthetic desk animation — no physical footage is bundled',
    element: canvas,
    ready: true,
    beginCalibration() {
      hidden = true;
    },
    endCalibration() {
      hidden = false;
      visibleFrom = performance.now() + 120;
    },
    dispose() {
      cancelAnimationFrame(raf);
    },
  };
}

/** Load a user-supplied desk clip; muted/inline/looped like the spec clips. */
export function createClipSource(url: string, label = 'Desk clip'): VisionFrameSource {
  const video = document.createElement('video');
  video.src = url;
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = 'auto';
  void video.play().catch(() => {
    // Autoplay can be rejected until the next user gesture; the caller can
    // still press Calibrate, which play()s from inside a click handler.
  });

  return {
    kind: 'clip',
    label,
    detail: 'Clip file — hold the desk empty and press Calibrate',
    element: video,
    get ready() {
      return video.readyState >= 2 && video.videoWidth > 0;
    },
    dispose() {
      video.pause();
      video.removeAttribute('src');
      video.load();
    },
  };
}

function waitForVideo(video: HTMLVideoElement): Promise<void> {
  if (video.readyState >= 2 && video.videoWidth > 0) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener('loadeddata', finish);
      resolve();
    };
    video.addEventListener('loadeddata', finish);
    window.setTimeout(finish, 1500);
  });
}

/** Live webcam capture. Throws a readable error when permission is denied. */
export async function openWebcamSource(): Promise<VisionFrameSource> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('getUserMedia is unavailable in this browser.');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      width: { ideal: 640 },
      height: { ideal: 360 },
      facingMode: 'environment',
    },
  });

  const video = document.createElement('video');
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;

  try {
    await video.play().catch(() => undefined);
    await waitForVideo(video);
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }

  return {
    kind: 'webcam',
    label: 'Live Webcam',
    detail: 'Live capture — press Calibrate with the desk empty',
    element: video,
    get ready() {
      return video.readyState >= 2 && video.videoWidth > 0;
    },
    dispose() {
      video.pause();
      video.srcObject = null;
      for (const track of stream.getTracks()) track.stop();
    },
  };
}
