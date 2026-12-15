// WebGPU WGSL shaders for D3Q19 In-Place A-A Recursive Regularized LBM,
// Smagorinsky LES, 3D Momentum Exchange + Moments, Cut Planes, Vertex Cp, Q-Wake, & Streamlines.

const D3Q19_COMMON = /* wgsl */ `
const FLAG_SOLID: u32 = 1u;
const FLAG_BOUNDARY_FLUID: u32 = 2u;
const FLAG_INLET: u32 = 4u;
const FLAG_OUTLET: u32 = 8u;
const FLAG_WALL: u32 = 16u;
const FLAG_MOVING_GROUND: u32 = 32u;

const RHO0: f32 = 1.0;

const CX = array<i32, 19>(
  0, 1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0
);
const CY = array<i32, 19>(
  0, 0, 0, 1, -1, 0, 0, 1, -1, -1, 1, 0, 0, 0, 0, 1, -1, 1, -1
);
const CZ = array<i32, 19>(
  0, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0, 1, -1, -1, 1, 1, -1, -1, 1
);
const OPP = array<u32, 19>(
  0u, 2u, 1u, 4u, 3u, 6u, 5u, 8u, 7u, 10u, 9u, 12u, 11u, 14u, 13u, 16u, 15u, 18u, 17u
);
const W = array<f32, 19>(
  1.0 / 3.0,
  1.0 / 18.0, 1.0 / 18.0, 1.0 / 18.0, 1.0 / 18.0, 1.0 / 18.0, 1.0 / 18.0,
  1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0,
  1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0,
  1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0
);

struct SimParams3D {
  nx: u32,
  ny: u32,
  nz: u32,
  cellCount: u32,
  simFlags: u32,    // bit0: LES, bit1: IBB, bit2: computeForces, bit3: movingGround
  stepIndex: u32,
  _pad0: u32,
  _pad1: u32,
  inletSpeed: f32,
  tau0: f32,
  smagCs: f32,
  turbAmp: f32,
  centroidX: f32,
  centroidY: f32,
  centroidZ: f32,
  perturb: f32,
};

fn gridIndex(px: u32, py: u32, pz: u32, nx: u32, ny: u32) -> u32 {
  return px + nx * (py + ny * pz);
}

fn feq3D(dir: u32, rho: f32, ux: f32, uy: f32, uz: f32) -> f32 {
  let cu = f32(CX[dir]) * ux + f32(CY[dir]) * uy + f32(CZ[dir]) * uz;
  let uu = ux * ux + uy * uy + uz * uz;
  return W[dir] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * uu);
}

fn rrCollide(
  f: ptr<function, array<f32, 19>>,
  fPost: ptr<function, array<f32, 19>>,
  rhoIn: f32,
  uIn: vec3<f32>,
  px: u32,
  py: u32,
  pz: u32,
  cellFlag: u32,
  u: SimParams3D,
) -> f32 {
  var uVec = uIn;
  // Clamp velocity safely under Ma < 0.28 for unconditional transient robustness
  let uMag = length(uVec);
  if (uMag > 0.24) {
    uVec = uVec * (0.24 / uMag);
  }
  let rho = clamp(rhoIn, 0.4, 2.5);

  // Enforce exact free-slip wall zero-normal velocity at tunnel bounds
  let isWall = (cellFlag & FLAG_WALL) != 0u;
  if (isWall) {
    if (py == 0u || py == u.ny - 1u) {
      uVec.y = 0.0;
    }
    if (pz == 0u || pz == u.nz - 1u) {
      uVec.z = 0.0;
    }
  } else if ((cellFlag & FLAG_MOVING_GROUND) != 0u) {
    uVec = vec3<f32>(u.inletSpeed, 0.0, 0.0);
  }

  var feq: array<f32, 19>;
  var piXX = 0.0;
  var piYY = 0.0;
  var piZZ = 0.0;
  var piXY = 0.0;
  var piXZ = 0.0;
  var piYZ = 0.0;

  for (var i = 0u; i < 19u; i++) {
    let eq = feq3D(i, rho, uVec.x, uVec.y, uVec.z);
    feq[i] = eq;
    let fneq = (*f)[i] - eq;
    let cx = f32(CX[i]);
    let cy = f32(CY[i]);
    let cz = f32(CZ[i]);
    piXX += fneq * cx * cx;
    piYY += fneq * cy * cy;
    piZZ += fneq * cz * cz;
    piXY += fneq * cx * cy;
    piXZ += fneq * cx * cz;
    piYZ += fneq * cy * cz;
  }

  if (isWall) {
    if (py == 0u || py == u.ny - 1u) {
      piXY = 0.0;
      piYZ = 0.0;
    }
    if (pz == 0u || pz == u.nz - 1u) {
      piXZ = 0.0;
      piYZ = 0.0;
    }
  }

  // Smagorinsky LES directly from Frobenius norm of off-eq momentum flux |Pi^(1)|
  var tauEff = max(u.tau0, 0.504);
  var nuT = 0.0;
  if ((u.simFlags & 1u) != 0u && !isWall && (cellFlag & FLAG_BOUNDARY_FLUID) == 0u) {
    let piSq = piXX * piXX + piYY * piYY + piZZ * piZZ + 2.0 * (piXY * piXY + piXZ * piXZ + piYZ * piYZ);
    let piNorm = sqrt(max(piSq, 0.0));
    let cs = u.smagCs;
    tauEff = 0.5 * (tauEff + sqrt(tauEff * tauEff + (18.0 * 1.41421356 * cs * cs * piNorm) / rho));
    nuT = max((tauEff - u.tau0) / 3.0, 0.0);
  }

  // Outlet 14-cell viscosity sponge damps high-frequency shear turbulence cleanly before outflow
  let spongeStart = select(0u, u.nx - 15u, u.nx > 16u);
  if (px >= spongeStart) {
    let s = f32(px - spongeStart) / 14.0;
    tauEff = max(tauEff, u.tau0 + 0.55 * s * s);
  }

  let oneMinusOmega = 1.0 - (1.0 / tauEff);
  let trPi = (piXX + piYY + piZZ) / 3.0;
  let piDevXX = piXX - trPi;
  let piDevYY = piYY - trPi;
  let piDevZZ = piZZ - trPi;

  // Third-order recursive Hermite coefficients a^(3) = u x Pi^(1) for D3Q19 RR-LBM stability
  let aXXY = 2.0 * uVec.x * piXY + uVec.y * piXX;
  let aXYY = 2.0 * uVec.y * piXY + uVec.x * piYY;
  let aXXZ = 2.0 * uVec.x * piXZ + uVec.z * piXX;
  let aXZZ = 2.0 * uVec.z * piXZ + uVec.x * piZZ;
  let aYYZ = 2.0 * uVec.y * piYZ + uVec.z * piYY;
  let aYZZ = 2.0 * uVec.z * piYZ + uVec.y * piZZ;

  // Separate shear deviator (exact tauEff -> nu0) from compressible bulk trace (omega_bulk = 0.85 -> strong acoustic damping)
  for (var i = 0u; i < 19u; i++) {
    let cx = f32(CX[i]);
    let cy = f32(CY[i]);
    let cz = f32(CZ[i]);
    let hXX = cx * cx - (1.0 / 3.0);
    let hYY = cy * cy - (1.0 / 3.0);
    let hZZ = cz * cz - (1.0 / 3.0);
    let hXY = cx * cy;
    let hXZ = cx * cz;
    let hYZ = cy * cz;

    let f1Shear = 4.5 * (
      hXX * piDevXX + hYY * piDevYY + hZZ * piDevZZ +
      2.0 * (hXY * piXY + hXZ * piXZ + hYZ * piYZ)
    );
    let f1_3 = 13.5 * (
      hXX * cy * aXXY + hYY * cx * aXYY +
      hXX * cz * aXXZ + hZZ * cx * aXZZ +
      hYY * cz * aYYZ + hZZ * cy * aYZZ
    );
    let f1Bulk = 4.5 * (cx * cx + cy * cy + cz * cz - 1.0) * trPi;
    (*fPost)[i] = feq[i] + W[i] * (oneMinusOmega * (f1Shear + f1_3) + 0.15 * f1Bulk);
  }
  return nuT;
}

fn applyDomainIO(
  f: ptr<function, array<f32, 19>>,
  px: u32,
  py: u32,
  pz: u32,
  cellFlag: u32,
  u: SimParams3D,
) {
  if ((cellFlag & FLAG_INLET) != 0u) {
    let ux = u.inletSpeed;
    var uy = 0.0;
    var uz = 0.0;
    if (ux > 1e-6) {
      let fy = sin(3.14159265 * f32(py) / max(f32(u.ny - 1u), 1.0));
      let fz = sin(3.14159265 * f32(pz) / max(f32(u.nz - 1u), 1.0));
      uy = u.perturb * fy * fz;
      if (u.turbAmp > 1e-5) {
        let phase = f32(u.stepIndex) * 0.07;
        uy += u.turbAmp * ux * fy * sin(6.2831853 * (f32(pz) / max(f32(u.nz), 1.0) * 2.0 + phase));
        uz += u.turbAmp * ux * fz * cos(6.2831853 * (f32(py) / max(f32(u.ny), 1.0) * 2.0 - phase * 0.8));
      }
    }
    let sum0 = ((*f)[0] + (((*f)[3] + (*f)[4]) + ((*f)[5] + (*f)[6]))) + (((*f)[15] + (*f)[16]) + ((*f)[17] + (*f)[18]));
    let sumM = (*f)[2] + (((*f)[8] + (*f)[10]) + ((*f)[12] + (*f)[14]));
    let rhoIn = clamp((sum0 + 2.0 * sumM) / max(1.0 - ux, 1e-4), 0.5, 2.0);
    // Bounce-back non-equilibrium across x = 0 plane onto incoming cx = +1 links
    let cxPos = array<u32, 5>(1u, 7u, 9u, 11u, 13u);
    for (var k = 0u; k < 5u; k++) {
      let d = cxPos[k];
      let od = OPP[d];
      (*f)[d] = feq3D(d, rhoIn, ux, uy, uz) + ((*f)[od] - feq3D(od, rhoIn, ux, uy, uz));
    }
  } else if ((cellFlag & FLAG_OUTLET) != 0u) {
    // Non-reflecting characteristic impedance outflow: rho - RHO0 = sqrt(3) * (ux - uInlet)
    let sum0 = ((*f)[0] + (((*f)[3] + (*f)[4]) + ((*f)[5] + (*f)[6]))) + (((*f)[15] + (*f)[16]) + ((*f)[17] + (*f)[18]));
    let sumP = (*f)[1] + (((*f)[7] + (*f)[9]) + ((*f)[11] + (*f)[13]));
    let sSum = sum0 + 2.0 * sumP;
    let c0 = 1.7320508;
    let bQ = 1.0 + c0 * (1.0 - u.inletSpeed);
    let cQ = (1.0 - c0 * u.inletSpeed) - sSum;
    let disc = max(bQ * bQ - 4.0 * c0 * cQ, 0.0);
    let uxOut = clamp((-bQ + sqrt(disc)) / (2.0 * c0), -0.05, 0.32);
    let rhoOut = clamp(1.0 + c0 * (uxOut - u.inletSpeed), 0.78, 1.32);
    let uyOut = (1.5 / rhoOut) * (((*f)[3] - (*f)[4]) + ((*f)[15] - (*f)[16]) + ((*f)[17] - (*f)[18]));
    let uzOut = (1.5 / rhoOut) * (((*f)[5] - (*f)[6]) + ((*f)[15] - (*f)[16]) + ((*f)[18] - (*f)[17]));
    let cxNeg = array<u32, 5>(2u, 8u, 10u, 12u, 14u);
    for (var k = 0u; k < 5u; k++) {
      let d = cxNeg[k];
      let od = OPP[d];
      (*f)[d] = feq3D(d, rhoOut, uxOut, uyOut, uzOut) - ((*f)[od] - feq3D(od, rhoOut, uxOut, uyOut, uzOut));
    }
  }
}

fn computeMoments(f: ptr<function, array<f32, 19>>) -> vec4<f32> {
  // Symmetric opposite-pair tree eliminates IEEE-754 sequential accumulation bias at rest.
  let s1 = (*f)[1] + (*f)[2];
  let s2 = (*f)[3] + (*f)[4];
  let s3 = (*f)[5] + (*f)[6];
  let s4 = (*f)[7] + (*f)[8];
  let s5 = (*f)[9] + (*f)[10];
  let s6 = (*f)[11] + (*f)[12];
  let s7 = (*f)[13] + (*f)[14];
  let s8 = (*f)[15] + (*f)[16];
  let s9 = (*f)[17] + (*f)[18];
  let rho = ((*f)[0] + ((s1 + s2) + s3)) + (((s4 + s5) + s6) + ((s7 + s8) + s9));

  let d1 = (*f)[1] - (*f)[2];
  let d2 = (*f)[3] - (*f)[4];
  let d3 = (*f)[5] - (*f)[6];
  let d4 = (*f)[7] - (*f)[8];
  let d5 = (*f)[9] - (*f)[10];
  let d6 = (*f)[11] - (*f)[12];
  let d7 = (*f)[13] - (*f)[14];
  let d8 = (*f)[15] - (*f)[16];
  let d9 = (*f)[17] - (*f)[18];

  let jx = (d1 + (d4 + d5)) + (d6 + d7);
  let jy = (d2 + (d4 - d5)) + (d8 + d9);
  let jz = (d3 + (d6 - d7)) + (d8 - d9);
  let invRho = 1.0 / max(rho, 0.3);
  return vec4<f32>(rho, jx * invRho, jy * invRho, jz * invRho);
}
`;

