/**
 * Full-bleed WebGL studio ripple surface & levitating liquid-metal sphere
 * for Aervexel's hero section.
 *
 * Uses analytical ray-sphere intersection + heightfield ripple normals and
 * real-time planar reflection on the lower hemisphere of the chrome sphere.
 * Falls back cleanly to a 2D canvas render if WebGL is unavailable.
 */

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;

varying vec2 vUv;

uniform vec2 uRes;
uniform float uTime;
uniform vec2 uMouse;

float rippleHeight(vec2 p, float t) {
  float d = sqrt(dot(p, p) + 0.18);
  float atten = exp(-d * 0.13);
  float w1 = cos(d * 4.35 - t * 1.15) * 0.095;
  float w2 = cos(d * 8.70 - t * 2.30 + 0.35) * 0.016;
  return (w1 + w2) * atten;
}

vec3 rippleNormal(vec2 p, float t) {
  float e = 0.018;
  float hL = rippleHeight(p - vec2(e, 0.0), t);
  float hR = rippleHeight(p + vec2(e, 0.0), t);
  float hD = rippleHeight(p - vec2(0.0, e), t);
  float hU = rippleHeight(p + vec2(0.0, e), t);
  return normalize(vec3(hL - hR, 2.0 * e, hD - hU));
}

vec3 studioEnv(vec3 dir) {
  float y = clamp(dir.y, -1.0, 1.0);
  // Base studio slate-silver gradient
  vec3 nadir = vec3(0.45, 0.53, 0.65);
  vec3 horizon = vec3(0.67, 0.74, 0.84);
  vec3 zenith = vec3(0.89, 0.93, 0.98);

  vec3 col = y >= 0.0
    ? mix(horizon, zenith, smoothstep(0.0, 0.72, y))
    : mix(horizon, nadir, smoothstep(0.0, 0.65, -y));

  // Broad soft studio overhead light
  vec3 keyDir = normalize(vec3(-0.35, 0.86, 0.36));
  float keySpec = pow(max(dot(dir, keyDir), 0.0), 4.0);
  col += vec3(0.20, 0.22, 0.25) * keySpec;

  // Secondary soft fill band
  vec3 fillDir = normalize(vec3(0.42, 0.62, -0.66));
  float fillSpec = pow(max(dot(dir, fillDir), 0.0), 6.0);
  col += vec3(0.11, 0.13, 0.16) * fillSpec;

  return col;
}

vec3 shadeWater(vec2 p, vec3 rd, vec3 sphereCenter, float t) {
  vec3 n = rippleNormal(p, t);
  vec3 r = reflect(rd, n);
  vec3 env = studioEnv(vec3(r.x, abs(r.y) * 0.92 + 0.06, r.z));

  // Directional soft studio sheen across wave crests
  vec3 lightDir = normalize(vec3(-0.32, 0.88, 0.34));
  float diff = dot(n, lightDir) * 0.5 + 0.5;
  float crest = smoothstep(0.42, 0.96, diff);

  vec3 troughTint = vec3(0.48, 0.56, 0.68);
  vec3 midTint = vec3(0.71, 0.78, 0.87);
  vec3 crestTint = vec3(0.93, 0.96, 1.00);

  vec3 water = mix(troughTint, midTint, smoothstep(0.22, 0.65, diff));
  water = mix(water, crestTint, crest * 0.58);
  water = mix(water, env, 0.42);

  // Soft levitation shadow under the floating sphere
  vec2 delta = p - sphereCenter.xz;
  float sDist = length(delta);
  float shadow = 1.0 - 0.36 * exp(-sDist * sDist * 2.35);
  water *= shadow;

  // Gentle distance atmospheric fade toward cool slate-silver horizon
  float distFade = smoothstep(2.5, 16.0, length(p));
  water = mix(water, vec3(0.74, 0.80, 0.88), distFade * 0.55);

  return water;
}

