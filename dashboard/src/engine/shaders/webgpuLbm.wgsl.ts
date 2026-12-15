export const LBM_STEP_WGSL = /* wgsl */ `
struct SimParams {
  width: u32,
  height: u32,
  cellCount: u32,
  flags: u32,       // bit0: smag, bit1: mrt, bit2: ibb, bit3: computeForces
  inletSpeed: f32,
  perturb: f32,
  tau0: f32,
  smagCs: f32,
};

@group(0) @binding(0) var<uniform> u: SimParams;
@group(0) @binding(1) var<storage, read> fIn: array<f32>;
@group(0) @binding(2) var<storage, read_write> fOut: array<f32>;
@group(0) @binding(3) var<storage, read_write> macroBuf: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> maskBuf: array<u32>;
@group(0) @binding(5) var<storage, read> ibb0Buf: array<u32>;
@group(0) @binding(6) var<storage, read> ibb1Buf: array<u32>;
@group(0) @binding(7) var<storage, read_write> forceBuf: array<vec4<f32>>;

const OPP = array<u32, 9>(0u, 3u, 4u, 1u, 2u, 7u, 8u, 5u, 6u);
const MIRROR_Y = array<u32, 9>(0u, 1u, 4u, 3u, 2u, 8u, 7u, 6u, 5u);
const CX = array<i32, 9>(0, 1, 0, -1, 0, 1, -1, -1, 1);
const CY = array<i32, 9>(0, 0, 1, 0, -1, 1, 1, -1, -1);
const W = array<f32, 9>(
  4.0 / 9.0, 1.0 / 9.0, 1.0 / 9.0, 1.0 / 9.0, 1.0 / 9.0,
  1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0
);

const TAU_FLOOR: f32 = 0.515;
const TAU_SPONGE: f32 = 1.6;
const SPONGE_CELLS: f32 = 16.0;
const RHO0: f32 = 1.0;

fn idx(x: i32, y: i32) -> u32 {
  return u32(y) * u.width + u32(x);
}

fn inBounds(x: i32, y: i32) -> bool {
  return x >= 0 && y >= 0 && x < i32(u.width) && y < i32(u.height);
}

fn solidAt(x: i32, y: i32) -> bool {
  return (maskBuf[idx(x, y)] & 1u) != 0u;
}

fn popAt(cellIdx: u32, dir: u32) -> f32 {
  return fIn[dir * u.cellCount + cellIdx];
}

fn ibbFrac(cellIdx: u32, kOut: u32) -> f32 {
  if (kOut <= 4u) {
    let shift = (kOut - 1u) * 8u;
    return f32((ibb0Buf[cellIdx] >> shift) & 0xffu) / 255.0;
  }
  let shift = (kOut - 5u) * 8u;
  return f32((ibb1Buf[cellIdx] >> shift) & 0xffu) / 255.0;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= u.width || gid.y >= u.height) {
    return;
  }
  let px = i32(gid.x);
  let py = i32(gid.y);
  let pIdx = idx(px, py);
  let mFlags = maskBuf[pIdx];
  let currSolid = (mFlags & 1u) != 0u;
  let prevSolid = (mFlags & 2u) != 0u;

  if (currSolid) {
    for (var i = 0u; i < 9u; i++) {
      fOut[i * u.cellCount + pIdx] = W[i];
    }
    macroBuf[pIdx] = vec4<f32>(RHO0, 0.0, 0.0, 0.0);
    forceBuf[pIdx] = vec4<f32>(0.0);
    return;
  }

  // Fresh node refill: prevSolid && !currSolid
  if (prevSolid) {
    var rhoSum: f32 = 0.0;
    var uSum = vec2<f32>(0.0);
    var validCount: f32 = 0.0;
    for (var i = 1u; i < 9u; i++) {
      let qx = px + CX[i];
      let qy = py + CY[i];
      if (!inBounds(qx, qy)) { continue; }
      let qIdx = idx(qx, qy);
      let qFlags = maskBuf[qIdx];
      if ((qFlags & 3u) != 0u) { continue; }
      let nm = macroBuf[qIdx];
      rhoSum += nm.x;
      uSum += nm.yz;
      validCount += 1.0;
    }
    var rho = RHO0;
    var vel = vec2<f32>(0.0);
    if (validCount > 0.0) {
      rho = clamp(rhoSum / validCount, 0.8, 1.2);
      vel = uSum / validCount;
      let spd = length(vel);
      if (spd > 0.12) { vel *= 0.12 / max(spd, 1e-8); }
    }
    let usq = dot(vel, vel);
    for (var i = 0u; i < 9u; i++) {
      let cu = f32(CX[i]) * vel.x + f32(CY[i]) * vel.y;
      fOut[i * u.cellCount + pIdx] = W[i] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * usq);
    }
    macroBuf[pIdx] = vec4<f32>(rho, vel.x, vel.y, 0.0);
    forceBuf[pIdx] = vec4<f32>(0.0);
    return;
  }

  let useIbb = (u.flags & 4u) != 0u;
  var f: array<f32, 9>;
  f[0] = popAt(pIdx, 0u);
  for (var i = 1u; i < 9u; i++) {
    let qx = px - CX[i];
    let qy = py - CY[i];
    if (qy < 0 || qy >= i32(u.height)) {
      let mi = MIRROR_Y[i];
      let qmx = clamp(px - CX[i], 0, i32(u.width) - 1);
      if (solidAt(qmx, py)) {
        f[i] = popAt(pIdx, OPP[i]);
      } else {
        f[i] = popAt(idx(qmx, py), mi);
      }
    } else if (qx < 0 || qx >= i32(u.width)) {
      f[i] = W[i];
    } else if (solidAt(qx, qy)) {
      let kOut = OPP[i];
      if (useIbb) {
        let qf = clamp(ibbFrac(pIdx, kOut), 0.02, 1.0);
        if (qf < 0.5) {
          let pf2x = px + CX[i];
          let pf2y = py + CY[i];
          if (inBounds(pf2x, pf2y) && !solidAt(pf2x, pf2y)) {
            f[i] = 2.0 * qf * popAt(pIdx, kOut) + (1.0 - 2.0 * qf) * popAt(idx(pf2x, pf2y), kOut);
          } else {
            f[i] = popAt(pIdx, kOut);
          }
        } else {
          let inv2q = 0.5 / qf;
          f[i] = inv2q * popAt(pIdx, kOut) + (1.0 - inv2q) * popAt(pIdx, i);
        }
      } else {
        f[i] = popAt(pIdx, kOut);
      }
    } else {
      f[i] = popAt(idx(qx, qy), i);
    }
  }

  // Zou-He inlet at x = 0
  var rhoIn = RHO0;
  var uyIn = 0.0;
  if (px == 0) {
    uyIn = u.perturb * sin(3.14159265 * f32(py) / max(f32(u.height), 1.0));
    let denom = max(1.0 - u.inletSpeed, 1e-4);
    rhoIn = (f[0] + f[2] + f[4] + 2.0 * (f[3] + f[6] + f[7])) / denom;
    let vyDiff = 0.5 * (f[2] - f[4]);
    f[1] = f[3] + (2.0 / 3.0) * rhoIn * u.inletSpeed;
    f[5] = f[7] - vyDiff + (1.0 / 6.0) * rhoIn * u.inletSpeed + 0.5 * rhoIn * uyIn;
    f[8] = f[6] + vyDiff + (1.0 / 6.0) * rhoIn * u.inletSpeed - 0.5 * rhoIn * uyIn;
  }

  // Zou-He pressure outlet at x = Nx - 1 (rhoOut = 1.0)
  if (px == i32(u.width) - 1) {
    let rhoOut = RHO0;
    let uxOut = clamp(
      -1.0 + (f[0] + f[2] + f[4] + 2.0 * (f[1] + f[5] + f[8])) / rhoOut,
      -0.05,
      0.35
    );
    let vyDiff = 0.5 * (f[2] - f[4]);
    f[3] = f[1] - (2.0 / 3.0) * rhoOut * uxOut;
    f[6] = f[8] - vyDiff - (1.0 / 6.0) * rhoOut * uxOut;
    f[7] = f[5] + vyDiff - (1.0 / 6.0) * rhoOut * uxOut;
  }

  var rho = f[0] + f[1] + f[2] + f[3] + f[4] + f[5] + f[6] + f[7] + f[8];
  var ux = ((f[1] + f[5] + f[8]) - (f[3] + f[6] + f[7])) / max(rho, 1e-6);
  var uy = ((f[2] + f[5] + f[6]) - (f[4] + f[7] + f[8])) / max(rho, 1e-6);
  if (px == 0) {
    rho = rhoIn;
    ux = u.inletSpeed;
    uy = uyIn;
  }
  rho = clamp(rho, 0.7, 1.3);
  var vel = vec2<f32>(ux, uy);
  let speed = length(vel);
  if (speed > 0.35) { vel *= 0.35 / max(speed, 1e-8); }
  ux = vel.x;
  uy = vel.y;

  var eq: array<f32, 9>;
  let usq = ux * ux + uy * uy;
  for (var i = 0u; i < 9u; i++) {
    let cu = f32(CX[i]) * ux + f32(CY[i]) * uy;
    eq[i] = W[i] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * usq);
  }

  var wallAdj = false;
  for (var i = 1u; i < 9u; i++) {
    let qx = px + CX[i];
    let qy = py + CY[i];
    if (inBounds(qx, qy) && solidAt(qx, qy)) {
      wallAdj = true;
      break;
    }
  }

  let ramp = clamp((f32(px) - (f32(u.width) - 1.0 - SPONGE_CELLS)) / SPONGE_CELLS, 0.0, 1.0);
  let tauBase = mix(max(u.tau0, TAU_FLOOR), TAU_SPONGE, ramp * ramp);
  var tauEff = tauBase;
  if (!wallAdj && (u.flags & 1u) != 0u) {
    var pxx = 0.0;
    var pyy = 0.0;
    var pxy = 0.0;
    for (var i = 1u; i < 9u; i++) {
      let neq = f[i] - eq[i];
      let cx = f32(CX[i]);
      let cy = f32(CY[i]);
      pxx += neq * cx * cx;
      pyy += neq * cy * cy;
      pxy += neq * cx * cy;
    }
    let cs = clamp(u.smagCs, 0.05, 0.30);
    let frob = sqrt(pxx * pxx + pyy * pyy + 2.0 * pxy * pxy);
    let t2 = tauBase * tauBase + 18.0 * sqrt(2.0) * cs * cs * frob / max(rho, 1e-6);
    tauEff = 0.5 * (tauBase + sqrt(max(t2, tauBase * tauBase)));
  }

  let invTau = 1.0 / max(tauEff, 0.5 + 1e-4);
  var post: array<f32, 9>;
  if ((u.flags & 2u) != 0u) {
    let f13 = f[1] + f[3];
    let f24 = f[2] + f[4];
    let f57 = f[5] + f[7];
    let f68 = f[6] + f[8];
    let axisSum = f13 + f24;
    let diagSum = f57 + f68;

    let m0 = f[0] + axisSum + diagSum;
    let m1 = -4.0 * f[0] - axisSum + 2.0 * diagSum;
    let m2 = 4.0 * f[0] - 2.0 * axisSum + diagSum;
    let m4 = -2.0 * (f[1] - f[3]) + (f[5] - f[6] - f[7] + f[8]);
    let m6 = -2.0 * (f[2] - f[4]) + (f[5] + f[6] - f[7] - f[8]);
    let m7 = f13 - f24;
    let m8 = f57 - f68;

    let jx = rho * ux;
    let jy = rho * uy;
    let meq1 = rho * (-2.0 + 3.0 * usq);
    let meq2 = rho * (1.0 - 3.0 * usq);
    let meq4 = -jx;
    let meq6 = -jy;
    let meq7 = rho * (ux * ux - uy * uy);
    let meq8 = rho * ux * uy;

    let mp0 = m0 / 9.0;
    let mp1 = (m1 - 0.85 * (m1 - meq1)) / 36.0;
    let mp2 = (m2 - 1.4 * (m2 - meq2)) / 36.0;
    let mp3 = jx / 6.0;
    let mp4 = (m4 - 1.2 * (m4 - meq4)) / 12.0;
    let mp5 = jy / 6.0;
    let mp6 = (m6 - 1.2 * (m6 - meq6)) / 12.0;
    let mp7 = (m7 - invTau * (m7 - meq7)) / 4.0;
    let mp8 = (m8 - invTau * (m8 - meq8)) / 4.0;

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
    for (var i = 0u; i < 9u; i++) {
      post[i] = clamp(f[i] - invTau * (f[i] - eq[i]), 0.0, 2.0);
    }
  }

  for (var i = 0u; i < 9u; i++) {
    fOut[i * u.cellCount + pIdx] = post[i];
  }
  var nuT = 0.0;
  if (!wallAdj && (u.flags & 1u) != 0u && ramp <= 0.001) {
    nuT = max((tauEff - tauBase) / 3.0, 0.0);
  }
  macroBuf[pIdx] = vec4<f32>(rho, ux, uy, nuT);

  var force = vec4<f32>(0.0, 0.0, nuT, nuT);
  if ((u.flags & 8u) != 0u) {
    var F = vec2<f32>(0.0);
    for (var i = 1u; i < 9u; i++) {
      let qx = px + CX[i];
      let qy = py + CY[i];
      if (inBounds(qx, qy) && solidAt(qx, qy)) {
        if (useIbb) {
          F += (post[i] + f[OPP[i]] - 2.0 * W[i] * RHO0) * vec2<f32>(f32(CX[i]), f32(CY[i]));
        } else {
          F += 2.0 * (post[i] - W[i] * RHO0) * vec2<f32>(f32(CX[i]), f32(CY[i]));
        }
      }
    }
    force = vec4<f32>(F.x, F.y, nuT, nuT);
  }
  forceBuf[pIdx] = force;
}
`;