export const D3Q19_INIT_WGSL = /* wgsl */ `
${D3Q19_COMMON}

@group(0) @binding(0) var<uniform> u: SimParams3D;
@group(0) @binding(1) var<storage, read_write> fPop0: array<f32>;
@group(0) @binding(2) var<storage, read_write> fPop1: array<f32>;
@group(0) @binding(3) var<storage, read_write> macroBuf: array<vec4<f32>>;

@compute @workgroup_size(8, 4, 2)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= u.nx || gid.y >= u.ny || gid.z >= u.nz) {
    return;
  }
  let idx = gridIndex(gid.x, gid.y, gid.z, u.nx, u.ny);
  for (var i = 0u; i < 10u; i++) {
    fPop0[i * u.cellCount + idx] = W[i] * RHO0;
  }
  for (var i = 10u; i < 19u; i++) {
    fPop1[(i - 10u) * u.cellCount + idx] = W[i] * RHO0;
  }
  macroBuf[idx] = vec4<f32>(RHO0, 0.0, 0.0, 0.0);
}
`;

export const D3Q19_STEP_EVEN_WGSL = /* wgsl */ `
${D3Q19_COMMON}

@group(0) @binding(0) var<uniform> u: SimParams3D;
@group(0) @binding(1) var<storage, read_write> fPop0: array<f32>;
@group(0) @binding(2) var<storage, read_write> fPop1: array<f32>;
@group(0) @binding(3) var<storage, read_write> macroBuf: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> flagsBuf: array<u32>;
@group(0) @binding(5) var<storage, read> ibbBuf: array<u32>;
@group(0) @binding(6) var<storage, read_write> forceBuf: array<vec4<f32>>;

fn loadPop(idx: u32, dir: u32) -> f32 {
  if (dir < 10u) {
    return fPop0[dir * u.cellCount + idx];
  }
  return fPop1[(dir - 10u) * u.cellCount + idx];
}

fn storePop(idx: u32, dir: u32, val: f32) {
  if (dir < 10u) {
    fPop0[dir * u.cellCount + idx] = val;
  } else {
    fPop1[(dir - 10u) * u.cellCount + idx] = val;
  }
}

@compute @workgroup_size(8, 4, 2)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= u.nx || gid.y >= u.ny || gid.z >= u.nz) {
    return;
  }
  let idx = gridIndex(gid.x, gid.y, gid.z, u.nx, u.ny);
  let cellFlag = flagsBuf[idx];

  if ((cellFlag & FLAG_SOLID) != 0u) {
    macroBuf[idx] = vec4<f32>(RHO0, 0.0, 0.0, 0.0);
    return;
  }

  var f: array<f32, 19>;
  for (var i = 0u; i < 19u; i++) {
    f[i] = loadPop(idx, i);
  }

  applyDomainIO(&f, gid.x, gid.y, gid.z, cellFlag, u);

  let mom = computeMoments(&f);
  let rho = mom.x;
  let uVec = mom.yzw;

  var fPost: array<f32, 19>;
  _ = rrCollide(&f, &fPost, rho, uVec, gid.x, gid.y, gid.z, cellFlag, u);

  macroBuf[idx] = mom;

  // EVEN A-A store: purely local in-place flip into opposite slot OPP[i]
  for (var i = 0u; i < 19u; i++) {
    storePop(idx, OPP[i], fPost[i]);
  }
}
`;

