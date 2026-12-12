#version 300 es
precision highp float;
precision highp int;

// Final viewport pass. AR-ready: solid cells composite the desk camera feed
// from VideoTex, while the flow field owns everything outside the object.

uniform sampler2D uTex2;
uniform sampler2D uDyeTex;
uniform sampler2D uMaskTex;
uniform sampler2D uVideoTex;

uniform vec2 uGridSize;
uniform float uInletSpeed;
uniform int uView;
uniform float uShowGrid;
uniform float uHasVideo;

layout(location = 0) out vec4 outColor;

const vec3 BG = vec3(0.027, 0.043, 0.071);
const vec3 SMOKE = vec3(0.74, 0.93, 1.0);
const vec3 CYAN = vec3(0.18, 0.79, 1.0);
const vec3 AMBER = vec3(1.0, 0.62, 0.22);
const vec3 GOLD = vec3(0.98, 0.83, 0.4);

bool solidAt(ivec2 q) {
  ivec2 m = ivec2(uGridSize) - 1;
  return texelFetch(uMaskTex, clamp(q, ivec2(0), m), 0).r > 0.5;
}

vec4 maskAt(ivec2 q) {
  ivec2 m = ivec2(uGridSize) - 1;
  return texelFetch(uMaskTex, clamp(q, ivec2(0), m), 0);
}

vec2 velAt(ivec2 q) {
  ivec2 m = ivec2(uGridSize) - 1;
  return texelFetch(uTex2, clamp(q, ivec2(0), m), 0).zw;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float smoke = clamp(texelFetch(uDyeTex, p, 0).r, 0.0, 1.0);
  vec2 u = texelFetch(uTex2, p, 0).zw;
  bool solid = solidAt(p);

  vec3 color = BG;

  // Grid hairlines.
  if (uShowGrid > 0.5 && !solid) {
    float gx = step(mod(float(p.x), 32.0), 0.5);
    float gy = step(mod(float(p.y), 32.0), 0.5);
    color += vec3(0.03, 0.05, 0.07) * max(gx, gy);
  }

  if (uView == 0) {
    // Signed vorticity from a central-difference curl.
    vec2 left = velAt(p - ivec2(1, 0));
    vec2 right = velAt(p + ivec2(1, 0));
    vec2 bottom = velAt(p - ivec2(0, 1));
    vec2 top = velAt(p + ivec2(0, 1));
    float omega = 0.5 * ((right.y - left.y) - (top.x - bottom.x));
    float s = tanh(omega * 34.0);
    vec3 tint = s > 0.0 ? AMBER : CYAN;
    color += tint * abs(s) * 0.5;

    float smokeGlow = smoke * (0.6 + 1.0 * smoke);
    color = mix(color, SMOKE, clamp(smokeGlow, 0.0, 0.95));
  } else {
    // Velocity magnitude + reverse-flow wake tint.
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
  }

  // Baseline A ghost: dotted gold edge drawn last, over both the live flow and
  // the current body, so Prototype B can be aligned on top of the pinned outline
  // even when B is slightly larger than A.
  vec4 mask = maskAt(p);
  bool ghostPixel = false;
  if (mask.a > 0.5) {
    bool edge = !(maskAt(p + ivec2(1, 0)).a > 0.5) ||
      !(maskAt(p - ivec2(1, 0)).a > 0.5) ||
      !(maskAt(p + ivec2(0, 1)).a > 0.5) ||
      !(maskAt(p - ivec2(0, 1)).a > 0.5);
    float dash = step(0.5, fract((float(p.x) - float(p.y)) * 0.16));
    ghostPixel = edge && dash > 0.5;
  }

  if (solid) {
    bool rim = !solidAt(p + ivec2(1, 0)) || !solidAt(p - ivec2(1, 0)) ||
      !solidAt(p + ivec2(0, 1)) || !solidAt(p - ivec2(0, 1));
    vec3 body;
    if (uHasVideo > 0.5) {
      // The physical object is re-skinned from the desk camera feed, slightly
      // graded toward the instrument palette. Only solid cells are composited,
      // so the camera pixels can never hide the flow field.
      vec3 cam = texelFetch(uVideoTex, p, 0).rgb;
      float luma = dot(cam, vec3(0.299, 0.587, 0.114));
      cam = mix(vec3(luma), cam, 0.72) * vec3(0.93, 0.98, 1.04);
      body = mix(cam, vec3(0.09, 0.13, 0.19), 0.16);
    } else {
      float hatch = 0.5 + 0.5 * sin((float(p.x) + float(p.y)) * 0.85);
      body = vec3(0.09, 0.13, 0.19) + hatch * 0.018 + smoke * 0.03;
    }
    color = rim ? mix(CYAN, vec3(0.35, 0.85, 1.0), 0.3) : body;
  }

  if (ghostPixel) color = mix(color, GOLD, solid ? 0.62 : 0.72);

  // Subtle vignette keeps the instrument feel without crushing the smoke.
  vec2 uv = (vec2(p) + 0.5) / uGridSize;
  vec2 d = uv - 0.5;
  float vignette = 1.0 - 0.35 * dot(d, d);
  color *= vignette;

  outColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