export const FORCE_REDUCE_WGSL = /* wgsl */ `
struct ReduceParams {
  cellCount: u32,
  stage: u32,       // 0: forceBuf -> partial, 1: partial -> out[0]
  count: u32,
  _pad: u32,
};

@group(0) @binding(0) var<uniform> rp: ReduceParams;
@group(0) @binding(1) var<storage, read> srcBuf: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> dstBuf: array<vec4<f32>>;

var<workgroup> wgData: array<vec4<f32>, 128>;

@compute @workgroup_size(128, 1, 1)
fn main(
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(num_workgroups) numWg: vec3<u32>,
) {
  let stride = 128u * numWg.x;
  var acc = vec3<f32>(0.0);
  var maxW = 0.0;
  var idx = wid.x * 128u + lid.x;
  while (idx < rp.count) {
    let v = srcBuf[idx];
    acc += v.xyz;
    maxW = max(maxW, v.w);
    idx += stride;
  }
  wgData[lid.x] = vec4<f32>(acc, maxW);
  workgroupBarrier();

  for (var s = 64u; s > 0u; s >>= 1u) {
    if (lid.x < s) {
      let a = wgData[lid.x];
      let b = wgData[lid.x + s];
      wgData[lid.x] = vec4<f32>(a.xyz + b.xyz, max(a.w, b.w));
    }
    workgroupBarrier();
  }

  if (lid.x == 0u) {
    dstBuf[wid.x] = wgData[0];
  }
}
`;