export const D3Q19_STEP_ODD_WGSL = /* wgsl */ `
${D3Q19_COMMON}

@group(0) @binding(0) var<uniform> u: SimParams3D;
@group(0) @binding(1) var<storage, read_write> fPop0: array<f32>;
@group(0) @binding(2) var<storage, read_write> fPop1: array<f32>;
@group(0) @binding(3) var<storage, read_write> macroBuf: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> flagsBuf: array<u32>;
@group(0) @binding(5) var<storage, read> ibbBuf: array<u32>;
@group(0) @binding(6) var<storage, read_write> forceBuf: array<vec4<f32>>;

fn loadPop(idx: u32, dir: u32) -> f32 {
  if (dir < 10u) {
    return fPop0[dir * u.cellCount + idx];
  }
  return fPop1[(dir - 10u) * u.cellCount + idx];
}

fn storePop(idx: u32, dir: u32, val: f32) {
  if (dir < 10u) {
    fPop0[dir * u.cellCount + idx] = val;
  } else {
    fPop1[(dir - 10u) * u.cellCount + idx] = val;
  }
}

fn readIbbFrac(idx: u32, dir: u32) -> f32 {
  let d = dir - 1u;
  let word = d >> 2u;
  let shift = (d & 3u) * 8u;
  let byteVal = (ibbBuf[word * u.cellCount + idx] >> shift) & 255u;
  if (byteVal == 0u) {
    return 0.5;
  }
  return clamp(f32(byteVal) / 255.0, 0.05, 1.0);
}

fn inDomain(x: i32, y: i32, z: i32, nx: i32, ny: i32, nz: i32) -> bool {
  return x >= 0 && x < nx && y >= 0 && y < ny && z >= 0 && z < nz;
}

fn reflectOOB(dir: u32, fx: bool, fy: bool, fz: bool) -> u32 {
  let tx = select(CX[dir], -CX[dir], fx);
  let ty = select(CY[dir], -CY[dir], fy);
  let tz = select(CZ[dir], -CZ[dir], fz);
  for (var k = 1u; k < 19u; k++) {
    if (CX[k] == tx && CY[k] == ty && CZ[k] == tz) {
      return k;
    }
  }
  return OPP[dir];
}

@compute @workgroup_size(8, 4, 2)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= u.nx || gid.y >= u.ny || gid.z >= u.nz) {
    return;
  }
  let idx = gridIndex(gid.x, gid.y, gid.z, u.nx, u.ny);
  let cellFlag = flagsBuf[idx];
  let computeForce = (u.simFlags & 4u) != 0u;

  if ((cellFlag & FLAG_SOLID) != 0u) {
    macroBuf[idx] = vec4<f32>(RHO0, 0.0, 0.0, 0.0);
    if (computeForce) {
      forceBuf[2u * idx] = vec4<f32>(0.0);
      forceBuf[2u * idx + 1u] = vec4<f32>(0.0);
    }
    return;
  }

  let inx = i32(u.nx);
  let iny = i32(u.ny);
  let inz = i32(u.nz);
  let px = i32(gid.x);
  let py = i32(gid.y);
  let pz = i32(gid.z);
  let useIbb = (u.simFlags & 2u) != 0u && (cellFlag & FLAG_BOUNDARY_FLUID) != 0u;
  let movingGroundCell = (cellFlag & FLAG_MOVING_GROUND) != 0u;

  // ODD A-A pull from neighbor (x - c_i) at slot OPP[i], with solid/wall bounce-back & IBB
  var f: array<f32, 19>;
  f[0] = loadPop(idx, 0u);

  for (var i = 1u; i < 19u; i++) {
    let sx = px - CX[i];
    let sy = py - CY[i];
    let sz = pz - CZ[i];

    if (!inDomain(sx, sy, sz, inx, iny, inz)) {
      if (movingGroundCell && sy < 0) {
        f[i] = loadPop(idx, i) + 6.0 * W[i] * u.inletSpeed * f32(CX[i]);
      } else {
        let k = reflectOOB(i, sx < 0 || sx >= inx, sy < 0 || sy >= iny, sz < 0 || sz >= inz);
        f[i] = loadPop(idx, OPP[k]);
      }
    } else {
      let sIdx = gridIndex(u32(sx), u32(sy), u32(sz), u.nx, u.ny);
      if ((flagsBuf[sIdx] & FLAG_SOLID) != 0u) {
        let j = OPP[i]; // link from fluid -> solid
        if (useIbb) {
          let q = readIbbFrac(idx, j);
          let fj_x = loadPop(idx, i); // EVEN step wrote f*_j(x) at (idx, OPP[j]=i)
          if (q < 0.5) {
            let fx2 = px + CX[i];
            let fy2 = py + CY[i];
            let fz2 = pz + CZ[i];
            var fj_x2 = fj_x;
            if (inDomain(fx2, fy2, fz2, inx, iny, inz)) {
              let x2Idx = gridIndex(u32(fx2), u32(fy2), u32(fz2), u.nx, u.ny);
              if ((flagsBuf[x2Idx] & FLAG_SOLID) == 0u) {
                fj_x2 = loadPop(x2Idx, i);
              }
            }
            f[i] = 2.0 * q * fj_x + (1.0 - 2.0 * q) * fj_x2;
          } else {
            let fi_x = loadPop(idx, j); // EVEN step wrote f*_i(x) at (idx, OPP[i]=j)
            f[i] = (1.0 / (2.0 * q)) * fj_x + ((2.0 * q - 1.0) / (2.0 * q)) * fi_x;
          }
        } else {
          f[i] = loadPop(idx, i);
        }
      } else {
        f[i] = loadPop(sIdx, OPP[i]);
      }
    }
  }

  applyDomainIO(&f, gid.x, gid.y, gid.z, cellFlag, u);

  let mom = computeMoments(&f);
  let rho = mom.x;
  let uVec = mom.yzw;

  var fPost: array<f32, 19>;
  let nuT = rrCollide(&f, &fPost, rho, uVec, gid.x, gid.y, gid.z, cellFlag, u);
  macroBuf[idx] = mom;

  // ODD A-A push: write fPost[i] to (x + c_i, i), or bounce-back locally to (x, OPP[i])
  var F = vec3<f32>(0.0);
  var M = vec3<f32>(0.0);
  let basePos = vec3<f32>(f32(gid.x) + 0.5, f32(gid.y) + 0.5, f32(gid.z) + 0.5);
  let cent = vec3<f32>(u.centroidX, u.centroidY, u.centroidZ);

  storePop(idx, 0u, fPost[0]);

  for (var i = 1u; i < 19u; i++) {
    let dx = px + CX[i];
    let dy = py + CY[i];
    let dz = pz + CZ[i];
    if (!inDomain(dx, dy, dz, inx, iny, inz)) {
      if (movingGroundCell && dy < 0) {
        let od = OPP[i];
        storePop(idx, od, fPost[i] + 6.0 * W[i] * u.inletSpeed * f32(CX[od]));
      } else {
        let dstDir = reflectOOB(i, dx < 0 || dx >= inx, dy < 0 || dy >= iny, dz < 0 || dz >= inz);
        storePop(idx, dstDir, fPost[i]);
      }
    } else {
      let dIdx = gridIndex(u32(dx), u32(dy), u32(dz), u.nx, u.ny);
      if ((flagsBuf[dIdx] & FLAG_SOLID) != 0u) {
        let od = OPP[i];
        var val = fPost[i];
        var qFrac = 0.5;
        if (useIbb) {
          qFrac = readIbbFrac(idx, i);
          if (qFrac >= 0.5) {
            val = (1.0 / (2.0 * qFrac)) * fPost[i] + ((2.0 * qFrac - 1.0) / (2.0 * qFrac)) * fPost[od];
          }
          // Single-node equilibrium-consistent push when q < 0.5 avoids cross-thread post-collision races
          else {
            val = 2.0 * qFrac * fPost[i] + (1.0 - 2.0 * qFrac) * feq3D(od, rho, uVec.x, uVec.y, uVec.z);
          }
        }
        storePop(idx, od, val);

        if (computeForce) {
          let cVec = vec3<f32>(f32(CX[i]), f32(CY[i]), f32(CZ[i]));
          let linkMom = (fPost[i] + val - 2.0 * W[i] * RHO0) * cVec;
          F += linkMom;
          let hitPos = basePos + qFrac * cVec;
          let r = hitPos - cent;
          M += cross(r, linkMom);
        }
      } else {
        storePop(dIdx, i, fPost[i]);
      }
    }
  }

  if (computeForce) {
    forceBuf[2u * idx] = vec4<f32>(F, 0.0);
    forceBuf[2u * idx + 1u] = vec4<f32>(M, nuT);
  }
}
`;

