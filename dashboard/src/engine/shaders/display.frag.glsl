#version 300 es
precision highp float;
precision highp int;

// Final compositing pass. Runs at the canvas' native device-pixel resolution
// while the lattice stays at 384×192 (or 256×128), so the flow field is
// reconstructed with smooth interpolation instead of magnified as blocks.
// Solid cells composite the desk camera feed from VideoTex; the flow field owns
// everything outside the object.

uniform sampler2D uTex2;
uniform sampler2D uDyeTex;
uniform sampler2D uDisplayMaskTex;
uniform sampler2D uVideoTex;

uniform vec2 uGridSize;
uniform vec2 uResolution;
uniform float uInletSpeed;
uniform int uView;
uniform float uShowGrid;
uniform float uHasVideo;

layout(location = 0) out vec4 outColor;

const vec3 BG = vec3(0.027, 0.043, 0.071);
const vec3 SMOKE = vec3(0.84, 0.96, 1.0);
const vec3 CYAN = vec3(0.22, 0.84, 1.0);
const vec3 AMBER = vec3(1.0, 0.65, 0.25);
const vec3 GOLD = vec3(0.98, 0.83, 0.4);

ivec2 gridMax() {
  return ivec2(uGridSize) - 1;
}

vec4 texelAt(sampler2D tex, ivec2 q) {
  return texelFetch(tex, clamp(q, ivec2(0), gridMax()), 0);
}

/**
 * Smooth reconstruction in cell-centre coordinates. `g` is measured in grid
 * cells with cell (x, y) centred at (x + 0.5, y + 0.5). The smoothstep weights
 * remove the creases that plain bilinear upsampling leaves on a 5× magnified
 * field, at the cost of four texel fetches. RGBA32F velocity is NEAREST-only on
 * devices without OES_texture_float_linear, so this is done by hand.
 */