export const DYE_STEP_WGSL = /* wgsl */ `
struct DyeParams {
  width: u32,
  height: u32,
  dt: f32,
  decay: f32,
};

@group(0) @binding(0) var<uniform> dp: DyeParams;
@group(0) @binding(1) var<storage, read> dyeIn: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read_write> dyeOut: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read> macroBuf: array<vec4<f32>>;

fn sampleDye(pos: vec2<f32>) -> vec2<f32> {
  let maxI = vec2<i32>(i32(dp.width) - 1, i32(dp.height) - 1);
  let tc = pos - vec2<f32>(0.5);
  let i0 = vec2<i32>(floor(tc));
  let f = tc - vec2<f32>(i0);
  let a = clamp(i0, vec2<i32>(0), maxI);
  let b = clamp(i0 + vec2<i32>(1, 0), vec2<i32>(0), maxI);
  let c = clamp(i0 + vec2<i32>(0, 1), vec2<i32>(0), maxI);
  let d = clamp(i0 + vec2<i32>(1, 1), vec2<i32>(0), maxI);
  let va = dyeIn[u32(a.y) * dp.width + u32(a.x)];
  let vb = dyeIn[u32(b.y) * dp.width + u32(b.x)];
  let vc = dyeIn[u32(c.y) * dp.width + u32(c.x)];
  let vd = dyeIn[u32(d.y) * dp.width + u32(d.x)];
  return mix(mix(va, vb, f.x), mix(vc, vd, f.x), f.y);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= dp.width || gid.y >= dp.height) { return; }
  let idx = gid.y * dp.width + gid.x;
  let vel = macroBuf[idx].yz;
  let back = vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5) - dp.dt * vel;
  var dye = sampleDye(back) * dp.decay;

  if (gid.x <= 2u) {
    let t = (f32(gid.y) + 0.5) / f32(dp.height);
    for (var k = 0; k < 7; k++) {
      let center = 0.15 + 0.7 * (f32(k) + 0.5) / 7.0;
      if (abs(t - center) * f32(dp.height) < 0.95) {
        dye.x = max(dye.x, 1.0);
        dye.y = max(dye.y, f32(k) / 6.0);
      }
    }
  }
  dyeOut[idx] = clamp(dye, vec2<f32>(0.0), vec2<f32>(1.4, 1.0));
}
`;

