#version 300 es
precision highp float;
precision highp int;

// Semi-Lagrangian smoke rake. Manual 4-tap bilinear interpolation via
// texelFetch, so RGBA16F dye never depends on OES_texture_float_linear.

uniform sampler2D uDye;
uniform sampler2D uTex2;
uniform vec2 uGridSize;
uniform float uDt;
uniform float uDecay;

layout(location = 0) out vec4 outDye;

vec4 sampleBilinear(vec2 pos) {
  ivec2 maxIdx = ivec2(uGridSize) - 1;
  vec2 tc = pos - 0.5;
  ivec2 i0 = ivec2(floor(tc));
  vec2 f = tc - vec2(i0);

  ivec2 a = clamp(i0, ivec2(0), maxIdx);
  ivec2 b = clamp(i0 + ivec2(1, 0), ivec2(0), maxIdx);
  ivec2 c = clamp(i0 + ivec2(0, 1), ivec2(0), maxIdx);
  ivec2 d = clamp(i0 + ivec2(1, 1), ivec2(0), maxIdx);

  vec4 va = texelFetch(uDye, a, 0);
  vec4 vb = texelFetch(uDye, b, 0);
  vec4 vc = texelFetch(uDye, c, 0);
  vec4 vd = texelFetch(uDye, d, 0);

  return mix(mix(va, vb, f.x), mix(vc, vd, f.x), f.y);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 macro = texelFetch(uTex2, p, 0);
  vec2 velocity = macro.zw;

  vec2 back = vec2(p) + 0.5 - uDt * velocity;
  vec4 dye = sampleBilinear(back) * uDecay;

  // 7 crisp Marey-style smoke ribbons across the central 70% of the tunnel.
  if (p.x <= 2) {
    float t = (float(p.y) + 0.5) / uGridSize.y;
    for (int k = 0; k < 7; k++) {
      float center = 0.15 + 0.7 * (float(k) + 0.5) / 7.0;
      float distanceCells = abs(t - center) * uGridSize.y;
      if (distanceCells < 0.95) {
        dye.r = max(dye.r, 1.0);
        dye.g = max(dye.g, float(k) / 6.0);
      }
    }
  }

  dye.r = clamp(dye.r, 0.0, 1.4);
  dye.g = clamp(dye.g, 0.0, 1.0);
  outDye = dye;
}