vec4 sampleSmooth(sampler2D tex, vec2 g) {
  vec2 c = g - 0.5;
  vec2 base = floor(c);
  vec2 f = c - base;
  // Quintic C2 Hermite interpolation eliminates bilinear/cubic creases in wakes.
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  ivec2 i = ivec2(base);
  vec4 a = texelAt(tex, i);
  vec4 b = texelAt(tex, i + ivec2(1, 0));
  vec4 d = texelAt(tex, i + ivec2(0, 1));
  vec4 e = texelAt(tex, i + ivec2(1, 1));
  return mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 bgUv = gl_FragCoord.xy / max(uResolution, vec2(1.0));
  float viewAspect = uResolution.x / max(uResolution.y, 1.0);
  float gridAspect = uGridSize.x / max(uGridSize.y, 1.0);
  vec2 fitScale = viewAspect < gridAspect
    ? vec2(1.0, viewAspect / gridAspect)
    : vec2(gridAspect / viewAspect, 1.0);
  vec2 tunnelUv = (bgUv - 0.5) / fitScale + 0.5;
  bool inTunnel = all(greaterThanEqual(tunnelUv, vec2(0.0))) && all(lessThanEqual(tunnelUv, vec2(1.0)));
  vec2 g = tunnelUv * uGridSize;
  vec2 gClamped = clamp(tunnelUv, vec2(0.0), vec2(1.0)) * uGridSize;

  float smoke = inTunnel ? clamp(sampleSmooth(uDyeTex, gClamped).r, 0.0, 1.0) : 0.0;

  // uDisplayMaskTex is a CPU-blurred copy of the binary lattice mask (σ ≈ 1.2
  // cells), so hardware LINEAR sampling yields a continuous silhouette contour
  // instead of the 384-wide lattice staircase. R = solid, A = Baseline A.
  vec2 maskUv = clamp(tunnelUv, vec2(0.0), vec2(1.0));
  vec4 mask = inTunnel ? texture(uDisplayMaskTex, maskUv) : vec4(0.0);
  float coverage = inTunnel ? clamp(mask.r, 0.0, 1.0) : 0.0;

  vec2 centered = bgUv - 0.5;
  float radialGlow = exp(-dot(centered * vec2(1.1, 1.45), centered * vec2(1.1, 1.45)) * 2.2);
  vec3 color = mix(vec3(0.032, 0.088, 0.24), vec3(0.075, 0.23, 0.54), radialGlow);
  // Subtle diagonal liquid-glass sheen across the sapphire tunnel canvas
  float sheen = smoothstep(-0.35, 0.55, bgUv.x * 0.65 + bgUv.y * 0.35);
  color += vec3(0.015, 0.055, 0.14) * sheen;

  // Cell-aligned lattice hairlines, kept one device pixel wide at any zoom.
  if (uShowGrid > 0.5) {
    vec2 lattice = g / 32.0;
    vec2 dist = abs(fract(lattice - 0.5) - 0.5) / max(fwidth(lattice), vec2(1e-5));
    float line = 1.0 - min(min(dist.x, dist.y), 1.0);
    float gridStrength = inTunnel ? 1.0 : 0.45;
    color += vec3(0.06, 0.14, 0.28) * line * gridStrength * (1.0 - coverage);
  }

  // Crisp subtle boundary hairline along the top/bottom/side edges of the 2:1 tunnel channel
  if (!inTunnel) {
    vec2 wallDist = abs(tunnelUv - clamp(tunnelUv, vec2(0.0), vec2(1.0))) * uGridSize;
    float edgeGlow = exp(-min(wallDist.x, wallDist.y) * 0.6);
    color += vec3(0.08, 0.22, 0.44) * edgeGlow * 0.35;
  }

  if (inTunnel) {
    if (uView == 0) {
      // Signed vorticity from a central-difference curl of the smooth field.
      const float h = 1.0;
      vec2 left = sampleSmooth(uTex2, gClamped - vec2(h, 0.0)).zw;
      vec2 right = sampleSmooth(uTex2, gClamped + vec2(h, 0.0)).zw;
      vec2 bottom = sampleSmooth(uTex2, gClamped - vec2(0.0, h)).zw;
      vec2 top = sampleSmooth(uTex2, gClamped + vec2(0.0, h)).zw;
      float omega = 0.5 * ((right.y - left.y) - (top.x - bottom.x));
      float s = tanh(omega * 34.0);
      vec3 tint = s > 0.0 ? AMBER : CYAN;
      color += tint * abs(s) * 0.5;

      float smokeGlow = smoke * (0.6 + 1.0 * smoke);
      color = mix(color, SMOKE, clamp(smokeGlow, 0.0, 0.95));
    } else if (uView == 1) {
      // Velocity magnitude + reverse-flow wake tint.
      vec2 u = sampleSmooth(uTex2, gClamped).zw;
      float speed = length(u);
      float norm = clamp(speed / max(1.25 * uInletSpeed, 1e-4), 0.0, 1.6);
      vec3 ramp = mix(vec3(0.012, 0.026, 0.05), vec3(0.06, 0.24, 0.36), smoothstep(0.0, 0.9, norm));
      ramp = mix(ramp, vec3(0.55, 0.86, 0.98), smoothstep(0.9, 1.6, norm));
      color = mix(color, ramp, 0.24 + 0.46 * clamp(norm, 0.0, 1.0));
      color = mix(color, SMOKE, smoke * 0.24);

      if (u.x < -0.0015) {
        float bleed = clamp(-u.x / (0.5 * max(uInletSpeed, 1e-4)), 0.0, 1.0);
        color = mix(color, vec3(0.82, 0.18, 0.38), 0.10 + 0.32 * bleed);
      }
    } else {
      // Isothermal pressure coefficient c_p referenced to far-field outlet density
      // (cancels mean channel pressurization from the Zou-He inlet ramp).
      int rx = max(0, int(uGridSize.x) - 24);
      int ryBot = min(int(uGridSize.y) - 1, 10);
      int ryTop = max(0, int(uGridSize.y) - 11);
      float rhoRef = 0.5 * (texelAt(uTex2, ivec2(rx, ryBot)).g + texelAt(uTex2, ivec2(rx, ryTop)).g);
      float rho = sampleSmooth(uTex2, gClamped).g;
      float qDyn = max(0.5 * uInletSpeed * uInletSpeed, 1e-5);
      float cp = ((rho - rhoRef) / 3.0) / qDyn;
      float s = tanh(cp * 0.65);
      vec3 neutral = vec3(0.035, 0.06, 0.11);
      vec3 suction = mix(neutral, vec3(0.16, 0.72, 0.98), clamp(-s, 0.0, 1.0));
      vec3 stagnation = mix(neutral, vec3(0.98, 0.44, 0.20), clamp(s, 0.0, 1.0));
      color = s >= 0.0 ? stagnation : suction;

      float contourVal = cp * 2.0;
      float isoDist = abs(fract(contourVal - 0.5) - 0.5) / max(fwidth(contourVal), 1e-4);
      float isoLine = 1.0 - min(isoDist, 1.0);
      color += vec3(0.12, 0.16, 0.22) * isoLine * 0.6;
      color = mix(color, SMOKE, smoke * 0.22);
    }

    // Baseline A ghost: the 0.5 iso-contour of the pinned mask, dashed in
    // continuous grid space so the dashes stay square at native resolution.
    float ghost = 0.0;
    if (mask.a > 0.001) {
      float band = 1.0 - smoothstep(0.04, 0.16, abs(mask.a - 0.5));
      float dash = step(0.5, fract((gClamped.x - gClamped.y) * 0.16));
      ghost = band * dash;
    }

    // Anti-aliased silhouette: the blurred coverage doubles as edge coverage, so
    // object edges are continuous at native resolution rather than cell steps.
    float bodyMix = smoothstep(0.34, 0.48, coverage);
    if (bodyMix > 0.0) {
      vec3 body;
      if (uHasVideo > 0.5) {
        // The physical object is re-skinned from the desk camera feed, slightly
        // graded toward the instrument palette. Only solid cells are composited,
        // so the camera pixels can never hide the flow field.
        vec3 cam = texture(uVideoTex, maskUv).rgb;
        float luma = dot(cam, vec3(0.299, 0.587, 0.114));
        cam = mix(vec3(luma), cam, 0.72) * vec3(0.93, 0.98, 1.04);
        body = mix(cam, vec3(0.09, 0.13, 0.19), 0.16);
      } else {
        float hatch = 0.5 + 0.5 * sin((gClamped.x + gClamped.y) * 0.85);
        body = vec3(0.09, 0.13, 0.19) + hatch * 0.018 + smoke * 0.03;
      }

      float rim = smoothstep(0.50, 0.58, coverage) * (1.0 - smoothstep(0.62, 0.74, coverage));
      color = mix(color, body, bodyMix);
      color = mix(color, mix(CYAN, vec3(0.35, 0.85, 1.0), 0.3), rim * 0.9);
    }

    if (ghost > 0.0) color = mix(color, GOLD, ghost * (0.62 + 0.1 * bodyMix));
  }

  // Subtle vignette keeps the instrument feel without crushing the smoke.
  vec2 d = bgUv - 0.5;
  float vignette = 1.0 - 0.3 * dot(d, d);
  color *= vignette;

  // One-LSB dither breaks up 8-bit banding in the wide smoke gradients while
  // leaving every readout colour untouched.
  color += (hash12(gl_FragCoord.xy) - 0.5) * (1.0 / 255.0);

  outColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
