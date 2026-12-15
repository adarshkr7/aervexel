#version 300 es
precision highp float;
precision highp int;

// Fused D2Q9 pass:
//   pull-stream + free-slip + halfway bounce-back / Bouzidi curved IBB + Zou-He inlet +
//   Zou-He fixed-density pressure outlet + 16-cell sponge + MRT / BGK +
//   wall-safe Smagorinsky + pressure-offset Ladd momentum exchange.
//
// Outputs (MRT):
//   location 0 → Tex0 = (f0, f1, f2, f3)
//   location 1 → Tex1 = (f4, f5, f6, f7)
//   location 2 → Tex2 = (f8, rho, ux, uy)
//   location 3 → Force = (Fx, Fy, isWallAdjacent, 0)

uniform sampler2D uTex0;
uniform sampler2D uTex1;
uniform sampler2D uTex2;
uniform sampler2D uMaskTex;
uniform sampler2D uIbbTex0;
uniform sampler2D uIbbTex1;

uniform vec2 uGridSize;
uniform float uInletSpeed;
uniform float uPerturb;
uniform float uTau0;
uniform float uSmagorinsky;
uniform float uSmagorinskyCs;
uniform float uMrt;
uniform float uIbb;
uniform float uComputeForces;

layout(location = 0) out vec4 outTex0;
layout(location = 1) out vec4 outTex1;
layout(location = 2) out vec4 outTex2;
layout(location = 3) out vec4 outForce;

const int OPP[9] = int[9](0, 3, 4, 1, 2, 7, 8, 5, 6);
const int MIRROR_Y[9] = int[9](0, 1, 4, 3, 2, 8, 7, 6, 5);
const ivec2 C[9] = ivec2[9](
  ivec2(0, 0), ivec2(1, 0), ivec2(0, 1), ivec2(-1, 0), ivec2(0, -1),
  ivec2(1, 1), ivec2(-1, 1), ivec2(-1, -1), ivec2(1, -1));
const float W[9] = float[9](
  4.0 / 9.0, 1.0 / 9.0, 1.0 / 9.0, 1.0 / 9.0, 1.0 / 9.0,
  1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0);

const float TAU_FLOOR = 0.515;
const float TAU_SPONGE = 1.6;
const float RHO0 = 1.0;
const float RHO_MIN = 0.7;
const float RHO_MAX = 1.3;
const float SPEED_LIMIT = 0.35;
const int SPONGE_CELLS = 16;

bool inBounds(ivec2 q, ivec2 size) {
  return q.x >= 0 && q.y >= 0 && q.x < size.x && q.y < size.y;
}

bool solidAt(ivec2 q) {
  return texelFetch(uMaskTex, q, 0).r > 0.5;
}

float popAt(ivec2 q, int i) {
  if (i < 4) return texelFetch(uTex0, q, 0)[i];
  if (i < 8) return texelFetch(uTex1, q, 0)[i - 4];
  return texelFetch(uTex2, q, 0).x;
}

float ibbFrac(ivec2 q, int kOut) {
  // kOut is in 1..8 pointing from fluid node q toward the solid neighbor.
  if (kOut <= 4) return texelFetch(uIbbTex0, q, 0)[kOut - 1];
  return texelFetch(uIbbTex1, q, 0)[kOut - 5];
}

vec3 clampMacro(vec3 macro) {
  float rho = clamp(macro.x, RHO_MIN, RHO_MAX);
  vec2 u = macro.yz;
  float speed = length(u);
  if (speed > SPEED_LIMIT) u *= SPEED_LIMIT / max(speed, 1e-8);
  return vec3(rho, u);
}

void computeEquilibrium(vec3 macro, out float eq[9]) {
  float rho = macro.x;
  vec2 u = macro.yz;
  float usq = dot(u, u);
  for (int i = 0; i < 9; i++) {
    float cu = float(C[i].x) * u.x + float(C[i].y) * u.y;
    eq[i] = W[i] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * usq);
  }
}

void writePopulations(float f[9], vec3 macro, vec4 force) {
  outTex0 = vec4(f[0], f[1], f[2], f[3]);
  outTex1 = vec4(f[4], f[5], f[6], f[7]);
  outTex2 = vec4(f[8], macro.x, macro.yz);
  outForce = force;
}

