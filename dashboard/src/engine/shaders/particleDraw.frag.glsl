#version 300 es
precision highp float;

in float vAlpha;
in float vSpeed;

layout(location = 0) out vec4 outColor;

void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  float soft = (1.0 - d * d);
  vec3 slowCol = vec3(0.30, 0.93, 0.93);
  vec3 fastCol = vec3(0.75, 0.95, 0.52);
  vec3 col = mix(slowCol, fastCol, clamp((vSpeed - 0.95) * 1.4, 0.0, 1.0));
  outColor = vec4(col, soft * vAlpha);
}