export const FORCE_REDUCE_3D_WGSL = /* wgsl */ `
struct ReduceParams3D {
  cellCount: u32,
  stage: u32,
  count: u32,
  _pad: u32,
};

@group(0) @binding(0) var<uniform> rp: ReduceParams3D;
@group(0) @binding(1) var<storage, read> srcBuf: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> dstBuf: array<vec4<f32>>;

var<workgroup> wgF: array<vec4<f32>, 128>;
var<workgroup> wgM: array<vec4<f32>, 128>;

@compute @workgroup_size(128, 1, 1)
fn main(
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(num_workgroups) numWg: vec3<u32>,
) {
  let stride = 128u * numWg.x;
  var accF = vec3<f32>(0.0);
  var accM = vec3<f32>(0.0);
  var maxNu = 0.0;

  var idx = wid.x * 128u + lid.x;
  while (idx < rp.count) {
    let f = srcBuf[2u * idx];
    let m = srcBuf[2u * idx + 1u];
    accF += f.xyz;
    accM += m.xyz;
    maxNu = max(maxNu, m.w);
    idx += stride;
  }
  wgF[lid.x] = vec4<f32>(accF, 0.0);
  wgM[lid.x] = vec4<f32>(accM, maxNu);
  workgroupBarrier();

  for (var s = 64u; s > 0u; s >>= 1u) {
    if (lid.x < s) {
      wgF[lid.x] = vec4<f32>(wgF[lid.x].xyz + wgF[lid.x + s].xyz, 0.0);
      let ma = wgM[lid.x];
      let mb = wgM[lid.x + s];
      wgM[lid.x] = vec4<f32>(ma.xyz + mb.xyz, max(ma.w, mb.w));
    }
    workgroupBarrier();
  }

  if (lid.x == 0u) {
    dstBuf[2u * wid.x] = wgF[0];
    dstBuf[2u * wid.x + 1u] = wgM[0];
  }
}
`;