vec3 shadeSphereEnv(vec3 reflDir, vec3 hitPos, vec3 normal, vec3 rd, vec3 sphereCenter, float t) {
  // If reflected ray points down at the water plane, reflect actual ripples
  vec3 envCol;
  if (reflDir.y < -0.02) {
    float tPlane = -hitPos.y / reflDir.y;
    if (tPlane > 0.0 && tPlane < 30.0) {
      vec2 reflP = hitPos.xz + reflDir.xz * tPlane;
      envCol = shadeWater(reflP, reflDir, sphereCenter, t);
    } else {
      envCol = studioEnv(reflDir);
    }
  } else {
    envCol = studioEnv(reflDir);
  }

  // Signature studio dark core reflection on front-facing chrome surface
  float facing = max(dot(-rd, normal), 0.0);
  float studioDarkCore = smoothstep(0.54, 0.94, facing);
  vec3 darkBackdrop = vec3(0.035, 0.065, 0.115);

  // Bright overhead softbox crown & crisp horizon band
  float topCrown = smoothstep(0.32, 0.85, reflDir.y);
  float horizonRing = exp(-pow((reflDir.y - 0.08) * 6.5, 2.0));

  vec3 chrome = mix(envCol, darkBackdrop, studioDarkCore * 0.92);
  chrome = mix(chrome, vec3(0.98, 0.99, 1.0), topCrown * 0.78);
  chrome += vec3(0.24, 0.28, 0.34) * horizonRing * (1.0 - studioDarkCore * 0.6);

  // Crisp Fresnel metallic rim highlight
  float fresnel = pow(1.0 - facing, 3.2);
  chrome = mix(chrome, vec3(0.95, 0.97, 1.0), fresnel * 0.68);

  return chrome;
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / min(uRes.x, uRes.y);
  float t = uTime;

  // Gentle vertical levitation bob, centered on screen
  float bob = sin(t * 1.05) * 0.028;
  vec3 sphereCenter = vec3(0.0, 0.58 + bob, 0.0);
  float sphereRadius = 0.54;

  // Subtle camera parallax from pointer aimed directly at the drop center
  vec3 ro = vec3(uMouse.x * 0.18, 2.58 + uMouse.y * 0.08, 3.85);
  vec3 target = vec3(0.0, 0.58, 0.0);
  vec3 fwd = normalize(target - ro);
  vec3 right = normalize(cross(fwd, vec3(0.0, 1.0, 0.0)));
  vec3 up = cross(right, fwd);
  vec3 rd = normalize(fwd * 1.48 + right * uv.x + up * uv.y);

  // Intersect ray with water plane (y = 0) + 2 parallax refinement steps
  float tPlane = -ro.y / min(rd.y, -0.001);
  vec2 planeP = ro.xz + rd.xz * tPlane;
  for (int i = 0; i < 2; i++) {
    float h = rippleHeight(planeP, t);
    tPlane = (h - ro.y) / min(rd.y, -0.001);
    planeP = ro.xz + rd.xz * tPlane;
  }

  vec3 col = rd.y < -0.001
    ? shadeWater(planeP, rd, sphereCenter, t)
    : vec3(0.76, 0.82, 0.89);

  // Analytical ray-sphere intersection for crisp anti-aliased chrome sphere
  vec3 oc = ro - sphereCenter;
  float b = dot(oc, rd);
  float c = dot(oc, oc) - sphereRadius * sphereRadius;
  float disc = b * b - c;

  if (disc > -0.02) {
    float tSphere = -b - sqrt(max(disc, 0.0));
    if (tSphere > 0.0) {
      vec3 hitS = ro + rd * tSphere;
      vec3 nS = normalize(hitS - sphereCenter);
      vec3 rS = reflect(rd, nS);
      vec3 sphereCol = shadeSphereEnv(rS, hitS, nS, rd, sphereCenter, t);

      float edgeAA = smoothstep(-0.014, 0.014, disc);
      col = mix(col, sphereCol, edgeAA);
    }
  }

  // Subtle corner vignette for depth without darkening the luminous center
  vec2 screenP = vUv - 0.5;
  float vig = 1.0 - dot(screenP, screenP) * 0.22;
  col *= vig;

  // Gamma / sRGB encode
  col = pow(clamp(col, 0.0, 1.0), vec3(0.96));
  gl_FragColor = vec4(col, 1.0);
}
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  src: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function drawFallback2D(canvas: HTMLCanvasElement): () => void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};

  const render = (): void => {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const bg = ctx.createRadialGradient(w * 0.5, h * 0.52, 20, w * 0.5, h * 0.52, Math.max(w, h) * 0.75);
    bg.addColorStop(0, '#dde6f2');
    bg.addColorStop(0.45, '#b6c4d8');
    bg.addColorStop(1, '#8496b0');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle concentric rings
    for (let i = 1; i <= 5; i += 1) {
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.56, i * w * 0.14, i * h * 0.09, 0, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 18;
      ctx.stroke();
    }

    // Sphere (vertically centered)
    const r = Math.min(w, h) * 0.125;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const sg = ctx.createRadialGradient(cx - r * 0.15, cy - r * 0.35, r * 0.05, cx, cy, r);
    sg.addColorStop(0, '#ffffff');
    sg.addColorStop(0.35, '#0b1422');
    sg.addColorStop(0.75, '#b7c7dc');
    sg.addColorStop(1, '#eef4fb');
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = sg;
    ctx.fill();
  };

  render();
  window.addEventListener('resize', render, { passive: true });
  return () => window.removeEventListener('resize', render);
}