export const DISPLAY_RENDER_WGSL = /* wgsl */ `
struct DisplayParams {
  width: u32,
  height: u32,
  resX: f32,
  resY: f32,
  inletSpeed: f32,
  viewMode: u32,
  showGrid: u32,
  _pad: u32,
};

@group(0) @binding(0) var<uniform> vp: DisplayParams;
@group(0) @binding(1) var<storage, read> macroBuf: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> dyeBuf: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read> maskBuf: array<u32>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> VsOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0)
  );
  var out: VsOut;
  out.pos = vec4<f32>(p[vid], 0.0, 1.0);
  return out;
}

const BG = vec3<f32>(0.027, 0.043, 0.071);
const SMOKE = vec3<f32>(0.84, 0.96, 1.0);
const CYAN = vec3<f32>(0.22, 0.84, 1.0);
const AMBER = vec3<f32>(1.0, 0.65, 0.25);
const GOLD = vec3<f32>(0.98, 0.83, 0.4);

fn cellIdx(q: vec2<i32>) -> u32 {
  let c = clamp(q, vec2<i32>(0), vec2<i32>(i32(vp.width) - 1, i32(vp.height) - 1));
  return u32(c.y) * vp.width + u32(c.x);
}

fn sampleMacroSmooth(g: vec2<f32>) -> vec4<f32> {
  let c = g - vec2<f32>(0.5);
  let base = floor(c);
  var f = c - base;
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let i = vec2<i32>(base);
  let a = macroBuf[cellIdx(i)];
  let b = macroBuf[cellIdx(i + vec2<i32>(1, 0))];
  let d = macroBuf[cellIdx(i + vec2<i32>(0, 1))];
  let e = macroBuf[cellIdx(i + vec2<i32>(1, 1))];
  return mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
}

fn sampleDyeSmooth(g: vec2<f32>) -> f32 {
  let c = g - vec2<f32>(0.5);
  let base = floor(c);
  var f = c - base;
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let i = vec2<i32>(base);
  let a = dyeBuf[cellIdx(i)].x;
  let b = dyeBuf[cellIdx(i + vec2<i32>(1, 0))].x;
  let d = dyeBuf[cellIdx(i + vec2<i32>(0, 1))].x;
  let e = dyeBuf[cellIdx(i + vec2<i32>(1, 1))].x;
  return mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
}

fn sampleMaskCoverage(g: vec2<f32>, bit: u32) -> f32 {
  let c = g - vec2<f32>(0.5);
  let base = floor(c);
  let f = c - base;
  let i = vec2<i32>(base);
  let a = select(0.0, 1.0, (maskBuf[cellIdx(i)] & bit) != 0u);
  let b = select(0.0, 1.0, (maskBuf[cellIdx(i + vec2<i32>(1, 0))] & bit) != 0u);
  let d = select(0.0, 1.0, (maskBuf[cellIdx(i + vec2<i32>(0, 1))] & bit) != 0u);
  let e = select(0.0, 1.0, (maskBuf[cellIdx(i + vec2<i32>(1, 1))] & bit) != 0u);
  return mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
}

@fragment
fn fsMain(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let bgUv = vec2<f32>(
    pos.x / max(vp.resX, 1.0),
    1.0 - pos.y / max(vp.resY, 1.0)
  );
  let viewAspect = vp.resX / max(vp.resY, 1.0);
  let gridAspect = f32(vp.width) / max(f32(vp.height), 1.0);
  let fitScale = select(
    vec2<f32>(gridAspect / viewAspect, 1.0),
    vec2<f32>(1.0, viewAspect / gridAspect),
    viewAspect < gridAspect
  );
  let tunnelUv = (bgUv - vec2<f32>(0.5, 0.5)) / fitScale + vec2<f32>(0.5, 0.5);
  let inTunnel = tunnelUv.x >= 0.0 && tunnelUv.x <= 1.0 && tunnelUv.y >= 0.0 && tunnelUv.y <= 1.0;
  let gridSize = vec2<f32>(f32(vp.width), f32(vp.height));
  let g = tunnelUv * gridSize;
  let gClamped = clamp(tunnelUv, vec2<f32>(0.0), vec2<f32>(1.0)) * gridSize;

  let smoke = select(0.0, clamp(sampleDyeSmooth(gClamped), 0.0, 1.0), inTunnel);
  let coverage = select(0.0, clamp(sampleMaskCoverage(gClamped, 1u), 0.0, 1.0), inTunnel);
  let centered = bgUv - vec2<f32>(0.5, 0.5);
  let scaled = centered * vec2<f32>(1.1, 1.45);
  let radialGlow = exp(-dot(scaled, scaled) * 2.2);
  var color = mix(vec3<f32>(0.032, 0.088, 0.24), vec3<f32>(0.075, 0.23, 0.54), radialGlow);
  let sheen = smoothstep(-0.35, 0.55, bgUv.x * 0.65 + bgUv.y * 0.35);
  color += vec3<f32>(0.015, 0.055, 0.14) * sheen;

  if (vp.showGrid != 0u) {
    let lat = g / 32.0;
    let d = abs(fract(lat - 0.5) - 0.5) / max(fwidth(lat), vec2<f32>(1e-5));
    let line = 1.0 - min(min(d.x, d.y), 1.0);
    let gridStrength = select(0.45, 1.0, inTunnel);
    color += vec3<f32>(0.06, 0.14, 0.28) * line * gridStrength * (1.0 - coverage);
  }

  if (inTunnel) {
    if (vp.viewMode == 0u) {
      let left = sampleMacroSmooth(gClamped - vec2<f32>(1.0, 0.0)).yz;
      let right = sampleMacroSmooth(gClamped + vec2<f32>(1.0, 0.0)).yz;
      let bottom = sampleMacroSmooth(gClamped - vec2<f32>(0.0, 1.0)).yz;
      let top = sampleMacroSmooth(gClamped + vec2<f32>(0.0, 1.0)).yz;
      let omega = 0.5 * ((right.y - left.y) - (top.x - bottom.x));
      let s = tanh(omega * 34.0);
      let tint = select(CYAN, AMBER, s > 0.0);
      color += tint * abs(s) * 0.5;
      let glow = smoke * (0.6 + 1.0 * smoke);
      color = mix(color, SMOKE, clamp(glow, 0.0, 0.95));
    } else if (vp.viewMode == 1u) {
      let vel = sampleMacroSmooth(gClamped).yz;
      let spd = length(vel);
      let norm = clamp(spd / max(1.25 * vp.inletSpeed, 1e-4), 0.0, 1.6);
      var ramp = mix(vec3<f32>(0.012, 0.026, 0.05), vec3<f32>(0.06, 0.24, 0.36), smoothstep(0.0, 0.9, norm));
      ramp = mix(ramp, vec3<f32>(0.55, 0.86, 0.98), smoothstep(0.9, 1.6, norm));
      color = mix(color, ramp, 0.24 + 0.46 * clamp(norm, 0.0, 1.0));
      color = mix(color, SMOKE, smoke * 0.24);
      if (vel.x < -0.0015) {
        let bleed = clamp(-vel.x / (0.5 * max(vp.inletSpeed, 1e-4)), 0.0, 1.0);
        color = mix(color, vec3<f32>(0.82, 0.18, 0.38), 0.10 + 0.32 * bleed);
      }
    } else {
      let rx = max(0, i32(vp.width) - 24);
      let ryBot = min(i32(vp.height) - 1, 10);
      let ryTop = max(0, i32(vp.height) - 11);
      let rhoRef = 0.5 * (macroBuf[cellIdx(vec2<i32>(rx, ryBot))].x + macroBuf[cellIdx(vec2<i32>(rx, ryTop))].x);
      let rho = sampleMacroSmooth(gClamped).x;
      let qDyn = max(0.5 * vp.inletSpeed * vp.inletSpeed, 1e-5);
      let cp = ((rho - rhoRef) / 3.0) / qDyn;
      let s = tanh(cp * 0.65);
      let neutral = vec3<f32>(0.035, 0.06, 0.11);
      color = select(
        mix(neutral, vec3<f32>(0.16, 0.72, 0.98), clamp(-s, 0.0, 1.0)),
        mix(neutral, vec3<f32>(0.98, 0.44, 0.20), clamp(s, 0.0, 1.0)),
        s >= 0.0
      );
      let contourVal = cp * 2.0;
      let isoDist = abs(fract(contourVal - 0.5) - 0.5) / max(fwidth(contourVal), 1e-4);
      color += vec3<f32>(0.12, 0.16, 0.22) * (1.0 - min(isoDist, 1.0)) * 0.6;
      color = mix(color, SMOKE, smoke * 0.22);
    }

    let bodyMix = smoothstep(0.34, 0.48, coverage);
    if (bodyMix > 0.0) {
      let hatch = 0.5 + 0.5 * sin((gClamped.x + gClamped.y) * 0.85);
      let body = vec3<f32>(0.09, 0.13, 0.19) + hatch * 0.018 + smoke * 0.03;
      let rim = smoothstep(0.45, 0.55, coverage) * (1.0 - smoothstep(0.60, 0.75, coverage));
      color = mix(color, body, bodyMix);
      color = mix(color, mix(CYAN, vec3<f32>(0.35, 0.85, 1.0), 0.3), rim * 0.9);
    }

    let ghostCov = sampleMaskCoverage(gClamped, 8u);
    if (ghostCov > 0.001) {
      let band = 1.0 - smoothstep(0.04, 0.18, abs(ghostCov - 0.5));
      let dash = select(0.0, 1.0, fract((gClamped.x - gClamped.y) * 0.16) >= 0.5);
      let ghost = band * dash;
      if (ghost > 0.0) {
        color = mix(color, GOLD, ghost * (0.62 + 0.1 * bodyMix));
      }
    }
  }

  let d = bgUv - vec2<f32>(0.5);
  color *= 1.0 - 0.3 * dot(d, d);
  return vec4<f32>(color, 1.0);
}
`;