export const EXTRACT_SLICE_3D_WGSL = /* wgsl */ `
struct SliceParams {
  nx: u32,
  ny: u32,
  nz: u32,
  axis: u32,       // 0: XY (slice z = index), 1: XZ (slice y = index), 2: YZ (slice x = index)
  sliceIndex: u32,
  fieldKind: u32,  // 0: |u|/u0, 1: vorticity |w|, 2: Cp
  outWidth: u32,
  outHeight: u32,
  inletSpeed: f32,
  _p0: f32,
  _p1: f32,
  _p2: f32,
};

@group(0) @binding(0) var<uniform> sp: SliceParams;
@group(0) @binding(1) var<storage, read> macroBuf: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> flagsBuf: array<u32>;
@group(0) @binding(3) var<storage, read_write> outBuf: array<f32>;

fn idxAt(x: u32, y: u32, z: u32) -> u32 {
  return x + sp.nx * (y + sp.ny * z);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= sp.outWidth || gid.y >= sp.outHeight) {
    return;
  }
  var px = 0u;
  var py = 0u;
  var pz = 0u;
  if (sp.axis == 0u) {
    px = gid.x;
    py = gid.y;
    pz = min(sp.sliceIndex, sp.nz - 1u);
  } else if (sp.axis == 1u) {
    px = gid.x;
    py = min(sp.sliceIndex, sp.ny - 1u);
    pz = gid.y;
  } else {
    px = min(sp.sliceIndex, sp.nx - 1u);
    pz = gid.x;
    py = gid.y;
  }

  let idx = idxAt(px, py, pz);
  let outIdx = gid.y * sp.outWidth + gid.x;
  if ((flagsBuf[idx] & 1u) != 0u) {
    outBuf[outIdx] = -999.0; // Solid sentinel
    return;
  }

  let m = macroBuf[idx];
  let u0 = max(sp.inletSpeed, 1e-4);
  if (sp.fieldKind == 0u) {
    outBuf[outIdx] = length(m.yzw) / u0;
  } else if (sp.fieldKind == 2u) {
    let q = 0.5 * u0 * u0;
    outBuf[outIdx] = ((m.x - 1.0) / 3.0) / max(q, 1e-6);
  } else {
    let xm = select(px - 1u, px, px == 0u);
    let xp = select(px + 1u, px, px + 1u >= sp.nx);
    let ym = select(py - 1u, py, py == 0u);
    let yp = select(py + 1u, py, py + 1u >= sp.ny);
    let zm = select(pz - 1u, pz, pz == 0u);
    let zp = select(pz + 1u, pz, pz + 1u >= sp.nz);

    let uXp = macroBuf[idxAt(xp, py, pz)].yzw;
    let uXm = macroBuf[idxAt(xm, py, pz)].yzw;
    let uYp = macroBuf[idxAt(px, yp, pz)].yzw;
    let uYm = macroBuf[idxAt(px, ym, pz)].yzw;
    let uZp = macroBuf[idxAt(px, py, zp)].yzw;
    let uZm = macroBuf[idxAt(px, py, zm)].yzw;

    let dUdx = (uXp - uXm) * 0.5;
    let dUdy = (uYp - uYm) * 0.5;
    let dUdz = (uZp - uZm) * 0.5;
    let wx = dUdy.z - dUdz.y;
    let wy = dUdz.x - dUdx.z;
    let wz = dUdx.y - dUdy.x;
    outBuf[outIdx] = sqrt(wx * wx + wy * wy + wz * wz) / u0;
  }
}
`;