export function initHeroRippleScene(canvas: HTMLCanvasElement): () => void {
  const gl = canvas.getContext('webgl', {
    antialias: false,
    alpha: false,
    depth: false,
    stencil: false,
    powerPreference: 'high-performance',
  });

  if (!gl) {
    return drawFallback2D(canvas);
  }

  const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!vert || !frag) {
    return drawFallback2D(canvas);
  }

  const program = gl.createProgram();
  if (!program) {
    return drawFallback2D(canvas);
  }
  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    return drawFallback2D(canvas);
  }

  gl.useProgram(program);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );
  const aPos = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const uRes = gl.getUniformLocation(program, 'uRes');
  const uTime = gl.getUniformLocation(program, 'uTime');
  const uMouse = gl.getUniformLocation(program, 'uMouse');

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let rafId = 0;
  let isVisible = true;
  const startMs = performance.now();
  let targetMouseX = 0;
  let targetMouseY = 0;
  let mouseX = 0;
  let mouseY = 0;

  const resize = (): void => {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    const w = Math.max(1, Math.floor(rect.width * dpr));
    const h = Math.max(1, Math.floor(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
  };

  const renderFrame = (timeSec: number): void => {
    resize();
    mouseX += (targetMouseX - mouseX) * 0.06;
    mouseY += (targetMouseY - mouseY) * 0.06;

    gl.uniform2f(uRes, canvas.width, canvas.height);
    gl.uniform1f(uTime, timeSec);
    gl.uniform2f(uMouse, mouseX, mouseY);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  const tick = (now: number): void => {
    if (!isVisible || reducedMotionQuery.matches) {
      rafId = 0;
      return;
    }
    renderFrame((now - startMs) / 1000);
    rafId = window.requestAnimationFrame(tick);
  };

  const startOrStatic = (): void => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (reducedMotionQuery.matches) {
      renderFrame(2.4);
      return;
    }
    if (isVisible) {
      rafId = window.requestAnimationFrame(tick);
    }
  };

  const onPointerMove = (e: PointerEvent): void => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    targetMouseX = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    targetMouseY = ((e.clientY - rect.top) / rect.height - 0.5) * -2;
  };

  const visibilityObserver = new IntersectionObserver(
    (entries) => {
      isVisible = entries[0] ? entries[0].isIntersecting : true;
      if (isVisible && !reducedMotionQuery.matches && rafId === 0) {
        rafId = window.requestAnimationFrame(tick);
      } else if (!isVisible && rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    },
    { threshold: 0.02 },
  );

  resize();
  visibilityObserver.observe(canvas);
  window.addEventListener('resize', resize, { passive: true });
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  reducedMotionQuery.addEventListener('change', startOrStatic);
  startOrStatic();

  return () => {
    if (rafId !== 0) window.cancelAnimationFrame(rafId);
    visibilityObserver.disconnect();
    window.removeEventListener('resize', resize);
    window.removeEventListener('pointermove', onPointerMove);
    reducedMotionQuery.removeEventListener('change', startOrStatic);
    gl.deleteBuffer(buf);
    gl.deleteProgram(program);
    gl.deleteShader(vert);
    gl.deleteShader(frag);
  };
}