export const PARTICLE_STEP_WGSL = /* wgsl */ `
struct ParticleParams {
  width: u32,
  height: u32,
  count: u32,
  stepSeed: u32,
  dt: f32,
  inletSpeed: f32,
  _pad0: f32,
  _pad1: f32,
};

@group(0) @binding(0) var<uniform> pp: ParticleParams;
@group(0) @binding(1) var<storage, read_write> particles: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> macroBuf: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> maskBuf: array<u32>;

fn hash01(seed: u32) -> f32 {
  var s = seed * 747796405u + 2891336453u;
  s = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  s = (s >> 22u) ^ s;
  return f32(s & 0x00ffffffu) / 16777216.0;
}

fn sampleVel(pos: vec2<f32>) -> vec2<f32> {
  let maxI = vec2<i32>(i32(pp.width) - 1, i32(pp.height) - 1);
  let c = pos - vec2<f32>(0.5);
  let i0 = vec2<i32>(floor(c));
  let f = c - vec2<f32>(i0);
  let a = clamp(i0, vec2<i32>(0), maxI);
  let b = clamp(i0 + vec2<i32>(1, 0), vec2<i32>(0), maxI);
  let d = clamp(i0 + vec2<i32>(0, 1), vec2<i32>(0), maxI);
  let e = clamp(i0 + vec2<i32>(1, 1), vec2<i32>(0), maxI);
  let va = macroBuf[u32(a.y) * pp.width + u32(a.x)].yz;
  let vb = macroBuf[u32(b.y) * pp.width + u32(b.x)].yz;
  let vd = macroBuf[u32(d.y) * pp.width + u32(d.x)].yz;
  let ve = macroBuf[u32(e.y) * pp.width + u32(e.x)].yz;
  return mix(mix(va, vb, f.x), mix(vd, ve, f.x), f.y);
}

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= pp.count) { return; }
  var p = particles[idx];
  let vel = sampleVel(p.xy);
  let midPos = p.xy + 0.5 * pp.dt * vel;
  let midVel = sampleVel(midPos);
  var nextPos = p.xy + pp.dt * midVel;
  var age = p.z + 1.0;

  let w = f32(pp.width);
  let h = f32(pp.height);
  let gx = clamp(i32(floor(nextPos.x)), 0, i32(pp.width) - 1);
  let gy = clamp(i32(floor(nextPos.y)), 0, i32(pp.height) - 1);
  let inSolid = (maskBuf[u32(gy) * pp.width + u32(gx)] & 1u) != 0u;
  let outOfBounds = nextPos.x < 0.0 || nextPos.x >= w - 1.5 || nextPos.y <= 0.5 || nextPos.y >= h - 0.5;
  let stalled = length(midVel) < max(pp.inletSpeed * 0.015, 1e-4) && age > 40.0;

  if (inSolid || outOfBounds || age > p.w || stalled) {
    let s1 = idx * 1973u + pp.stepSeed * 977u + 17u;
    let s2 = idx * 3571u + pp.stepSeed * 1301u + 53u;
    nextPos = vec2<f32>(
      1.0 + hash01(s1) * 4.0,
      2.0 + hash01(s2) * max(h - 4.0, 1.0)
    );
    age = 0.0;
  }

  particles[idx] = vec4<f32>(nextPos.x, nextPos.y, age, p.w);
}
`;