export const SAMPLE_VERTEX_CP_WGSL = /* wgsl */ `
struct CpParams {
  nx: u32,
  ny: u32,
  nz: u32,
  vertexCount: u32,
  inletSpeed: f32,
  offsetCells: f32,
  _p0: f32,
  _p1: f32,
};

@group(0) @binding(0) var<uniform> cp: CpParams;
@group(0) @binding(1) var<storage, read> vertPosNrm: array<vec4<f32>>; // 2*v = pos.xyz, 2*v+1 = nrm.xyz
@group(0) @binding(2) var<storage, read> macroBuf: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> flagsBuf: array<u32>;
@group(0) @binding(4) var<storage, read_write> cpOut: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let v = gid.x;
  if (v >= cp.vertexCount) {
    return;
  }
  let pos = vertPosNrm[2u * v].xyz;
  let nrm = vertPosNrm[2u * v + 1u].xyz;

  // Try nominal outward probe, then extended outward probe, then opposite normal for thin/inverted faces.
  let probeOffsets = array<f32, 3>(cp.offsetCells, cp.offsetCells + 1.25, -cp.offsetCells);
  var rho = 1.0;
  var found = false;
  for (var attempt = 0u; attempt < 3u; attempt++) {
    let samplePt = pos + nrm * probeOffsets[attempt] - vec3<f32>(0.5);
    let fx = clamp(samplePt.x, 0.0, f32(cp.nx) - 1.001);
    let fy = clamp(samplePt.y, 0.0, f32(cp.ny) - 1.001);
    let fz = clamp(samplePt.z, 0.0, f32(cp.nz) - 1.001);

    let x0 = u32(floor(fx));
    let y0 = u32(floor(fy));
    let z0 = u32(floor(fz));
    let x1 = min(x0 + 1u, cp.nx - 1u);
    let y1 = min(y0 + 1u, cp.ny - 1u);
    let z1 = min(z0 + 1u, cp.nz - 1u);
    let tx = fx - f32(x0);
    let ty = fy - f32(y0);
    let tz = fz - f32(z0);

    var rhoAcc = 0.0;
    var wAcc = 0.0;
    for (var dz = 0u; dz < 2u; dz++) {
      let wz = select(1.0 - tz, tz, dz == 1u);
      let zz = select(z0, z1, dz == 1u);
      for (var dy = 0u; dy < 2u; dy++) {
        let wy = select(1.0 - ty, ty, dy == 1u);
        let yy = select(y0, y1, dy == 1u);
        for (var dx = 0u; dx < 2u; dx++) {
          let wx = select(1.0 - tx, tx, dx == 1u);
          let xx = select(x0, x1, dx == 1u);
          let cIdx = xx + cp.nx * (yy + cp.ny * zz);
          if ((flagsBuf[cIdx] & 1u) == 0u) {
            let w = wx * wy * wz;
            rhoAcc += w * macroBuf[cIdx].x;
            wAcc += w;
          }
        }
      }
    }
    if (wAcc > 1e-4) {
      rho = rhoAcc / wAcc;
      found = true;
      break;
    }
  }
  let q = max(0.5 * cp.inletSpeed * cp.inletSpeed, 1e-6);
  cpOut[v] = select(0.0, ((rho - 1.0) / 3.0) / q, found);
}
`;

