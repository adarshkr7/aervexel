#version 300 es
precision highp float;

// Attributeless fullscreen triangle. gl_VertexID drives the three corners, so
// every pass can share a single empty VAO and drawArrays(TRIANGLES, 0, 3).
out vec2 vUv;

void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}