export const PARTICLE_RENDER_WGSL = /* wgsl */ `
struct ParticleDisplayParams {
  width: u32,
  height: u32,
  resX: f32,
  resY: f32,
};

@group(0) @binding(0) var<uniform> dp: ParticleDisplayParams;
@group(0) @binding(1) var<storage, read> particles: array<vec4<f32>>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) local: vec2<f32>,
  @location(1) alpha: f32,
};

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  let p = particles[iid];
  let gridSize = vec2<f32>(max(f32(dp.width), 1.0), max(f32(dp.height), 1.0));
  let tunnelUv = p.xy / gridSize;
  let viewAspect = dp.resX / max(dp.resY, 1.0);
  let gridAspect = gridSize.x / gridSize.y;
  let fitScale = select(
    vec2<f32>(gridAspect / viewAspect, 1.0),
    vec2<f32>(1.0, viewAspect / gridAspect),
    viewAspect < gridAspect
  );
  let bgUv = (tunnelUv - vec2<f32>(0.5, 0.5)) * fitScale + vec2<f32>(0.5, 0.5);
  let ndcCenter = vec2<f32>(bgUv.x * 2.0 - 1.0, bgUv.y * 2.0 - 1.0);

  var corners = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(1.0, -1.0),
    vec2<f32>(-1.0, 1.0),
    vec2<f32>(-1.0, 1.0),
    vec2<f32>(1.0, -1.0),
    vec2<f32>(1.0, 1.0)
  );
  let corner = corners[vid];
  let pxRadius = 2.6;
  let ndcOffset = vec2<f32>(
    corner.x * (2.0 * pxRadius / max(dp.resX, 1.0)),
    corner.y * (2.0 * pxRadius / max(dp.resY, 1.0))
  );

  var out: VsOut;
  out.pos = vec4<f32>(ndcCenter + ndcOffset, 0.0, 1.0);
  out.local = corner;
  let fadeIn = smoothstep(0.0, 12.0, p.z);
  let fadeOut = 1.0 - smoothstep(max(p.w - 20.0, 1.0), p.w, p.z);
  out.alpha = clamp(fadeIn * fadeOut * 0.82, 0.0, 0.85);
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let r2 = dot(in.local, in.local);
  if (r2 > 1.0) { discard; }
  let soft = exp(-r2 * 2.6);
  return vec4<f32>(0.68, 0.94, 1.0, soft * in.alpha);
}
`;