export const EXTRACT_Q_WAKE_WGSL = /* wgsl */ `
struct QParams {
  nx: u32,
  ny: u32,
  nz: u32,
  maxPoints: u32,
  inletSpeed: f32,
  charLength: f32,
  qThreshold: f32,
  _p0: u32,
};

struct QOut {
  count: atomic<u32>,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
  points: array<vec4<f32>>,
};

@group(0) @binding(0) var<uniform> qp: QParams;
@group(0) @binding(1) var<storage, read> macroBuf: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> flagsBuf: array<u32>;
@group(0) @binding(3) var<storage, read_write> qOut: QOut;

fn idxAt(x: u32, y: u32, z: u32) -> u32 {
  return x + qp.nx * (y + qp.ny * z);
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let px = gid.x * 2u + 4u;
  let py = gid.y * 2u + 2u;
  let pz = gid.z * 2u + 2u;
  if (px + 12u >= qp.nx || py + 2u >= qp.ny || pz + 2u >= qp.nz) {
    return;
  }
  let idx = idxAt(px, py, pz);
  if ((flagsBuf[idx] & 3u) != 0u) {
    return;
  }

  let u0 = max(qp.inletSpeed, 1e-4);
  let L = max(qp.charLength, 4.0);

  let uXp = macroBuf[idxAt(px + 1u, py, pz)].yzw;
  let uXm = macroBuf[idxAt(px - 1u, py, pz)].yzw;
  let uYp = macroBuf[idxAt(px, py + 1u, pz)].yzw;
  let uYm = macroBuf[idxAt(px, py - 1u, pz)].yzw;
  let uZp = macroBuf[idxAt(px, py, pz + 1u)].yzw;
  let uZm = macroBuf[idxAt(px, py, pz - 1u)].yzw;

  let dudx = (uXp.x - uXm.x) * 0.5;
  let dvdx = (uXp.y - uXm.y) * 0.5;
  let dwdx = (uXp.z - uXm.z) * 0.5;

  let dudy = (uYp.x - uYm.x) * 0.5;
  let dvdy = (uYp.y - uYm.y) * 0.5;
  let dwdy = (uYp.z - uYm.z) * 0.5;

  let dudz = (uZp.x - uZm.x) * 0.5;
  let dvdz = (uZp.y - uZm.y) * 0.5;
  let dwdz = (uZp.z - uZm.z) * 0.5;

  // Hunt-Wray-Moin Q = -0.5 * tr(grad(u)^2) normalized by (u0 / L)^2
  let trG2 =
    dudx * dudx + dvdy * dvdy + dwdz * dwdz +
    2.0 * (dudy * dvdx + dudz * dwdx + dvdz * dwdy);
  let qNorm = (-0.5 * trG2) * (L * L) / (u0 * u0);

  if (qNorm >= qp.qThreshold) {
    let slot = atomicAdd(&qOut.count, 1u);
    if (slot < qp.maxPoints) {
      qOut.points[slot] = vec4<f32>(f32(px) + 0.5, f32(py) + 0.5, f32(pz) + 0.5, qNorm);
    }
  }
}
`;

