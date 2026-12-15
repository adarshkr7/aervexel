#version 300 es
precision highp float;
precision highp int;

// 4×4 box summation used three times to collapse the 384×192 ForceTex into a
// 6×3 texture (18 pixels = 288 bytes) for cheap readback.

uniform sampler2D uSrc;
uniform ivec2 uSrcSize;

layout(location = 0) out vec4 outSum;

void main() {
  ivec2 outCoord = ivec2(gl_FragCoord.xy);
  ivec2 base = outCoord * 4;
  vec3 sum = vec3(0.0);
  float maxNuT = 0.0;
  for (int y = 0; y < 4; y++) {
    for (int x = 0; x < 4; x++) {
      ivec2 q = base + ivec2(x, y);
      if (q.x >= uSrcSize.x || q.y >= uSrcSize.y) continue;
      vec4 v = texelFetch(uSrc, q, 0);
      sum += v.xyz;
      maxNuT = max(maxNuT, v.w);
    }
  }
  outSum = vec4(sum, maxNuT);
}
