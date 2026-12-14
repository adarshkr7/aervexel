#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uParticles;
uniform sampler2D uTex2;
uniform sampler2D uMaskTex;
uniform vec2 uGridSize;
uniform float uDt;
uniform float uInit;
uniform float uFrame;

layout(location = 0) out vec4 outParticle;

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 sampleVel(vec2 g) {
  vec2 maxIdx = uGridSize - 1.0;
  vec2 c = clamp(g - 0.5, vec2(0.0), maxIdx);
  ivec2 i = ivec2(floor(c));
  ivec2 i1 = min(i + 1, ivec2(maxIdx));
  vec2 f = c - vec2(i);
  vec2 a = texelFetch(uTex2, i, 0).zw;
  vec2 b = texelFetch(uTex2, ivec2(i1.x, i.y), 0).zw;
  vec2 d = texelFetch(uTex2, ivec2(i.x, i1.y), 0).zw;
  vec2 e = texelFetch(uTex2, i1, 0).zw;
  return mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
}

bool solidAt(vec2 g) {
  ivec2 q = clamp(ivec2(floor(g)), ivec2(0), ivec2(uGridSize) - 1);
  return texelFetch(uMaskTex, q, 0).r > 0.5;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float r1 = hash13(vec3(vec2(p), uFrame * 0.17 + 1.3));
  float r2 = hash13(vec3(vec2(p), uFrame * 0.31 + 7.9));
  float r3 = hash13(vec3(vec2(p), uFrame * 0.43 + 19.7));

  if (uInit > 0.5) {
    vec2 pos = vec2(2.0 + r1 * (uGridSize.x - 10.0), 4.0 + r2 * (uGridSize.y - 8.0));
    float maxAge = 460.0 + r3 * 220.0;
    outParticle = vec4(pos, r2 * maxAge * 0.85, maxAge);
    return;
  }

  vec4 st = texelFetch(uParticles, p, 0);
  vec2 pos = st.xy;
  float age = st.z + 1.0;
  float maxAge = max(st.w, 40.0);

  // RK2 midpoint advection in lattice coordinates.
  vec2 v1 = sampleVel(pos);
  vec2 mid = pos + 0.5 * uDt * v1;
  vec2 v2 = sampleVel(mid);
  vec2 next = pos + uDt * v2;

  bool outOfBounds =
    next.x < 0.5 ||
    next.x >= uGridSize.x - 1.5 ||
    next.y < 1.0 ||
    next.y >= uGridSize.y - 1.0;

  if (age >= maxAge || outOfBounds || solidAt(next)) {
    // Respawn along inlet rake + full height band so smoke & shear layers stay seeded.
    float rx = 1.0 + r1 * 5.0;
    float ry = (0.06 + 0.88 * r2) * uGridSize.y;
    outParticle = vec4(rx, ry, 0.0, 460.0 + r3 * 220.0);
    return;
  }

  outParticle = vec4(next, age, maxAge);
}