export const STREAMLINES_3D_WGSL = /* wgsl */ `
struct StreamParams {
  nx: u32,
  ny: u32,
  nz: u32,
  count: u32,
  trailLen: u32,
  resetAll: u32,
  allowStallReset: u32,
  _p1: u32,
  inletSpeed: f32,
  centroidY: f32,
  centroidZ: f32,
  spreadY: f32,
  spreadZ: f32,
  stepDt: f32,
  _p2: f32,
  _p3: f32,
};

@group(0) @binding(0) var<uniform> stp: StreamParams;
@group(0) @binding(1) var<storage, read> macroBuf: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> flagsBuf: array<u32>;
@group(0) @binding(3) var<storage, read_write> trails: array<vec4<f32>>;

fn hash11(p: u32) -> f32 {
  var n = (p ^ 61u) ^ (p >> 16u);
  n *= 9u;
  n = n ^ (n >> 4u);
  n *= 0x27d4eb2du;
  n = n ^ (n >> 15u);
  return f32(n & 0x00ffffffu) / f32(0x01000000u);
}

fn seedPos(id: u32, fullDomain: bool) -> vec3<f32> {
  let u = hash11(id * 3u + 1u) * 2.0 - 1.0;
  let v = hash11(id * 3u + 2u) * 2.0 - 1.0;
  let band = hash11(id * 3u + 5u);
  let ySpan = select(stp.spreadY, f32(stp.ny) * 0.45, band > 0.72);
  let zSpan = select(stp.spreadZ, f32(stp.nz) * 0.45, band > 0.72);
  let xSeed = select(
    3.5 + hash11(id * 3u + 7u) * 4.5,
    4.0 + hash11(id * 3u + 7u) * max(f32(stp.nx) - 18.0, 8.0),
    fullDomain,
  );
  let ySeed = clamp(stp.centroidY + u * ySpan, 2.0, f32(stp.ny) - 2.5);
  let zSeed = clamp(stp.centroidZ + v * zSpan, 2.0, f32(stp.nz) - 2.5);
  return vec3<f32>(xSeed, ySeed, zSeed);
}

fn isSolidAt(pos: vec3<f32>) -> bool {
  let cX = clamp(u32(pos.x), 0u, stp.nx - 1u);
  let cY = clamp(u32(pos.y), 0u, stp.ny - 1u);
  let cZ = clamp(u32(pos.z), 0u, stp.nz - 1u);
  return (flagsBuf[cX + stp.nx * (cY + stp.ny * cZ)] & 1u) != 0u;
}

fn sampleVel(pos: vec3<f32>) -> vec3<f32> {
  let fx = clamp(pos.x - 0.5, 0.0, f32(stp.nx) - 1.001);
  let fy = clamp(pos.y - 0.5, 0.0, f32(stp.ny) - 1.001);
  let fz = clamp(pos.z - 0.5, 0.0, f32(stp.nz) - 1.001);
  let x0 = u32(floor(fx));
  let y0 = u32(floor(fy));
  let z0 = u32(floor(fz));
  let x1 = min(x0 + 1u, stp.nx - 1u);
  let y1 = min(y0 + 1u, stp.ny - 1u);
  let z1 = min(z0 + 1u, stp.nz - 1u);
  let tx = fx - f32(x0);
  let ty = fy - f32(y0);
  let tz = fz - f32(z0);

  var acc = vec3<f32>(0.0);
  for (var dz = 0u; dz < 2u; dz++) {
    let wz = select(1.0 - tz, tz, dz == 1u);
    let zz = select(z0, z1, dz == 1u);
    for (var dy = 0u; dy < 2u; dy++) {
      let wy = select(1.0 - ty, ty, dy == 1u);
      let yy = select(y0, y1, dy == 1u);
      for (var dx = 0u; dx < 2u; dx++) {
        let wx = select(1.0 - tx, tx, dx == 1u);
        let xx = select(x0, x1, dx == 1u);
        let cIdx = xx + stp.nx * (yy + stp.ny * zz);
        acc += (wx * wy * wz) * macroBuf[cIdx].yzw;
      }
    }
  }
  return acc;
}

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let id = gid.x;
  if (id >= stp.count) {
    return;
  }
  let base = id * stp.trailLen;
  let u0 = max(stp.inletSpeed, 1e-4);

  if (stp.resetAll != 0u) {
    var sp = seedPos(id, true);
    if (isSolidAt(sp)) {
      sp = seedPos(id, false);
    }
    var curX = sp.x;
    var blocked = false;
    for (var k = 0u; k < stp.trailLen; k++) {
      if (!blocked) {
        let cand = vec3<f32>(max(2.0, sp.x - f32(k) * 0.75), sp.y, sp.z);
        if (isSolidAt(cand)) {
          blocked = true;
        } else {
          curX = cand.x;
        }
      }
      trails[base + k] = vec4<f32>(curX, sp.y, sp.z, 1.0);
    }
    return;
  }

  let head = trails[base].xyz;
  let v1 = sampleVel(head);
  let mid = head + v1 * (stp.stepDt * 0.5);
  let v2 = sampleVel(mid);
  var nextPos = head + v2 * stp.stepDt;
  let speedNorm = length(v2) / u0;

  let hitSolid = isSolidAt(nextPos);
  let stalled = stp.allowStallReset != 0u && speedNorm < 0.004;

  if (
    hitSolid ||
    nextPos.x >= f32(stp.nx) - 6.0 ||
    nextPos.x < 1.0 ||
    nextPos.y < 1.0 ||
    nextPos.y >= f32(stp.ny) - 1.0 ||
    nextPos.z < 1.0 ||
    nextPos.z >= f32(stp.nz) - 1.0 ||
    stalled
  ) {
    let sp = seedPos(id, false);
    for (var k = 0u; k < stp.trailLen; k++) {
      trails[base + k] = vec4<f32>(sp, 1.0);
    }
    return;
  }

  for (var k = stp.trailLen - 1u; k > 0u; k--) {
    trails[base + k] = trails[base + k - 1u];
  }
  trails[base] = vec4<f32>(nextPos, speedNorm);
}
`;
