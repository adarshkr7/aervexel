#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uParticles;
uniform sampler2D uTex2;
uniform vec2 uGridSize;
uniform float uInletSpeed;
uniform float uPointSize;

out float vAlpha;
out float vSpeed;

void main() {
  int ix = gl_VertexID & 63;
  int iy = gl_VertexID >> 6;
  vec4 st = texelFetch(uParticles, ivec2(ix, iy), 0);

  ivec2 q = clamp(ivec2(floor(st.xy)), ivec2(0), ivec2(uGridSize) - 1);
  vec2 u = texelFetch(uTex2, q, 0).zw;
  vSpeed = length(u) / max(uInletSpeed, 1e-4);

  float life = clamp(st.z / max(st.w, 1.0), 0.0, 1.0);
  vAlpha = sin(life * 3.14159265) * 0.88;

  vec2 ndc = (st.xy / uGridSize) * 2.0 - 1.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
  gl_PointSize = uPointSize;
}