void writeRest() {
  outTex0 = vec4(W[0], W[1], W[2], W[3]);
  outTex1 = vec4(W[4], W[5], W[6], W[7]);
  outTex2 = vec4(W[8], RHO0, 0.0, 0.0);
  outForce = vec4(0.0);
}

void main() {
  ivec2 size = ivec2(uGridSize);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 mask = texelFetch(uMaskTex, p, 0);
  bool currSolid = mask.r > 0.5;

  // 1. Solid cell: hold equilibrium at rest, no momentum exchange.
  if (currSolid) {
    writeRest();
    return;
  }

  // 2. Fresh node: prevSolid && !currSolid → 8-neighbor equilibrium refill.
  if (mask.g > 0.5) {
    float rhoSum = 0.0;
    vec2 uSum = vec2(0.0);
    float validCount = 0.0;
    for (int i = 1; i < 9; i++) {
      ivec2 q = p + C[i];
      if (!inBounds(q, size)) continue;
      vec4 nMask = texelFetch(uMaskTex, q, 0);
      if (nMask.r > 0.5 || nMask.g > 0.5) continue;
      vec4 nMacro = texelFetch(uTex2, q, 0);
      rhoSum += nMacro.g;
      uSum += nMacro.zw;
      validCount += 1.0;
    }

    float rho = 1.0;
    vec2 u = vec2(0.0);
    if (validCount > 0.0) {
      rho = clamp(rhoSum / validCount, 0.8, 1.2);
      u = uSum / validCount;
      float speed = length(u);
      if (speed > 0.12) u *= 0.12 / max(speed, 1e-8);
    }

    vec3 macro = vec3(rho, u);
    float eq[9];
    computeEquilibrium(macro, eq);
    writePopulations(eq, macro, vec4(0.0));
    return;
  }

  // 3. Pull-streaming with free-slip walls and halfway bounce-back.
  float f[9];
  for (int i = 0; i < 9; i++) {
    ivec2 q = p - C[i];

    if (q.y < 0 || q.y >= size.y) {
      // Free-slip: reflect the y-component about the wall plane.
      int mi = MIRROR_Y[i];
      ivec2 qm = ivec2(clamp(p.x - C[i].x, 0, size.x - 1), p.y);
      f[i] = solidAt(qm) ? popAt(p, OPP[i]) : popAt(qm, mi);
    } else if (q.x < 0 || q.x >= size.x) {
      // Inlet / outlet handled explicitly below.
      f[i] = W[i];
    } else if (solidAt(q)) {
      int kOut = OPP[i];
      if (uIbb > 0.5) {
        float qf = clamp(ibbFrac(p, kOut), 0.02, 1.0);
        if (qf < 0.5) {
          ivec2 pf2 = p + C[i];
          if (inBounds(pf2, size) && !solidAt(pf2)) {
            f[i] = 2.0 * qf * popAt(p, kOut) + (1.0 - 2.0 * qf) * popAt(pf2, kOut);
          } else {
            f[i] = popAt(p, kOut);
          }
        } else {
          float inv2q = 0.5 / qf;
          f[i] = inv2q * popAt(p, kOut) + (1.0 - inv2q) * popAt(p, i);
        }
      } else {
        // Halfway bounce-back from the current cell's opposite population.
        f[i] = popAt(p, kOut);
      }
    } else {
      f[i] = popAt(q, i);
    }
  }

  // 4a. Zou-He velocity inlet at x = 0 (u = (uInlet, uyPerturb)).
  float rhoIn = 1.0;
  float uyIn = 0.0;
  if (p.x == 0) {
    uyIn = uPerturb * sin(3.14159265 * float(p.y) / max(uGridSize.y, 1.0));
    float denom = max(1.0 - uInletSpeed, 1e-4);
    rhoIn = (f[0] + f[2] + f[4] + 2.0 * (f[3] + f[6] + f[7])) / denom;
    float vyDiff = 0.5 * (f[2] - f[4]);
    f[1] = f[3] + (2.0 / 3.0) * rhoIn * uInletSpeed;
    f[5] = f[7] - vyDiff + (1.0 / 6.0) * rhoIn * uInletSpeed + 0.5 * rhoIn * uyIn;
    f[8] = f[6] + vyDiff + (1.0 / 6.0) * rhoIn * uInletSpeed - 0.5 * rhoIn * uyIn;
  }

  // 4b. Zou-He non-reflecting pressure outlet at x = Nx - 1 (rhoOut = 1.0).
  // Anchoring outlet pressure prevents excess mass from building back-pressure
  // and stalling the flow when inlet speed is raised mid-run.
  if (p.x == size.x - 1) {
    float rhoOut = RHO0;
    float uxOut = clamp(
      -1.0 + (f[0] + f[2] + f[4] + 2.0 * (f[1] + f[5] + f[8])) / rhoOut,
      -0.05,
      SPEED_LIMIT
    );
    float vyDiff = 0.5 * (f[2] - f[4]);
    f[3] = f[1] - (2.0 / 3.0) * rhoOut * uxOut;
    f[6] = f[8] - vyDiff - (1.0 / 6.0) * rhoOut * uxOut;
    f[7] = f[5] + vyDiff - (1.0 / 6.0) * rhoOut * uxOut;
  }

  // 5. Macroscopic moments and safety clamps.
  float rho = f[0] + f[1] + f[2] + f[3] + f[4] + f[5] + f[6] + f[7] + f[8];
  float ux = ((f[1] + f[5] + f[8]) - (f[3] + f[6] + f[7])) / max(rho, 1e-6);
  float uy = ((f[2] + f[5] + f[6]) - (f[4] + f[7] + f[8])) / max(rho, 1e-6);

  if (p.x == 0) {
    rho = rhoIn;
    ux = uInletSpeed;
    uy = uyIn;
  }

  vec3 macro = clampMacro(vec3(rho, ux, uy));

  // 6. Equilibrium, wall-adjacency test, sponge ramp, Smagorinsky collision.
  float eq[9];
  computeEquilibrium(macro, eq);

  bool wallAdjacent = false;
  for (int i = 1; i < 9; i++) {
    ivec2 q = p + C[i];
    if (inBounds(q, size) && solidAt(q)) {
      wallAdjacent = true;
      break;
    }
  }

  float ramp = clamp(
    float(p.x - (size.x - 1 - SPONGE_CELLS)) / float(SPONGE_CELLS),
    0.0,
    1.0);
  float tauBase = mix(max(uTau0, TAU_FLOOR), TAU_SPONGE, ramp * ramp);

  float tauEff = tauBase;
  if (!wallAdjacent && uSmagorinsky > 0.5) {
    float pxx = 0.0;
    float pyy = 0.0;
    float pxy = 0.0;
    for (int i = 1; i < 9; i++) {
      float neq = f[i] - eq[i];
      float cx = float(C[i].x);
      float cy = float(C[i].y);
      pxx += neq * cx * cx;
      pyy += neq * cy * cy;
      pxy += neq * cx * cy;
    }
    float cs = clamp(uSmagorinskyCs, 0.05, 0.30);
    float frobenius = sqrt(pxx * pxx + pyy * pyy + 2.0 * pxy * pxy);
    float t2 = tauBase * tauBase +
      18.0 * sqrt(2.0) * cs * cs * frobenius / max(macro.x, 1e-6);
    tauEff = 0.5 * (tauBase + sqrt(max(t2, tauBase * tauBase)));
  }

  float invTau = 1.0 / max(tauEff, 0.5 + 1e-4);
  float post[9];
  if (uMrt > 0.5) {
    // Orthogonal D2Q9 MRT collision (Lallemand & Luo 2000) in exact lattice order
    // [0:(0,0), 1:(1,0), 2:(0,1), 3:(-1,0), 4:(0,-1), 5:(1,1), 6:(-1,1), 7:(-1,-1), 8:(1,-1)].
    float f13 = f[1] + f[3];
    float f24 = f[2] + f[4];
    float f57 = f[5] + f[7];
    float f68 = f[6] + f[8];
    float axisSum = f13 + f24;
    float diagSum = f57 + f68;

    float m0 = f[0] + axisSum + diagSum;
    float m1 = -4.0 * f[0] - axisSum + 2.0 * diagSum;
    float m2 = 4.0 * f[0] - 2.0 * axisSum + diagSum;
    float m3 = (f[1] - f[3]) + (f[5] - f[6] - f[7] + f[8]);
    float m4 = -2.0 * (f[1] - f[3]) + (f[5] - f[6] - f[7] + f[8]);
    float m5 = (f[2] - f[4]) + (f[5] + f[6] - f[7] - f[8]);
    float m6 = -2.0 * (f[2] - f[4]) + (f[5] + f[6] - f[7] - f[8]);
    float m7 = f13 - f24;
    float m8 = f57 - f68;

    float rhoM = macro.x;
    float uxM = macro.y;
    float uyM = macro.z;
    float u2 = uxM * uxM + uyM * uyM;
    float jx = rhoM * uxM;
    float jy = rhoM * uyM;

    float meq1 = rhoM * (-2.0 + 3.0 * u2);
    float meq2 = rhoM * (1.0 - 3.0 * u2);
    float meq4 = -jx;
    float meq6 = -jy;
    float meq7 = rhoM * (uxM * uxM - uyM * uyM);
    float meq8 = rhoM * uxM * uyM;

    // Ghost-mode relaxation rates: attenuate acoustic bulk oscillations (s_e)
    // and checkerboard modes while keeping shear viscosity strictly at 1 / tauEff.
    float se = 0.85;
    float seps = 1.4;
    float sq = 1.2;

    float mp0 = m0 / 9.0;
    float mp1 = (m1 - se * (m1 - meq1)) / 36.0;
    float mp2 = (m2 - seps * (m2 - meq2)) / 36.0;
    float mp3 = jx / 6.0;
    float mp4 = (m4 - sq * (m4 - meq4)) / 12.0;
    float mp5 = jy / 6.0;
    float mp6 = (m6 - sq * (m6 - meq6)) / 12.0;
    float mp7 = (m7 - invTau * (m7 - meq7)) / 4.0;
    float mp8 = (m8 - invTau * (m8 - meq8)) / 4.0;

    post[0] = clamp(mp0 - 4.0 * mp1 + 4.0 * mp2, 0.0, 2.0);
    post[1] = clamp(mp0 - mp1 - 2.0 * mp2 + mp3 - 2.0 * mp4 + mp7, 0.0, 2.0);
    post[2] = clamp(mp0 - mp1 - 2.0 * mp2 + mp5 - 2.0 * mp6 - mp7, 0.0, 2.0);
    post[3] = clamp(mp0 - mp1 - 2.0 * mp2 - mp3 + 2.0 * mp4 + mp7, 0.0, 2.0);
    post[4] = clamp(mp0 - mp1 - 2.0 * mp2 - mp5 + 2.0 * mp6 - mp7, 0.0, 2.0);
    post[5] = clamp(mp0 + 2.0 * mp1 + mp2 + mp3 + mp4 + mp5 + mp6 + mp8, 0.0, 2.0);
    post[6] = clamp(mp0 + 2.0 * mp1 + mp2 - mp3 - mp4 + mp5 + mp6 - mp8, 0.0, 2.0);
    post[7] = clamp(mp0 + 2.0 * mp1 + mp2 - mp3 - mp4 - mp5 - mp6 + mp8, 0.0, 2.0);
    post[8] = clamp(mp0 + 2.0 * mp1 + mp2 + mp3 + mp4 - mp5 - mp6 - mp8, 0.0, 2.0);
  } else {
    for (int i = 0; i < 9; i++) {
      post[i] = clamp(f[i] - invTau * (f[i] - eq[i]), 0.0, 2.0);
    }
  }

  // 7. Pressure-offset-corrected Ladd momentum exchange + eddy-viscosity telemetry.
  // .xy = force (Fx, Fy), .z = nu_t for domain mean, .w = nu_t for domain peak.
  float nuT = (!wallAdjacent && uSmagorinsky > 0.5 && ramp <= 0.001)
    ? max((tauEff - tauBase) / 3.0, 0.0)
    : 0.0;
  vec4 force = vec4(0.0, 0.0, nuT, nuT);
  if (uComputeForces > 0.5) {
    vec2 F = vec2(0.0);
    for (int i = 1; i < 9; i++) {
      ivec2 q = p + C[i];
      if (inBounds(q, size) && solidAt(q)) {
        if (uIbb > 0.5) {
          F += (post[i] + f[OPP[i]] - 2.0 * W[i] * RHO0) * vec2(C[i]);
        } else {
          F += 2.0 * (post[i] - W[i] * RHO0) * vec2(C[i]);
        }
      }
    }
    force = vec4(F, nuT, nuT);
  }

  writePopulations(post, macro, force);
}
