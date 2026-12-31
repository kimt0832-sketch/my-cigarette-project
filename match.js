import * as THREE from 'three';
import * as TSL from 'three/tsl';

export const IGNITION_STATE = Object.freeze({
  UNLIT: 'unlit',
  SCORCHING: 'scorching',
  IGNITING: 'igniting',
  LIT: 'lit',
});

const DEFAULT_OPTIONS = Object.freeze({
  seed: 1337,
  contactDuration: 1.55,    // Seconds of steady flame proximity needed to fully ignite from pristine unlit
  latchThreshold: 0.84,     // Once ignitionProgress reaches this, latch cleanly to LIT & auto-withdraw match
  flameHeight: 2.02,        // Baseline physical match flame height in scene units (cigarette radius ~0.58)
  flameWidth: 0.275,        // Baseline teardrop half-width at fullest belly
  maxFlintSparks: 24,       // Tiny wood/sulfur crackle micro-sparks
  contactOuterRadius: 1.75, // World distance from flame hot zone to cig tip where heating begins
  contactInnerRadius: 0.78, // World distance where full 100% flame-tip contact is reached
  maxDragRadius: 9.5,       // Keep freely dragged matchstick within comfortable viewport radius
});

const ASHTRAY_BOUNDS = Object.freeze({
  centerX: -1.75,
  centerZ: 0.0,
  outerRadius: 3.55,
  rimY: -1.35,
  tableY: -2.65,
});

// Closest vector & distance between segment [p1,q1] and segment [p2,q2] (zero allocations, writes into `out`)
function closestSegSeg(p1x, p1y, p1z, q1x, q1y, q1z, p2x, p2y, p2z, q2x, q2y, q2z, out) {
  const d1x = q1x - p1x;
  const d1y = q1y - p1y;
  const d1z = q1z - p1z;
  const d2x = q2x - p2x;
  const d2y = q2y - p2y;
  const d2z = q2z - p2z;
  const rx = p1x - p2x;
  const ry = p1y - p2y;
  const rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;

  let s = 0;
  let t = 0;
  if (a <= 1e-8 && e <= 1e-8) {
    s = 0;
    t = 0;
  } else if (a <= 1e-8) {
    s = 0;
    t = clamp01(f / e);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-8) {
      t = 0;
      s = clamp01(-c / a);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom > 1e-6 ? clamp01((b * f - c * e) / denom) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
      }
    }
  }

  const dx = p1x + d1x * s - (p2x + d2x * t);
  const dy = p1y + d1y * s - (p2y + d2y * t);
  const dz = p1z + d1z * s - (p2z + d2z * t);
  out.dx = dx;
  out.dy = dy;
  out.dz = dz;
  out.dist = Math.hypot(dx, dy, dz);
  out.s = s;
  out.t = t;
  return out;
}

function createRng(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / Math.max(1e-5, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

// Box-Muller standard normal sample from seeded PRNG (for Ornstein-Uhlenbeck turbulence)
function gaussianRng(rng) {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

// Exact timestep-independent Ornstein-Uhlenbeck stochastic step
function ouStep(x, target, tau, sigma, dt, rng) {
  const a = Math.exp(-dt / Math.max(1e-4, tau));
  const noise = sigma * Math.sqrt(Math.max(0, 1 - a * a)) * gaussianRng(rng);
  return target + (x - target) * a + noise;
}

// Seamless periodic 2D noise helpers for procedural wood splint & charred match head textures
function hash2Periodic(ix, iy, px, py, seed) {
  const wx = ((ix % px) + px) % px;
  const wy = ((iy % py) + py) % py;
  let h = Math.imul(wx, 374761393) + Math.imul(wy, 668265263) + Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function periodicNoise2D(u, v, px, py, seed) {
  const x = u * px;
  const y = v * py;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const n00 = hash2Periodic(ix, iy, px, py, seed);
  const n10 = hash2Periodic(ix + 1, iy, px, py, seed);
  const n01 = hash2Periodic(ix, iy + 1, px, py, seed);
  const n11 = hash2Periodic(ix + 1, iy + 1, px, py, seed);
  return (n00 * (1 - sx) + n10 * sx) * (1 - sy) + (n01 * (1 - sx) + n11 * sx) * sy;
}

function periodicFbm2D(u, v, px, py, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freqX = px;
  let freqY = py;
  for (let o = 0; o < octaves; o++) {
    sum += amp * periodicNoise2D(u, v, freqX, freqY, seed + o * 79);
    norm += amp;
    amp *= 0.5;
    freqX *= 2;
    freqY *= 2;
  }
  return sum / Math.max(1e-5, norm);
}

/**
 * Fast periodic 3D value-noise grid upsampler for startup-baked 64^3 RGBA8 Data3DTexture (~18 ms, 1.05 MB VRAM).
 * Pre-generates tiny periodic base grids (4^3, 8^3, 16^3) and trilinearly interpolates with smoothstep.
 */
function makeGrid3D(nx, ny, nz, rng) {
  const arr = new Float32Array(nx * ny * nz);
  for (let i = 0; i < arr.length; i++) arr[i] = rng();
  return arr;
}

function sampleGrid3D(grid, nx, ny, nz, u, v, w) {
  const fx = u * nx;
  const fy = v * ny;
  const fz = w * nz;
  const x0 = Math.floor(fx) % nx;
  const y0 = Math.floor(fy) % ny;
  const z0 = Math.floor(fz) % nz;
  const x1 = (x0 + 1) % nx;
  const y1 = (y0 + 1) % ny;
  const z1 = (z0 + 1) % nz;
  const tx = fx - Math.floor(fx);
  const ty = fy - Math.floor(fy);
  const tz = fz - Math.floor(fz);
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const sz = tz * tz * (3 - 2 * tz);

  const strideZ = nx * ny;
  const z0Off = z0 * strideZ;
  const z1Off = z1 * strideZ;
  const y0Off = y0 * nx;
  const y1Off = y1 * nx;

  const c000 = grid[z0Off + y0Off + x0];
  const c100 = grid[z0Off + y0Off + x1];
  const c010 = grid[z0Off + y1Off + x0];
  const c110 = grid[z0Off + y1Off + x1];
  const c001 = grid[z1Off + y0Off + x0];
  const c101 = grid[z1Off + y0Off + x1];
  const c011 = grid[z1Off + y1Off + x0];
  const c111 = grid[z1Off + y1Off + x1];

  const c00 = c000 + (c100 - c000) * sx;
  const c10 = c010 + (c110 - c010) * sx;
  const c01 = c001 + (c101 - c001) * sx;
  const c11 = c011 + (c111 - c011) * sx;
  const c0 = c00 + (c10 - c00) * sy;
  const c1 = c01 + (c11 - c01) * sy;
  return c0 + (c1 - c0) * sz;
}

/**
 * Bake ONE shared seamless 64^3 RGBA8 WebGL2 Data3DTexture at startup:
 * - R: 3-octave isotropic periodic fBm (flame density & temperature modulation)
 * - G: anisotropic ridged vertical filament field (crisp rising flame tongues)
 * - B, A: divergence-free horizontal 3D curl velocity (vx, vz) from vector potential Psi
 */
function createFlameVolumeTexture(size = 64) {
  const rng = createRng(42071);
  const g4a = makeGrid3D(4, 4, 4, rng);
  const g8a = makeGrid3D(8, 8, 8, rng);
  const g16a = makeGrid3D(16, 16, 16, rng);

  // Vertically stretched grids for wispy filament tongues
  const g8r = makeGrid3D(8, 4, 8, rng);
  const g16r = makeGrid3D(16, 8, 16, rng);

  // Stream-function vector potential components (PsiX, PsiY, PsiZ) for multi-scale divergence-free curl
  const px4 = makeGrid3D(4, 4, 4, rng);
  const px8 = makeGrid3D(8, 8, 8, rng);
  const px16 = makeGrid3D(16, 16, 16, rng);
  const py4 = makeGrid3D(4, 4, 4, rng);
  const py8 = makeGrid3D(8, 8, 8, rng);
  const py16 = makeGrid3D(16, 16, 16, rng);
  const pz4 = makeGrid3D(4, 4, 4, rng);
  const pz8 = makeGrid3D(8, 8, 8, rng);
  const pz16 = makeGrid3D(16, 16, 16, rng);

  const count = size * size * size;
  const psiX = new Float32Array(count);
  const psiY = new Float32Array(count);
  const psiZ = new Float32Array(count);
  const data = new Uint8Array(count * 4);

  const invS = 1 / size;
  for (let z = 0; z < size; z++) {
    const w = z * invS;
    const zOff = z * size * size;
    for (let y = 0; y < size; y++) {
      const v = y * invS;
      const yOff = zOff + y * size;
      for (let x = 0; x < size; x++) {
        const u = x * invS;
        const i = yOff + x;

        const fBase =
          sampleGrid3D(g4a, 4, 4, 4, u, v, w) * 0.54 +
          sampleGrid3D(g8a, 8, 8, 8, u, v, w) * 0.30 +
          sampleGrid3D(g16a, 16, 16, 16, u, v, w) * 0.16;

        const rRaw =
          sampleGrid3D(g8r, 8, 4, 8, u, v, w) * 0.60 +
          sampleGrid3D(g16r, 16, 8, 16, u, v, w) * 0.40;
        const ridgeBase = 1.0 - Math.abs(rRaw * 2.0 - 1.0);
        const fRidge = ridgeBase * Math.sqrt(Math.max(0.0, ridgeBase));

        psiX[i] =
          sampleGrid3D(px4, 4, 4, 4, u, v, w) * 0.56 +
          sampleGrid3D(px8, 8, 8, 8, u, v, w) * 0.28 +
          sampleGrid3D(px16, 16, 16, 16, u, v, w) * 0.16;
        psiY[i] =
          sampleGrid3D(py4, 4, 4, 4, u, v, w) * 0.56 +
          sampleGrid3D(py8, 8, 8, 8, u, v, w) * 0.28 +
          sampleGrid3D(py16, 16, 16, 16, u, v, w) * 0.16;
        psiZ[i] =
          sampleGrid3D(pz4, 4, 4, 4, u, v, w) * 0.56 +
          sampleGrid3D(pz8, 8, 8, 8, u, v, w) * 0.28 +
          sampleGrid3D(pz16, 16, 16, 16, u, v, w) * 0.16;

        const o = i * 4;
        data[o] = Math.round(clamp01(fBase) * 255);
        data[o + 1] = Math.round(clamp01(fRidge) * 255);
      }
    }
  }

  // Discrete periodic central differences for exact divergence-free curl: vx = dPsiZ/dy - dPsiY/dz, vz = dPsiY/dx - dPsiX/dy
  const s2 = size * size;
  const mask = size - 1;
  const curlScale = size * 0.24;
  for (let z = 0; z < size; z++) {
    const zp = ((z + 1) & mask) * s2;
    const zm = ((z - 1) & mask) * s2;
    const zc = z * s2;
    for (let y = 0; y < size; y++) {
      const yp = ((y + 1) & mask) * size;
      const ym = ((y - 1) & mask) * size;
      const yc = y * size;
      for (let x = 0; x < size; x++) {
        const xp = (x + 1) & mask;
        const xm = (x - 1) & mask;
        const vx = ((psiZ[zc + yp + x] - psiZ[zc + ym + x]) - (psiY[zp + yc + x] - psiY[zm + yc + x])) * curlScale;
        const vz = ((psiY[zc + yc + xp] - psiY[zc + yc + xm]) - (psiX[zc + yp + x] - psiX[zc + ym + x])) * curlScale;
        const nvx = vx / (1 + Math.abs(vx));
        const nvz = vz / (1 + Math.abs(vz));
        const o = (zc + yc + x) * 4;
        data[o + 2] = Math.round(clamp01(nvx * 0.5 + 0.5) * 255);
        data[o + 3] = Math.round(clamp01(nvz * 0.5 + 0.5) * 255);
      }
    }
  }

  const tex = new THREE.Data3DTexture(data, size, size, size);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  if (THREE.NoColorSpace !== undefined) tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.wrapR = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural aspen wood splint + progressive toasted/carbonized collar + incandescent micro-ember fissures:
 * - albedoMap: warm pale aspen wood grain -> toasted caramel pyrolysis band -> cracked matte charcoal collar
 * - emissiveMap: glowing blackbody micro-ember fissures & smoldering hairline cracks right at the neck-to-head collar
 * - bumpMap: fine longitudinal wood fibers + deep alligator-charred carbon cracking near the top collar
 */
function createWoodSplintTextures() {
  const w = 128;
  const h = 256;
  const albedo = new Uint8Array(w * h * 4);
  const emissive = new Uint8Array(w * h * 4);
  const bump = new Uint8Array(w * h * 4);

  for (let y = 0; y < h; y++) {
    const v = y / (h - 1); // 0 = bottom wood handle, 1 = top charred carbon collar fused into match head
    const toastMask = smoothstep(0.62, 0.84, v);
    const charMask = smoothstep(0.77, 0.925, v);
    const emberCollar = smoothstep(0.895, 0.992, v);
    const hotLip = smoothstep(0.955, 0.998, v);

    for (let x = 0; x < w; x++) {
      const u = x / w;
      const grain = periodicFbm2D(u, v, 12, 2, 3, 503);
      const fine = periodicFbm2D(u, v, 28, 4, 2, 709);
      const charGrid = periodicFbm2D(u, v, 14, 18, 3, 977);
      const fissure = 1 - Math.abs(periodicFbm2D(u, v, 16, 22, 3, 1217) * 2 - 1);
      const microPore = periodicFbm2D(u, v, 24, 24, 2, 1483);

      // Warm pale aspen wood (#d8b588 -> #ba9162) with longitudinal fiber striation
      let r = 0.78 + (grain - 0.5) * 0.17 + (fine - 0.5) * 0.055;
      let g = 0.63 + (grain - 0.5) * 0.14 + (fine - 0.5) * 0.042;
      let b = 0.44 + (grain - 0.5) * 0.11 + (fine - 0.5) * 0.032;

      // Toasted amber-brown pyrolysis transition below the carbonized collar
      const toastAmt = toastMask * (0.85 + 0.15 * grain);
      r = r * (1 - toastAmt * 0.60) + 0.21 * (toastAmt * 0.60);
      g = g * (1 - toastAmt * 0.72) + 0.095 * (toastAmt * 0.72);
      b = b * (1 - toastAmt * 0.82) + 0.042 * (toastAmt * 0.82);

      // Deep porous blackened charcoal carbon collar with subtle silvery-gray ash dusting on char ridges
      const charRidge = smoothstep(0.35, 0.80, charGrid);
      const ashDust = smoothstep(0.68, 0.94, microPore) * charMask * (1 - hotLip * 0.6) * 0.055;
      const charR = 0.036 + charRidge * 0.036 + ashDust;
      const charG = 0.032 + charRidge * 0.030 + ashDust;
      const charB = 0.031 + charRidge * 0.028 + ashDust;
      r = r * (1 - charMask) + charR * charMask;
      g = g * (1 - charMask) + charG * charMask;
      b = b * (1 - charMask) + charB * charMask;

      // Glowing incandescent micro-ember fissures & smoldering carbon lip right at the neck/head junction
      const crackSharp = smoothstep(0.76, 0.97, fissure);
      const crackHot = crackSharp * emberCollar;
      const lipGlow = (0.35 + 0.65 * smoothstep(0.45, 0.88, charGrid)) * hotLip;
      const emberHeat = clamp01(crackHot * 0.95 + lipGlow * 0.72);

      // Slight diffuse warmth inside glowing cracks
      r += emberHeat * 0.14;
      g += emberHeat * 0.04;

      // Blackbody ember emissive: hairline crack centers glow molten amber-gold, edges glow deep cherry-orange
      const hotCore = smoothstep(0.48, 0.95, emberHeat);
      const er = clamp01(emberHeat * 1.0);
      const eg = clamp01(emberHeat * (0.20 + 0.44 * hotCore));
      const eb = clamp01(emberHeat * (0.012 + 0.11 * hotCore * hotCore));

      // Height relief: gentle wood grain on handle, cracked alligator-charred relief at collar
      const woodH = 0.50 + (grain - 0.5) * 0.24 + (fine - 0.5) * 0.14;
      const charH = 0.48 + (charRidge - 0.5) * 0.42 - crackSharp * 0.36;
      const hVal = clamp01(woodH * (1 - charMask) + charH * charMask);
      const bByte = Math.round(hVal * 255);

      const idx = (y * w + x) * 4;
      albedo[idx] = Math.round(clamp01(r) * 255);
      albedo[idx + 1] = Math.round(clamp01(g) * 255);
      albedo[idx + 2] = Math.round(clamp01(b) * 255);
      albedo[idx + 3] = 255;

      emissive[idx] = Math.round(er * 255);
      emissive[idx + 1] = Math.round(eg * 255);
      emissive[idx + 2] = Math.round(eb * 255);
      emissive[idx + 3] = 255;

      bump[idx] = bByte;
      bump[idx + 1] = bByte;
      bump[idx + 2] = bByte;
      bump[idx + 3] = 255;
    }
  }

  const albedoMap = new THREE.DataTexture(albedo, w, h, THREE.RGBAFormat);
  albedoMap.colorSpace = THREE.SRGBColorSpace;
  albedoMap.wrapS = THREE.RepeatWrapping;
  albedoMap.wrapT = THREE.ClampToEdgeWrapping;
  albedoMap.magFilter = THREE.LinearFilter;
  albedoMap.minFilter = THREE.LinearFilter;
  albedoMap.needsUpdate = true;

  const emissiveMap = new THREE.DataTexture(emissive, w, h, THREE.RGBAFormat);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.wrapS = THREE.RepeatWrapping;
  emissiveMap.wrapT = THREE.ClampToEdgeWrapping;
  emissiveMap.magFilter = THREE.LinearFilter;
  emissiveMap.minFilter = THREE.LinearFilter;
  emissiveMap.needsUpdate = true;

  const bumpMap = new THREE.DataTexture(bump, w, h, THREE.RGBAFormat);
  if (THREE.NoColorSpace !== undefined) bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.ClampToEdgeWrapping;
  bumpMap.magFilter = THREE.LinearFilter;
  bumpMap.minFilter = THREE.LinearFilter;
  bumpMap.needsUpdate = true;

  return { albedoMap, emissiveMap, bumpMap };
}

/**
 * Procedural blistered charred sulfur-carbon match head textures:
 * - albedoMap: oxidized burnt-crimson lower sulfur crust fading into porous blackened charcoal slag & faint ash tips
 * - emissiveMap: glowing blackbody orange-gold micro-ember fissures concentrated at the head/neck combustion ring
 * - bumpMap: volcanic slag craters, blisters, and thermal fracture seams
 */
function createMatchHeadTextures() {
  const w = 192;
  const h = 192;
  const albedo = new Uint8Array(w * h * 4);
  const emissive = new Uint8Array(w * h * 4);
  const bump = new Uint8Array(w * h * 4);

  for (let y = 0; y < h; y++) {
    const v = y / (h - 1); // 0 = bottom collar joining charred wood neck, 1 = top apex inside dark pyrolysis core
    const charGrad = smoothstep(0.08, 0.64, v);
    const collarZone = smoothstep(0.0, 0.14, v) * (1 - smoothstep(0.24, 0.56, v));
    const crownZone = smoothstep(0.18, 0.42, v) * (1 - smoothstep(0.66, 0.94, v));

    for (let x = 0; x < w; x++) {
      const u = x / w;
      const blister = periodicFbm2D(u, v, 8, 8, 3, 613);
      const pit = periodicFbm2D(u, v, 20, 20, 2, 829);
      const fissure1 = 1 - Math.abs(periodicFbm2D(u, v, 10, 10, 3, 353) * 2 - 1);
      const fissure2 = 1 - Math.abs(periodicFbm2D(u, v, 22, 22, 2, 1301) * 2 - 1);

      // Oxidized burnt-crimson sulfur crust near lower collar -> porous matte charcoal slag with micro ash speckling
      const crimson = (1 - charGrad) * (0.48 + 0.52 * blister);
      const poreShade = 0.58 + 0.46 * smoothstep(0.24, 0.76, pit);
      const ashSpeck = smoothstep(0.74, 0.95, blister * 0.55 + pit * 0.45) * charGrad * 0.065;
      const r = (0.038 + blister * 0.048 + crimson * 0.17 + ashSpeck) * poreShade;
      const g = (0.032 + blister * 0.036 + crimson * 0.026 + ashSpeck) * poreShade;
      const b = (0.031 + blister * 0.034 + crimson * 0.022 + ashSpeck) * poreShade;

      // Crisp incandescent micro-ember fissures concentrated at the head/neck combustion ring + sparse crown veins
      const mainCrack = smoothstep(0.78, 0.97, fissure1);
      const microCrack = smoothstep(0.84, 0.985, fissure2);
      const slagPore = smoothstep(0.76, 0.94, blister * 0.55 + pit * 0.45);
      const eRing = (mainCrack * 0.95 + microCrack * 0.55 + slagPore * 0.45) * collarZone;
      const eCrown = (mainCrack * 0.52 + microCrack * 0.35 + slagPore * 0.25) * crownZone;
      const eMag = clamp01(eRing * 1.15 + eCrown * 0.72);
      const eHot = smoothstep(0.50, 0.96, eMag);

      // Height relief: puffed slag blisters carved by pits & sharp thermal fissures
      const hVal = clamp01(0.45 + blister * 0.45 - (1 - poreShade) * 0.28 - mainCrack * 0.30 - microCrack * 0.14);
      const bByte = Math.round(hVal * 255);

      const idx = (y * w + x) * 4;
      albedo[idx] = Math.round(clamp01(r) * 255);
      albedo[idx + 1] = Math.round(clamp01(g) * 255);
      albedo[idx + 2] = Math.round(clamp01(b) * 255);
      albedo[idx + 3] = 255;

      emissive[idx] = Math.round(clamp01(eMag * 1.0) * 255);
      emissive[idx + 1] = Math.round(clamp01(eMag * (0.22 + 0.42 * eHot)) * 255);
      emissive[idx + 2] = Math.round(clamp01(eMag * (0.015 + 0.12 * eHot * eHot)) * 255);
      emissive[idx + 3] = 255;

      bump[idx] = bByte;
      bump[idx + 1] = bByte;
      bump[idx + 2] = bByte;
      bump[idx + 3] = 255;
    }
  }

  const albedoMap = new THREE.DataTexture(albedo, w, h, THREE.RGBAFormat);
  albedoMap.colorSpace = THREE.SRGBColorSpace;
  albedoMap.wrapS = THREE.RepeatWrapping;
  albedoMap.wrapT = THREE.ClampToEdgeWrapping;
  albedoMap.magFilter = THREE.LinearFilter;
  albedoMap.minFilter = THREE.LinearFilter;
  albedoMap.needsUpdate = true;

  const emissiveMap = new THREE.DataTexture(emissive, w, h, THREE.RGBAFormat);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.wrapS = THREE.RepeatWrapping;
  emissiveMap.wrapT = THREE.ClampToEdgeWrapping;
  emissiveMap.magFilter = THREE.LinearFilter;
  emissiveMap.minFilter = THREE.LinearFilter;
  emissiveMap.needsUpdate = true;

  const bumpMap = new THREE.DataTexture(bump, w, h, THREE.RGBAFormat);
  if (THREE.NoColorSpace !== undefined) bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.ClampToEdgeWrapping;
  bumpMap.magFilter = THREE.LinearFilter;
  bumpMap.minFilter = THREE.LinearFilter;
  bumpMap.needsUpdate = true;

  return { albedoMap, emissiveMap, bumpMap };
}

/**
 * Build a porous, blistered charred match-head mesh (elongated bulbous teardrop with slag craters).
 */
function buildMatchHeadGeometry() {
  const geo = new THREE.SphereGeometry(0.145, 32, 24);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const yn = y / 0.145; // -1..1
    const pinch = yn < 0 ? 0.80 + 0.20 * (1 + yn) : 1.0 - 0.15 * yn * yn;
    const blister =
      1.0 +
      0.085 * Math.sin(x * 34 + y * 27) * Math.cos(z * 39 - y * 21) +
      0.048 * Math.sin(y * 61 + z * 43 - x * 31) +
      0.025 * Math.cos(x * 88 - z * 77);
    x *= pinch * blister;
    z *= pinch * blister;
    y *= 1.48 * blister;
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Tight metric bounding cylinder (radius 0.64, y ∈ [-0.46, +2.42]) for Option C single-pass raymarching.
 * Covers both the charred upper wooden neck below the head AND tall surged flame tongues with ~22% less empty overdraw.
 */
function buildMetricVolumeProxy() {
  const geo = new THREE.CylinderGeometry(0.64, 0.64, 2.88, 24, 1, false);
  geo.translate(0, 0.98, 0);
  return geo;
}

/**
 * Fullscreen bilinear composite material (portable WebGPU/WebGL2 TSL MeshBasicNodeMaterial) for blending the
 * adaptive-resolution cached volumetric flame RT onto the active framebuffer with premultiplied alpha.
 * Uses `TSL.screenUV` (matching WebGPURenderer's own `_renderOutput` quad) so `TextureNode.setupUV()` aligns
 * top-left WebGPU RenderTargets and bottom-left WebGL2 RenderTargets upright with zero double-flip!
 */
function createFlameCompositeMaterial() {
  const placeholderTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
  placeholderTex.needsUpdate = true;

  const uFlameTex = TSL.texture(placeholderTex);
  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });

  material.vertexNode = TSL.vec4(TSL.positionGeometry.xy, TSL.float(0.0), TSL.float(1.0));
  material.fragmentNode = TSL.Fn(() => {
    const c = uFlameTex.sample(TSL.screenUV).toVar();
    TSL.If(c.a.lessThan(0.002).and(TSL.dot(c.rgb, c.rgb).lessThan(1e-5)), () => {
      TSL.Discard();
    });
    return c;
  })();

  material.uniforms = {
    uFlameTex,
  };
  material.userData._placeholderTex = placeholderTex;
  return material;
}

/**
 * Option C — Single-Pass 36-Step Physical Volumetric Radiative-Transfer Match Flame Shader (Portable WebGPU/WebGL2 TSL):
 * - Hardware-interpolated 64^3 sampler3D curl + ridged turbulence (2 explicit-LOD `.level(0)` fetches/step, 0 UV seams)
 * - Exact solid occlusion against tilted match head + wooden shaft SDF (FrontSide proxy -> blue sheath wraps IN FRONT of head!)
 * - Analytic ray-capsule occlusion against cigarette cylinder so flame naturally occludes behind the cigarette
 * - Thermal wall quenching gap + continuous upward-tapering CH* & C2* sapphire-cyan sleeve with warm amber overlap bridge
 * - Curved dome-hugging dark pyrolysis vapor hollow (zero horizontal shelf)
 * - Kirchhoff self-clamping Planckian soot luminescence (1050–1950K overlapping ramp, silky upper tips, zero flat white clipping)
 * - Traveling Kelvin-Helmholtz buoyancy puffing waves (10–14 Hz) + occluder-aware O(1) scatter halo
 * - Optional inline Hill ACESFilmic + IEC sRGB encoding (`uOffscreenEncode`) for RGBA8 RT fallback; linear HDR output on HalfFloat RT
 */
function createPhotorealisticFlameMaterial(volumeTex) {
  const uTime = TSL.uniform(0);
  const uAdvect = TSL.uniform(0);
  const uIntensity = TSL.uniform(1);
  const uSteps = TSL.uniform(20, 'int');
  const uFlameHeight = TSL.uniform(2.02);
  const uBaseRadius = TSL.uniform(0.275);
  const uPuffPhase = TSL.uniform(0);
  const uPuffAmp = TSL.uniform(0.6);
  const uSurge = TSL.uniform(0);
  const uTurbBoost = TSL.uniform(1.0);
  const uContact = TSL.uniform(0);
  const uBend = TSL.uniform(new THREE.Vector2(0, 0));
  const uDraft = TSL.uniform(new THREE.Vector2(0, 0));
  const uNeckBaseXZ = TSL.uniform(new THREE.Vector2(0.16, 0));
  const uHeadApexXZ = TSL.uniform(new THREE.Vector2(-0.14, 0));
  const uInvModel = TSL.uniform(new THREE.Matrix4());
  const uStickFromFlame = TSL.uniform(new THREE.Matrix4());
  const uCigA = TSL.uniform(new THREE.Vector3(0, 0, 0));
  const uCigB = TSL.uniform(new THREE.Vector3(-8, 0, 0));
  const uCigR = TSL.uniform(0.0);
  const uHaloPulse = TSL.uniform(1.0);
  const uOffscreenEncode = TSL.uniform(0.0);
  const uExposure = TSL.uniform(1.08);

  const uniforms = {
    uNoise3D: { value: volumeTex },
    uTime,
    uAdvect,
    uIntensity,
    uSteps,
    uFlameHeight,
    uBaseRadius,
    uPuffPhase,
    uPuffAmp,
    uSurge,
    uTurbBoost,
    uContact,
    uBend,
    uDraft,
    uNeckBaseXZ,
    uHeadApexXZ,
    uInvModel,
    uStickFromFlame,
    uCigA,
    uCigB,
    uCigR,
    uHaloPulse,
    uOffscreenEncode,
    uExposure,
  };

  // WGSL-safe helper: monotonic smoothstep(low, high, x) where low < high always!
  const ssUp = (lo, hi, x) => TSL.smoothstep(lo, hi, x);
  const ssDown = (lo, hi, x) => TSL.float(1.0).sub(TSL.smoothstep(lo, hi, x));
  const safePow = (base, exp) => TSL.pow(TSL.max(base, 1e-5), exp);

  // Hill ACESFilmic + IEC sRGB OETF (strictly WGSL-safe pow base) for RGBA8 offscreen RT path
  const encodeAcesSrgb = TSL.Fn(([col, exposure]) => {
    const acesCol = TSL.acesFilmicToneMapping(col, exposure).clamp(0.0, 1.0);
    const srgbHigh = TSL.pow(TSL.max(acesCol, TSL.vec3(1e-5)), TSL.vec3(0.41666)).mul(1.055).sub(0.055);
    const srgbLow = acesCol.mul(12.92);
    return TSL.mix(srgbHigh, srgbLow, acesCol.lessThanEqual(0.0031308));
  });

  // Jimenez Interleaved Gradient Noise for banding-free raymarch jitter
  const ign = (p) => TSL.fract(TSL.float(52.9829189).mul(TSL.fract(TSL.dot(p, TSL.vec2(0.06711056, 0.00583715)))));

  // Solid matchstick SDFs in stick-local space (matches buildMatchHeadGeometry + tapered wood shaft)
  const sdMatchHead = (ps) => {
    const q = ps.sub(TSL.vec3(0.0, 0.02, 0.0)).div(TSL.vec3(0.148, 0.218, 0.148));
    return TSL.length(q).sub(1.0).mul(0.148);
  };

  const sdWoodShaft = (ps) => {
    const neckPinch = TSL.float(1.0).sub(TSL.float(0.14).mul(ssUp(-0.36, -0.06, ps.y)));
    const b = TSL.vec3(TSL.float(0.074).mul(neckPinch), TSL.float(1.65), TSL.float(0.074).mul(neckPinch));
    const q = TSL.abs(ps.sub(TSL.vec3(0.0, -1.73, 0.0))).sub(b);
    return TSL.length(TSL.max(q, TSL.vec3(0.0)))
      .add(TSL.min(TSL.max(q.x, TSL.max(q.y, q.z)), 0.0))
      .sub(0.008);
  };

  const sdSolidMatch = (ps) => TSL.min(sdMatchHead(ps), sdWoodShaft(ps));

  // Tight metric bounding cylinder intersection: radius 0.64, y ∈ [-0.46, +2.42]
  const intersectCylinder = TSL.Fn(([ro, rd]) => {
    const out = TSL.vec2(1.0, -1.0).toVar();
    const R = TSL.float(0.64);
    const a = TSL.dot(rd.xz, rd.xz);
    const b = TSL.dot(ro.xz, rd.xz);
    const c = TSL.dot(ro.xz, ro.xz).sub(R.mul(R));
    const disc = b.mul(b).sub(a.mul(c)).toVar();
    TSL.If(disc.greaterThanEqual(0.0), () => {
      const sq = TSL.sqrt(TSL.max(0.0, disc));
      const invA = TSL.float(1.0).div(TSL.max(a, 1e-5));
      const t0Cyl = b.negate().sub(sq).mul(invA);
      const t1Cyl = b.negate().add(sq).mul(invA);

      const fallbackDy = TSL.select(rd.y.lessThan(0.0), TSL.float(-1e-5), TSL.float(1e-5));
      const safeDy = TSL.select(TSL.abs(rd.y).lessThan(1e-5), fallbackDy, rd.y);
      const ty0 = TSL.float(-0.46).sub(ro.y).div(safeDy);
      const ty1 = TSL.float(2.42).sub(ro.y).div(safeDy);
      const t0 = TSL.max(TSL.max(t0Cyl, TSL.min(ty0, ty1)), 0.0);
      const t1 = TSL.min(t1Cyl, TSL.max(ty0, ty1));
      out.assign(TSL.vec2(t0, t1));
    });
    return out;
  });

  // Analytic ray-capsule nearest positive hit (Inigo Quilez) for cigarette occlusion
  const intersectCapsule = TSL.Fn(([ro, rd, pa, pb, r]) => {
    const hitT = TSL.float(1e9).toVar();
    const ba = pb.sub(pa);
    const oa = ro.sub(pa);
    const baba = TSL.dot(ba, ba);
    TSL.If(baba.greaterThanEqual(1e-5).and(r.greaterThan(0.001)), () => {
      const bard = TSL.dot(ba, rd);
      const baoa = TSL.dot(ba, oa);
      const rdoa = TSL.dot(rd, oa);
      const oaoa = TSL.dot(oa, oa);
      const a = baba.sub(bard.mul(bard));
      const b = baba.mul(rdoa).sub(baoa.mul(bard));
      const c = baba.mul(oaoa).sub(baoa.mul(baoa)).sub(r.mul(r).mul(baba));
      const h = b.mul(b).sub(a.mul(c));
      TSL.If(h.greaterThanEqual(0.0), () => {
        const tCyl = b.negate().sub(TSL.sqrt(TSL.max(0.0, h))).div(TSL.max(a, 1e-5));
        const y = baoa.add(tCyl.mul(bard));
        TSL.If(y.greaterThan(0.0).and(y.lessThan(baba)).and(tCyl.greaterThan(0.0)), () => {
          hitT.assign(tCyl);
        }).Else(() => {
          const oc = TSL.select(y.lessThanEqual(0.0), oa, ro.sub(pb));
          const b2 = TSL.dot(rd, oc);
          const c2 = TSL.dot(oc, oc).sub(r.mul(r));
          const h2 = b2.mul(b2).sub(c2);
          TSL.If(h2.greaterThan(0.0), () => {
            const ts = b2.negate().sub(TSL.sqrt(TSL.max(0.0, h2)));
            TSL.If(ts.greaterThan(0.0), () => {
              hitT.assign(ts);
            });
          });
        });
      });
    });
    return hitT;
  });

  // Shortest distance^2 and ray parameter tN from ray (ro, rd) to segment [pA, pB] for occluded O(1) scatter halo
  const raySegmentDist2 = TSL.Fn(([ro, rd, pA, pB]) => {
    const u = pB.sub(pA);
    const w = ro.sub(pA);
    const a = TSL.dot(rd, rd);
    const b = TSL.dot(rd, u);
    const c = TSL.dot(u, u);
    const d = TSL.dot(rd, w);
    const e = TSL.dot(u, w);
    const denom = TSL.max(a.mul(c).sub(b.mul(b)), 1e-5);
    const sN = TSL.clamp(a.mul(e).sub(b.mul(d)).div(denom), 0.0, 1.0);
    const tN = TSL.max(0.0, b.mul(sN).sub(d).div(TSL.max(a, 1e-5)));
    const diff = ro.add(rd.mul(tN)).sub(pA.add(u.mul(sN)));
    return TSL.vec2(TSL.dot(diff, diff), tN);
  });

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.FrontSide,
    toneMapped: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });

  material.fragmentNode = TSL.Fn(() => {
    TSL.If(uIntensity.lessThanEqual(0.005), () => {
      TSL.Discard();
    });

    // Metric flame-local ray (zero non-uniform distortion)
    const ro = uInvModel.mul(TSL.vec4(TSL.cameraPosition, 1.0)).xyz.toVar();
    const wpLocal = uInvModel.mul(TSL.vec4(TSL.positionWorld, 1.0)).xyz;
    const rd = TSL.normalize(wpLocal.sub(ro).add(TSL.vec3(1e-5))).toVar();

    const hit = intersectCylinder(ro, rd).toVar();
    TSL.If(hit.x.greaterThanEqual(hit.y), () => {
      TSL.Discard();
    });

    // 1. Exact solid occlusion against tilted match head + wood shaft (9-step sphere trace)
    const tMax = hit.y.toVar();
    const hitSolid = TSL.bool(false).toVar();
    const ts = hit.x.toVar();
    TSL.Loop({ start: TSL.int(0), end: TSL.int(9), type: 'int', condition: '<' }, () => {
      const pTest = ro.add(rd.mul(ts));
      const psTest = uStickFromFlame.mul(TSL.vec4(pTest, 1.0)).xyz;
      const dS = sdSolidMatch(psTest);
      TSL.If(dS.lessThan(0.003), () => {
        tMax.assign(TSL.min(tMax, ts));
        hitSolid.assign(TSL.bool(true));
        TSL.Break();
      });
      ts.addAssign(TSL.max(dS, 0.015));
      TSL.If(ts.greaterThanEqual(tMax), () => {
        TSL.Break();
      });
    });
    const solidRimMask = TSL.select(hitSolid, TSL.float(0.0), TSL.float(1.0)).toVar();

    // 2. Analytic occlusion against cigarette cylinder so dragging match behind cigarette hides flame cleanly
    TSL.If(uCigR.greaterThan(0.01), () => {
      const tCig = intersectCapsule(ro, rd, uCigA, uCigB, uCigR);
      tMax.assign(TSL.min(tMax, tCig));
    });

    TSL.If(tMax.lessThanEqual(hit.x.add(0.002)), () => {
      TSL.Discard();
    });

    // Adaptive step count (18 overview .. 36 deep macro) + early empty-space skip (~60% fewer 3D texture fetches!)
    const steps = TSL.clamp(uSteps, TSL.int(14), TSL.int(36)).toVar();
    const span = tMax.sub(hit.x);
    const ds = span.div(TSL.float(steps)).toVar();
    const jitter = ign(TSL.screenCoordinate.xy);
    const t = hit.x.add(jitter.mul(ds)).toVar();

    const L_lin = TSL.vec3(0.0).toVar();
    const T = TSL.float(1.0).toVar();

    const H = TSL.max(0.85, uFlameHeight).toVar();
    const baseAnchor = TSL.mix(uNeckBaseXZ, uHeadApexXZ, 0.56).toVar();
    const rdXZ = TSL.normalize(rd.xz.add(TSL.vec2(1e-5, 0.0))).toVar();

    const c1050 = TSL.vec3(0.58, 0.042, 0.0012);
    const c1450 = TSL.vec3(1.38, 0.290, 0.0090);
    const c1720 = TSL.vec3(2.16, 0.890, 0.0580);
    const c1950 = TSL.vec3(3.12, 1.980, 0.4600);

    TSL.Loop({ start: TSL.int(0), end: TSL.int(36), type: 'int', condition: '<' }, ({ i }) => {
      TSL.If(i.greaterThanEqual(steps), () => {
        TSL.Break();
      });

      const p = ro.add(rd.mul(t)).toVar();
      const u = TSL.clamp(p.y.add(0.28).div(H), 0.0, 1.0).toVar();

      TSL.If(u.greaterThan(0.002).and(u.lessThan(0.998)), () => {
        const ps = uStickFromFlame.mul(TSL.vec4(p, 1.0)).xyz.toVar();
        const dSolid = sdSolidMatch(ps).toVar();

        TSL.If(dSolid.greaterThan(0.002), () => {
          const u2 = u.mul(u);
          const travelPhase = uPuffPhase.sub(u.mul(6.8)).toVar();
          const upperMask = ssUp(0.14, 0.94, u);
          const swayWaveX = TSL.sin(travelPhase).mul(0.038).mul(uPuffAmp).mul(upperMask);
          const swayWaveZ = TSL.cos(travelPhase.mul(0.78).add(0.6)).mul(0.030).mul(uPuffAmp).mul(upperMask);
          const contactCurl = uContact.mul(ssUp(0.40, 0.98, u)).mul(0.13);
          const plumeSway = uBend.add(TSL.vec2(contactCurl, 0.0)).mul(u2)
            .add(uDraft.mul(u2).mul(0.72))
            .add(TSL.vec2(swayWaveX, swayWaveZ));
          const centerXZ = TSL.mix(baseAnchor, plumeSway, ssUp(-0.18, 0.36, p.y));
          const q = TSL.vec3(p.x.sub(centerXZ.x), p.y, p.z.sub(centerXZ.y)).toVar();

          // Sleek laminar teardrop belly tapering smoothly into sharper curling buoyant flame tips
          const baseShape = safePow(u, 0.38).mul(safePow(TSL.float(1.0).sub(u), 1.24));
          const approxR = TSL.max(0.016, uBaseRadius.mul(2.34).mul(baseShape)).toVar();
          const rRaw = TSL.length(q.xz);

          // Cheap analytic empty-space skip BEFORE any 3D texture fetch!
          TSL.If(rRaw.greaterThan(approxR.mul(1.56).add(0.16)).and(dSolid.greaterThan(0.085)), () => {
            t.addAssign(ds);
            TSL.Continue();
          });

          // 2-tap multi-scale 64^3 3D curl advection & dual-scale ridged vertical flame filaments (explicit LOD 0 for WGSL!)
          const uv1 = TSL.vec3(q.x.mul(0.82), q.y.mul(0.40).sub(uAdvect.mul(0.42)), q.z.mul(0.82));
          const n1 = TSL.texture3D(volumeTex, uv1).level(0).toVar();
          const curl1 = n1.ba.mul(2.0).sub(1.0);

          const turbMask = ssUp(0.18, 0.92, u).toVar();
          const macroGain = TSL.mix(0.008, 0.185, turbMask).mul(uTurbBoost);
          const qw = q.add(TSL.vec3(curl1.x, n1.r.sub(0.5).mul(0.44), curl1.y).mul(macroGain)).toVar();

          const uv2 = TSL.vec3(
            qw.x.mul(1.95).add(0.31),
            qw.y.mul(0.94).sub(uAdvect.mul(0.78)),
            qw.z.mul(1.95).add(0.17),
          );
          const n2 = TSL.texture3D(volumeTex, uv2).level(0).toVar();
          const curl2 = n2.ba.mul(2.0).sub(1.0);

          const fineCurlMask = ssUp(0.36, 0.96, u);
          const fineGain = TSL.mix(0.0, 0.088, fineCurlMask).mul(TSL.float(0.75).add(uTurbBoost.mul(0.55)));
          const qwFine = qw.add(TSL.vec3(curl2.x, n2.r.sub(0.5).mul(0.30), curl2.y).mul(fineGain)).toVar();

          // Traveling Kelvin-Helmholtz buoyancy puffing & necking instability
          const puffWave = TSL.sin(travelPhase.add(n1.r.sub(0.5).mul(1.35)))
            .add(TSL.float(0.26).mul(TSL.sin(travelPhase.mul(2.0).add(0.75)))).toVar();
          const khPinch = TSL.float(1.0).sub(TSL.float(0.165).mul(uPuffAmp).mul(puffWave).mul(ssUp(0.24, 0.88, u)));
          const contactFlare = TSL.float(1.0).add(
            uContact.mul(ssUp(0.42, 0.76, u)).mul(ssDown(0.76, 1.0, u)).mul(0.18),
          );
          const R = TSL.max(0.016, approxR.mul(khPinch).mul(contactFlare)).toVar();

          const rnLam = TSL.length(qw.xz).div(R).toVar();
          const rn = TSL.length(qwFine.xz).div(R).toVar();

          // Zone 0: Thermal wall quenching boundary right beside cooler solid match head & charred shaft
          const quench = ssUp(0.008, 0.034, dSolid).toVar();

          // Zone 1: Curved dark hollow non-luminous pyrolysis vapor cone arching smoothly over charred head
          const coneNoise = n1.r.sub(0.5).mul(0.032).add(uSurge.mul(0.018));
          const coneRoof = TSL.float(0.200).mul(ssDown(0.0, 0.92, rnLam.mul(rnLam))).add(0.165).add(coneNoise).toVar();
          const coneBelow = ssDown(coneRoof.sub(0.085), coneRoof.add(0.065), u);
          const coneRad = ssDown(0.56, 0.88, rnLam);
          const darkCone = ssUp(0.02, 0.09, u).mul(coneBelow).mul(coneRad).toVar();

          // Zone 2: Continuous upward-tapering outer blue CH*/C2* sleeve wrapping BOTH flanks & underside cleanly
          const cupBlend = ssDown(0.02, 0.36, p.y);
          const safeR = TSL.max(R, 0.04);
          const cupRad = TSL.vec2(TSL.mix(1.0, 1.12, cupBlend), TSL.mix(1.0, 0.94, cupBlend)).mul(safeR);
          const rCup = TSL.length(qw.xz.div(cupRad)).toVar();
          const bowlBelow = TSL.min(p.y.sub(0.06).div(0.255), 0.0);
          const cupRho = TSL.length(TSL.vec2(rCup, bowlBelow));

          // Grazing limb attenuation above base keeps upward blue veil hugging silhouettes without hazing front of dark dome
          const radXZ = TSL.normalize(qw.xz.add(TSL.vec2(1e-5, 0.0)));
          const faceOn = TSL.abs(TSL.dot(radXZ, rdXZ));
          const upperLimb = TSL.mix(1.0, TSL.mix(0.28, 1.0, TSL.float(1.0).sub(faceOn)), ssUp(0.08, 0.34, p.y));

          const rimFactor = ssUp(0.65, 1.08, rCup).toVar();
          const baseWidth = TSL.mix(0.065, 0.135, ssUp(0.05, 0.45, p.y));
          const wSkirt = TSL.max(baseWidth, ds.mul(0.42).div(safeR));
          const dr = cupRho.sub(0.95).div(wSkirt);
          const blueTopY = TSL.float(0.44).add(rimFactor.mul(0.20));
          const blueSkirtHeight = ssUp(-0.22, -0.13, p.y)
            .mul(ssDown(0.06, blueTopY, p.y))
            .mul(TSL.mix(ssDown(0.08, 0.22, p.y), 1.0, rimFactor))
            .mul(upperLimb);
          const woodExitFade = ssUp(-0.46, -0.16, ps.y).toVar();
          const blueSkirt = TSL.exp(dr.mul(dr).negate())
            .mul(baseWidth.div(wSkirt))
            .mul(blueSkirtHeight)
            .mul(woodExitFade)
            .mul(TSL.mix(0.10, 1.0, solidRimMask)).toVar();

          // Subtle secondary underside wrap hugging only the smooth convex head contour (never square wood faces!)
          const wHead = TSL.max(0.018, ds.mul(0.42));
          const dHeadOnly = sdMatchHead(ps);
          const dh = dHeadOnly.sub(0.032).div(wHead);
          const underCradle = ssUp(-0.20, -0.02, ps.y).mul(ssDown(0.02, 0.14, p.y));
          const blueHeadCradle = TSL.exp(dh.mul(dh).negate())
            .mul(TSL.float(0.018).div(wHead))
            .mul(underCradle)
            .mul(woodExitFade)
            .mul(solidRimMask).toVar();

          // Zone 3 & Zone 4: Curved feather-soft luminous soot onset (zero horizontal shelf!) + silky wisps at tip
          const sootFloor = coneRoof;
          const aboveCone = ssUp(sootFloor.sub(0.065), sootFloor.add(0.165), u).toVar();

          // Gently damp high-frequency ridge spikes in the wispy upper tip (u > 0.76) to eliminate IGN stipple grain
          const tipCalm = ssUp(0.76, 0.96, u).toVar();
          const ridgeField = TSL.clamp(
            TSL.mix(n1.g.mul(0.42).add(n2.g.mul(0.68)), n1.g.mul(0.68).add(n2.g.mul(0.36)), tipCalm),
            0.0,
            1.0,
          );
          const sharpTongue = safePow(ridgeField, TSL.mix(1.42, 1.12, tipCalm)).toVar();

          const edgeNoise = n2.r.sub(0.5).mul(TSL.mix(0.24, 0.14, tipCalm))
            .add(n1.r.sub(0.5).mul(0.12))
            .mul(turbMask);
          const sootEdge = ssDown(0.54, 1.03, rn.add(edgeNoise)).toVar();

          const rawErode = n2.r.sub(0.5).mul(TSL.mix(0.20, 0.11, tipCalm))
            .add(sharpTongue.sub(0.45).mul(TSL.mix(0.26, 0.15, tipCalm)))
            .add(puffWave.mul(uPuffAmp).mul(0.055));
          const tipErode = TSL.clamp(rawErode, -0.18, 0.22);
          const tipMask = ssDown(0.56, 0.99, u.add(tipErode));
          const tongueMod = TSL.mix(
            1.0,
            TSL.float(0.54).add(sharpTongue.mul(0.92)),
            ssUp(0.30, 0.86, u).mul(TSL.float(1.0).sub(tipCalm.mul(0.35))),
          );

          const lowerFrontThin = TSL.mix(0.36, 1.0, ssUp(0.20, 0.42, u));
          const shellGain = TSL.mix(lowerFrontThin, 1.0, ssUp(0.46, 0.84, rn));
          const sigmaMain = TSL.float(6.0)
            .mul(aboveCone)
            .mul(sootEdge)
            .mul(tipMask)
            .mul(tongueMod)
            .mul(shellGain)
            .mul(quench)
            .mul(TSL.float(1.0).sub(darkCone.mul(0.88)))
            .mul(uIntensity);

          // Subtle detached fiery wisps lifting off Kelvin-Helmholtz wave crests during surges & drafts
          const khCrest = ssUp(0.05, 0.82, puffWave);
          const surgeDrive = ssUp(0.55, 1.40, uTurbBoost.add(TSL.max(0.0, uSurge).mul(0.95)));
          const wispHeight = ssUp(0.64, 0.82, u).mul(ssDown(0.85, 0.99, u));
          const wispCore = ssUp(0.48, 0.84, sharpTongue).mul(ssDown(0.28, 1.18, rn));
          const sigmaWisp = TSL.float(2.1)
            .mul(wispHeight)
            .mul(wispCore)
            .mul(TSL.float(0.25).add(khCrest.mul(0.75)))
            .mul(surgeDrive)
            .mul(quench)
            .mul(uIntensity).toVar();

          const sigmaSoot = sigmaMain.add(sigmaWisp).toVar();

          // Smoothly attenuate outer blue veil as soot builds & tint overlap toward pale translucent amber-gold
          const sootPresence = ssUp(0.04, 0.45, aboveCone.mul(sootEdge));
          const blueVeilFade = TSL.float(1.0).sub(sootPresence.mul(0.80))
            .mul(TSL.float(1.0).sub(ssUp(0.24, 0.58, p.y).mul(0.52)));
          const bSkirtScaled = blueSkirt.mul(4.5);
          const bHeadScaled = blueHeadCradle.mul(2.1);
          const blueShell = TSL.max(bSkirtScaled, bHeadScaled).add(TSL.min(bSkirtScaled, bHeadScaled).mul(0.16));
          const blueDens = blueShell.mul(blueVeilFade).mul(quench).mul(uIntensity).toVar();
          const cyanShift = ssUp(0.02, 0.22, p.y).mul(ssUp(0.75, 1.0, rCup));
          const warmBridge = ssUp(0.10, 0.40, p.y);
          const blueBaseCol = TSL.mix(TSL.vec3(0.002, 0.088, 1.38), TSL.vec3(0.015, 0.44, 1.28), cyanShift);
          const blueCol = TSL.mix(blueBaseCol, TSL.vec3(0.85, 0.62, 0.22), warmBridge.mul(0.72));

          // Physically plausible continuous Planckian blackbody temperature field
          const coreHeatVert = ssUp(sootFloor.sub(0.05), sootFloor.add(0.24), u).mul(ssDown(0.56, 0.90, u)).toVar();
          const coreHeatRad = ssDown(0.04, 0.92, rn);
          const wispFrac = sigmaWisp.div(TSL.max(sigmaSoot, 0.01));
          const temp = TSL.clamp(
            coreHeatVert.mul(0.54)
              .add(coreHeatRad.mul(coreHeatVert).mul(0.48))
              .add(sharpTongue.sub(0.5).mul(0.13).mul(ssUp(0.30, 0.84, u)).mul(TSL.float(1.0).sub(tipCalm.mul(0.45))))
              .add(n2.r.sub(0.5).mul(TSL.mix(0.12, 0.06, tipCalm)))
              .add(uSurge.mul(0.10))
              .sub(wispFrac.mul(0.28)),
            0.0,
            1.0,
          ).toVar();

          // Overlapping Hill-ACES-calibrated Planckian soot radiance (continuous golden-amber gradient, zero banding)
          const b0 = TSL.mix(c1050, c1450, ssUp(0.0, 0.42, temp));
          const b1 = TSL.mix(b0, c1720, ssUp(0.28, 0.76, temp));
          const B_soot = TSL.mix(b1, c1950, ssUp(0.58, 1.0, temp));

          // Beer-Lambert optical thickness & cooler outer soot self-absorption
          const sootExtFactor = TSL.mix(1.30, 1.0, temp);
          const sigmaSootExt = sigmaSoot.mul(sootExtFactor);
          const sigmaDark = TSL.float(1.85).mul(darkCone).mul(quench).mul(uIntensity);
          const sigmaBlueExt = blueDens.mul(0.14);

          const sigmaT = sigmaSootExt.add(sigmaDark).add(sigmaBlueExt).toVar();
          const stepT = TSL.exp(sigmaT.mul(ds).negate()).toVar();
          const integ = TSL.select(
            sigmaT.greaterThan(1e-4),
            TSL.float(1.0).sub(stepT).div(TSL.max(sigmaT, 1e-4)),
            ds,
          );

          const jEmit = sigmaSoot.mul(B_soot)
            .add(sigmaDark.mul(TSL.vec3(0.012, 0.005, 0.004)))
            .add(blueDens.mul(blueCol));

          L_lin.addAssign(T.mul(jEmit).mul(integ));
          T.mulAssign(stepT);
          TSL.If(T.lessThan(0.012), () => {
            TSL.Break();
          });
        });
      });

      t.addAssign(ds);
    });

    // O(1) occluder-aware delicate warm heat-glow scatter halo + rim-only lower sapphire kiss
    const spineA = TSL.vec3(uHeadApexXZ.x.mul(0.35), 0.34, uHeadApexXZ.y.mul(0.35));
    const spineB = TSL.vec3(
      uBend.x.mul(0.48).add(uDraft.x.mul(0.25)),
      H.mul(0.62),
      uBend.y.mul(0.48).add(uDraft.y.mul(0.25)),
    );
    const seg = raySegmentDist2(ro, rd, spineA, spineB);
    const dAxis2 = seg.x;
    const haloVis = ssUp(seg.y.sub(0.16), seg.y.add(0.06), tMax).mul(TSL.mix(0.10, 1.0, solidRimMask));
    const edgeFade = ssDown(0.05, 0.36, dAxis2);
    const halo = TSL.exp(dAxis2.mul(-18.0)).mul(0.16)
      .add(TSL.exp(dAxis2.mul(-6.8)).mul(0.055))
      .mul(edgeFade)
      .mul(haloVis);
    L_lin.addAssign(T.mul(TSL.vec3(0.92, 0.30, 0.03)).mul(halo).mul(uIntensity).mul(uHaloPulse));

    const basePt = TSL.vec3(uHeadApexXZ.x.mul(0.25), -0.02, uHeadApexXZ.y.mul(0.25));
    const baseSeg = raySegmentDist2(ro, rd, basePt, basePt.add(TSL.vec3(0.0, 0.12, 0.0)));
    const baseVis = ssUp(baseSeg.y.sub(0.10), baseSeg.y.add(0.04), tMax).mul(solidRimMask);
    const baseHalo = TSL.exp(baseSeg.x.mul(-38.0)).mul(ssDown(0.02, 0.14, baseSeg.x)).mul(baseVis).mul(0.045);
    L_lin.addAssign(T.mul(TSL.vec3(0.01, 0.14, 0.85)).mul(baseHalo).mul(uIntensity).mul(uHaloPulse));

    const outAlpha = TSL.clamp(TSL.float(1.0).sub(T), 0.0, 1.0).toVar();
    TSL.If(outAlpha.lessThan(0.002).and(TSL.dot(L_lin, L_lin).lessThan(1e-5)), () => {
      TSL.Discard();
    });

    // When rendering into RGBA8 offscreen RT (uOffscreenEncode > 0.5), apply inline Hill ACESFilmic + IEC sRGB;
    // when rendering into WebGPURenderer's linear HDR HalfFloat RT (uOffscreenEncode == 0), output pure linear HDR
    // so WebGPURenderer applies ACESFilmic + sRGB ONCE across scene + composited flame!
    const outCol = TSL.select(uOffscreenEncode.greaterThan(0.5), encodeAcesSrgb(L_lin, uExposure), L_lin);
    return TSL.vec4(outCol, outAlpha);
  })();

  material.uniforms = uniforms;
  return material;
}

/**
 * Pooled Procedural Velocity-Aligned Blackbody Micro-Streak Crackle Sparks (Portable WebGPU/WebGL2 TSL).
 * Camera-facing quads stretched along true 3D projected velocity in world space via `positionNode`
 * (dual-NDC-depth safe!) with Planckian blackbody cooling & thermal scintillation.
 */
function createCrackleSparkMaterial() {
  const uViewportH = TSL.uniform(800);
  const uTime = TSL.uniform(0);

  const aVel = TSL.attribute('aVel', 'vec3');
  const aLife = TSL.attribute('aLife', 'float');
  const aSize = TSL.attribute('aSize', 'float');
  const aSeed = TSL.attribute('aSeed', 'float');
  const aCorner = TSL.attribute('aCorner', 'vec2');

  const vQuad = TSL.varyingProperty('vec2', 'vSparkQuad');
  const vLife = TSL.varyingProperty('float', 'vSparkLife');
  const vSeed = TSL.varyingProperty('float', 'vSparkSeed');
  const vStretch = TSL.varyingProperty('float', 'vSparkStretch');

  const safePow = (base, exp) => TSL.pow(TSL.max(base, 1e-5), exp);

  const sparkBlackbody = TSL.Fn(([t]) => {
    const c900 = TSL.vec3(0.95, 0.075, 0.004);
    const c1450 = TSL.vec3(2.25, 0.48, 0.025);
    const c2150 = TSL.vec3(3.55, 1.72, 0.24);
    const c3100 = TSL.vec3(4.80, 3.85, 2.15);
    const c0 = TSL.mix(c900, c1450, TSL.smoothstep(0.0, 0.34, t));
    const c1 = TSL.mix(c0, c2150, TSL.smoothstep(0.30, 0.68, t));
    return TSL.mix(c1, c3100, TSL.smoothstep(0.64, 1.0, t));
  });

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
    blending: THREE.AdditiveBlending,
  });

  // Compute world-space velocity-aligned ribbon quad vertices in positionNode (sparkPoints sits on scene root)
  material.positionNode = TSL.Fn(() => {
    vQuad.assign(aCorner);
    vLife.assign(aLife);
    vSeed.assign(aSeed);
    vStretch.assign(0.0);

    const outPos = TSL.positionGeometry.toVar();
    TSL.If(aLife.greaterThan(0.002), () => {
      const worldPos = TSL.positionGeometry;
      const toCamVec = TSL.cameraPosition.sub(worldPos);
      const camDist = TSL.max(TSL.length(toCamVec), 0.15);
      const toCam = toCamVec.div(camDist);

      // Portable camera basis extracted via cameraWorldMatrix (zero matrix element indexing ambiguity in WGSL!)
      const camRight = TSL.normalize(TSL.cameraWorldMatrix.mul(TSL.vec4(1.0, 0.0, 0.0, 0.0)).xyz.add(TSL.vec3(1e-5, 0.0, 0.0)));
      const camUp = TSL.normalize(TSL.cameraWorldMatrix.mul(TSL.vec4(0.0, 1.0, 0.0, 0.0)).xyz.add(TSL.vec3(0.0, 1e-5, 0.0)));

      const vPerp = aVel.sub(toCam.mul(TSL.dot(aVel, toCam)));
      const vPerpSpeed = TSL.length(vPerp);
      const streakDir = TSL.select(vPerpSpeed.greaterThan(1e-4), vPerp.div(TSL.max(vPerpSpeed, 1e-4)), camUp);
      const sideRaw = TSL.cross(toCam, streakDir);
      const sideLen = TSL.length(sideRaw);
      const sideDir = TSL.select(sideLen.greaterThan(1e-4), sideRaw.div(TSL.max(sideLen, 1e-4)), camRight);

      const projY = TSL.cameraProjectionMatrix.mul(TSL.vec4(0.0, 1.0, 0.0, 0.0)).y;
      const projScale = TSL.max(TSL.abs(projY), 0.5);
      const pxWorld = camDist.mul(2.0).div(TSL.max(uViewportH.mul(projScale), 1.0));
      const lifeThin = TSL.mix(0.45, 1.0, TSL.sqrt(TSL.clamp(aLife, 0.0, 1.0)));
      const halfW = TSL.max(aSize.mul(0.28).mul(lifeThin), pxWorld.mul(1.45));

      const shutterSec = TSL.mix(0.026, 0.052, TSL.fract(aSeed.mul(7.31)));
      const halfLen = TSL.max(halfW.mul(1.25), TSL.min(vPerpSpeed.mul(shutterSec).mul(0.5), 0.26));
      vStretch.assign(TSL.clamp(halfLen.div(TSL.max(halfW, 1e-5)).sub(1.0), 0.0, 10.0));

      const centerPos = worldPos.sub(streakDir.mul(halfLen.mul(0.52)));
      outPos.assign(centerPos.add(streakDir.mul(aCorner.x.mul(halfLen))).add(sideDir.mul(aCorner.y.mul(halfW))));
    });
    return outPos;
  })();

  // Single-evaluation vec4 colorNode + opacityNode=1.0 emits exact (col * energy, alpha) for AdditiveBlending
  material.colorNode = TSL.Fn(() => {
    TSL.If(vLife.lessThanEqual(0.002), () => {
      TSL.Discard();
    });

    const u = vQuad.x;
    const v = vQuad.y;
    const headPos = TSL.mix(0.0, 0.50, TSL.clamp(vStretch.mul(0.35), 0.0, 1.0));
    const isHeadSide = u.greaterThanEqual(headPos);
    const alongNorm = TSL.select(
      isHeadSide,
      u.sub(headPos).div(TSL.max(TSL.float(1.0).sub(headPos), 0.05)),
      headPos.sub(u).div(TSL.max(headPos.add(1.0), 0.05)),
    ).toVar();

    const widthProfile = TSL.select(
      isHeadSide,
      TSL.sqrt(TSL.max(1e-4, TSL.float(1.0).sub(alongNorm.mul(alongNorm)))),
      TSL.mix(1.0, 0.16, safePow(alongNorm, 0.78)),
    );

    const radial = TSL.abs(v).div(TSL.max(widthProfile, 0.04)).toVar();
    TSL.If(alongNorm.greaterThan(1.0).or(radial.greaterThan(1.35)), () => {
      TSL.Discard();
    });

    const axialFade = TSL.select(
      isHeadSide,
      TSL.exp(alongNorm.mul(alongNorm).mul(-4.2)),
      safePow(TSL.float(1.0).sub(alongNorm), 1.45),
    );
    const r2 = radial.mul(radial);
    const core = TSL.exp(r2.mul(-7.8)).mul(axialFade);
    const halo = TSL.exp(r2.mul(-2.1)).mul(axialFade).mul(0.34);

    const freq = TSL.float(26.0).add(TSL.fract(vSeed.mul(13.7)).mul(28.0));
    const twinkle = TSL.float(0.76).add(
      TSL.float(0.24)
        .mul(TSL.sin(uTime.mul(freq).add(vSeed.mul(57.0))))
        .mul(TSL.sin(uTime.mul(freq).mul(1.618).add(vSeed.mul(23.0)))),
    );

    const tailCool = TSL.select(isHeadSide, TSL.float(1.0), TSL.mix(1.0, 0.32, alongNorm));
    const temp = TSL.clamp(vLife.mul(0.88).add(TSL.fract(vSeed.mul(3.17)).mul(0.16)).mul(tailCool), 0.0, 1.0);
    const col = sparkBlackbody(temp);

    const energy = core.mul(1.45).add(halo).mul(TSL.smoothstep(0.0, 0.18, vLife)).mul(twinkle).toVar();
    TSL.If(energy.lessThan(0.002), () => {
      TSL.Discard();
    });

    return TSL.vec4(col.mul(energy), TSL.clamp(energy, 0.0, 1.0));
  })();
  material.opacityNode = TSL.float(1.0);

  material.uniforms = {
    uViewportH,
    uTime,
  };
  return material;
}

/**
 * MatchLighterSystem — Pre-Lit Draggable Wooden Matchstick + Option C Photorealistic Single-Pass Volumetric Flame
 * + Ornstein-Uhlenbeck Chaotic Puffing Dynamics + Spatial Proximity Ignition State Machine.
 */
export class MatchLighterSystem {
  constructor(scene, options = {}) {
    this.scene = scene;
    this.opts = { ...DEFAULT_OPTIONS, ...options };
    this.random = createRng(this.opts.seed);

    // State machine: starts UNLIT with wooden matchstick PRE-LIT & ready to drag freely in 3D!
    this.state = IGNITION_STATE.UNLIT;
    this.isHolding = false;
    this.isDragging = false;
    this.withdraw = 0;
    this.flameIntensity = 1;
    this.scorchProgress = 0;
    this.ignitionProgress = 0;
    this.flameHeat = 0;
    this.contactFactor = 0;
    this.elapsed = 0;
    this.crackleTimer = 0.35;

    // Ornstein-Uhlenbeck Chaotic Puffing / Surge / Draft State Machine (10-14 Hz buoyancy instability)
    this.regimeTimer = 0.65;
    this.targetHeightMult = 1.0;
    this.heightMult = 1.0;
    this.targetTurb = 0.85;
    this.turbState = 0.85;
    this.targetSurge = 0.0;
    this.surgeState = 0.0;
    this.targetPuffAmp = 0.55;
    this.puffAmp = 0.55;
    this.freqOU = 0.0;
    this.puffPhase = 0.0;
    this.advect = 0.0;
    this.draftX = 0.0;
    this.draftZ = 0.0;
    this.targetDraftX = 0.0;
    this.targetDraftZ = 0.0;

    // 2nd-order damped spring for responsive wind & hand-drag inertia whip
    this.bendPos = new THREE.Vector2(0, 0);
    this.bendVel = new THREE.Vector2(0, 0);

    // Shared procedural textures (baked once at startup)
    this.flameAtlas = createFlameVolumeTexture(64);
    const woodTex = createWoodSplintTextures();
    this.woodTexture = woodTex.albedoMap;
    this.woodEmissiveTexture = woodTex.emissiveMap;
    this.woodBumpTexture = woodTex.bumpMap;
    const headTex = createMatchHeadTextures();
    this.headTexture = headTex.albedoMap;
    this.headEmissiveTexture = headTex.emissiveMap;
    this.headBumpTexture = headTex.bumpMap;

    // Root group (positioned in world space)
    this.group = new THREE.Group();
    this.group.name = 'MatchLighterGroup';
    this.group.visible = true;

    // 1. Procedural Wooden Matchstick Assembly (origin = center of charred match head!)
    this.stickGroup = new THREE.Group();
    this.stickGroup.name = 'WoodenMatchstick';
    this.group.add(this.stickGroup);

    const stickLen = 3.3;
    const stickGeo = new THREE.BoxGeometry(0.155, stickLen, 0.155, 2, 16, 2);
    // Recess top face cleanly inside the bulbous match head and taper upper charred collar
    // so no square wood corner ever pokes through the bottom edge of the match head!
    stickGeo.translate(0, -stickLen * 0.5 - 0.08, 0);
    const stickPosAttr = stickGeo.attributes.position;
    const stickUvAttr = stickGeo.attributes.uv;
    if (stickPosAttr) {
      for (let i = 0; i < stickPosAttr.count; i++) {
        const sx = stickPosAttr.getX(i);
        const sy = stickPosAttr.getY(i);
        const sz = stickPosAttr.getZ(i);
        const pinch = 1.0 - 0.24 * smoothstep(-0.34, -0.08, sy);
        if (pinch < 0.999) {
          stickPosAttr.setXYZ(i, sx * pinch, sy, sz * pinch);
        }
        // Remap BoxGeometry cap UVs from height so +Y top cap is pure charred collar (v=1)
        // and -Y bottom tail cap is clean pale wood (v=0) instead of spanning 0..1 across caps!
        if (stickUvAttr) {
          const vHeight = clamp01((sy - (-stickLen - 0.08)) / stickLen);
          if (stickUvAttr.setY) stickUvAttr.setY(i, vHeight);
          else if (stickUvAttr.array) stickUvAttr.array[i * 2 + 1] = vHeight;
        }
      }
      stickGeo.computeVertexNormals();
    }
    this.stickMat = new THREE.MeshStandardMaterial({
      map: this.woodTexture,
      emissiveMap: this.woodEmissiveTexture,
      bumpMap: this.woodBumpTexture,
      bumpScale: 0.014,
      emissive: new THREE.Color(0xff5e12),
      emissiveIntensity: 0.52,
      roughness: 0.91,
      metalness: 0.0,
    });
    this.stickMesh = new THREE.Mesh(stickGeo, this.stickMat);
    this.stickMesh.name = 'MatchWoodShaft';
    this.stickMesh.castShadow = true;
    this.stickMesh.renderOrder = 0;
    this.stickGroup.add(this.stickMesh);

    // Blistered charred sulfur-carbon match head with porous slag bump & glowing micro-ember fissures
    const headGeo = buildMatchHeadGeometry();
    this.headMat = new THREE.MeshStandardMaterial({
      map: this.headTexture,
      emissiveMap: this.headEmissiveTexture,
      bumpMap: this.headBumpTexture,
      bumpScale: 0.022,
      color: new THREE.Color(0xffffff),
      emissive: new THREE.Color(0xff7216),
      emissiveIntensity: 0.65,
      roughness: 0.96,
      metalness: 0.0,
    });
    this.headMesh = new THREE.Mesh(headGeo, this.headMat);
    this.headMesh.name = 'MatchSulfurHead';
    this.headMesh.position.set(0, 0.02, 0);
    this.headMesh.castShadow = true;
    this.headMesh.renderOrder = 0;
    this.stickGroup.add(this.headMesh);

    // Angle wooden stick ergonomically above tabletop & ashtray rim while volumetric flame rises vertically
    this.stickGroup.rotation.z = 1.32;
    this.stickGroup.rotation.x = 0.12;

    // Invisible forgiving grab hitboxes covering BOTH the wooden stick AND the upright flame itself!
    this.grabGeo = new THREE.CylinderGeometry(0.52, 0.42, 3.8, 12);
    this.grabGeo.translate(0, -1.55, 0);
    this.grabMat = new THREE.MeshBasicMaterial({ visible: false });
    this.grabHitbox = new THREE.Mesh(this.grabGeo, this.grabMat);
    this.grabHitbox.name = 'MatchStickGrabHitbox';
    this.stickGroup.add(this.grabHitbox);

    this.flameGrabGeo = new THREE.CylinderGeometry(0.62, 0.72, this.opts.flameHeight * 1.15, 12);
    this.flameGrabGeo.translate(0, this.opts.flameHeight * 0.52, 0);
    this.flameGrabHitbox = new THREE.Mesh(this.flameGrabGeo, this.grabMat);
    this.flameGrabHitbox.name = 'MatchFlameGrabHitbox';

    this.dragTargets = [this.flameGrabHitbox, this.grabHitbox, this.stickMesh, this.headMesh];

    // 2. Option C Single-Pass Volumetric Flame Assembly (metric 1:1 scale, stays upright in world Y)
    this.flameRoot = new THREE.Group();
    this.flameRoot.name = 'MatchFlameRoot';
    this.flameRoot.position.set(0, 0, 0);
    this.flameRoot.add(this.flameGrabHitbox);
    this.group.add(this.flameRoot);

    this.coreGeo = buildMetricVolumeProxy();
    this.coreMat = createPhotorealisticFlameMaterial(this.flameAtlas);
    this.coreMesh = new THREE.Mesh(this.coreGeo, this.coreMat);
    this.coreMesh.name = 'FlameVolumetricBody';
    this.coreMesh.renderOrder = 2;
    this.coreMesh.frustumCulled = false;
    this.flameRoot.add(this.coreMesh);

    // Half-resolution offscreen render-target cache for volumetric flame (~2.4x fill-rate reduction at overview,
    // dynamically upscaling up to 1.0 at deep macro zoom camDist < 4.5 for razor-sharp close-ups!)
    this.qualityTier = options.qualityTier === 'software' ? 'software' : 'high';
    this.halfResScale = options.halfResScale ?? 0.65;
    this._activeResScale = this.halfResScale;
    this._lastCamDist = 14.0;
    this.flameRT = null;
    this.flameRTWidth = 0;
    this.flameRTHeight = 0;
    this._flameRTIsLinearHDR = false;
    this.volumeScene = THREE.Scene ? new THREE.Scene() : null;
    if (this.volumeScene) this.volumeScene.matrixWorldAutoUpdate = false;
    this.compositeScene = THREE.Scene ? new THREE.Scene() : null;
    this.compositeCamera = THREE.OrthographicCamera ? new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1) : null;
    this.compositeGeo = new THREE.PlaneGeometry(2, 2);
    this.compositeMat = createFlameCompositeMaterial();
    this.compositeMesh = new THREE.Mesh(this.compositeGeo, this.compositeMat);
    this.compositeMesh.frustumCulled = false;
    this.compositeScene?.add(this.compositeMesh);
    this._usingHalfRes = false;
    this._prevClearCol = THREE.Color ? new THREE.Color() : null;
    this._rtSizeScratch = new THREE.Vector2();

    // 3. Pooled procedural velocity-aligned blackbody micro-streak crackle sparks (world space, zero allocs)
    const maxS = this.opts.maxFlintSparks;
    this.sparkPos = new Float32Array(maxS * 3);
    this.sparkVel = new Float32Array(maxS * 3);
    this.sparkAge = new Float32Array(maxS);
    this.sparkMax = new Float32Array(maxS);
    this.sparkLife = new Float32Array(maxS);
    this.sparkSize = new Float32Array(maxS);
    this.sparkSeed = new Float32Array(maxS);
    this.sparkActive = new Uint8Array(maxS);

    const vertCount = maxS * 4;
    this.sparkVertPos = new Float32Array(vertCount * 3);
    this.sparkVertVel = new Float32Array(vertCount * 3);
    this.sparkVertLife = new Float32Array(vertCount);
    this.sparkVertSize = new Float32Array(vertCount);
    this.sparkVertSeed = new Float32Array(vertCount);
    const sparkCorners = new Float32Array(vertCount * 2);
    const sparkIndices = new Uint16Array(maxS * 6);
    for (let i = 0; i < maxS; i++) {
      const cOff = i * 8;
      sparkCorners[cOff] = -1;     sparkCorners[cOff + 1] = -1;
      sparkCorners[cOff + 2] = 1;  sparkCorners[cOff + 3] = -1;
      sparkCorners[cOff + 4] = 1;  sparkCorners[cOff + 5] = 1;
      sparkCorners[cOff + 6] = -1; sparkCorners[cOff + 7] = 1;

      const vBase = i * 4;
      const iOff = i * 6;
      sparkIndices[iOff] = vBase;
      sparkIndices[iOff + 1] = vBase + 1;
      sparkIndices[iOff + 2] = vBase + 2;
      sparkIndices[iOff + 3] = vBase;
      sparkIndices[iOff + 4] = vBase + 2;
      sparkIndices[iOff + 5] = vBase + 3;
    }

    this.sparkGeo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.sparkVertPos, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const velAttr = new THREE.BufferAttribute(this.sparkVertVel, 3);
    velAttr.setUsage(THREE.DynamicDrawUsage);
    const lifeAttr = new THREE.BufferAttribute(this.sparkVertLife, 1);
    lifeAttr.setUsage(THREE.DynamicDrawUsage);
    const sizeAttr = new THREE.BufferAttribute(this.sparkVertSize, 1);
    sizeAttr.setUsage(THREE.DynamicDrawUsage);
    const seedAttr = new THREE.BufferAttribute(this.sparkVertSeed, 1);
    seedAttr.setUsage(THREE.DynamicDrawUsage);
    this.sparkGeo.setAttribute('position', posAttr);
    this.sparkGeo.setAttribute('aVel', velAttr);
    this.sparkGeo.setAttribute('aLife', lifeAttr);
    this.sparkGeo.setAttribute('aSize', sizeAttr);
    this.sparkGeo.setAttribute('aSeed', seedAttr);
    this.sparkGeo.setAttribute('aCorner', new THREE.BufferAttribute(sparkCorners, 2));
    this.sparkGeo.setIndex(new THREE.BufferAttribute(sparkIndices, 1));

    this.sparkMat = createCrackleSparkMaterial();
    this.sparkPoints = new THREE.Mesh(this.sparkGeo, this.sparkMat);
    this.sparkPoints.name = 'MatchCrackleSparks';
    this.sparkPoints.renderOrder = 3;
    this.sparkPoints.frustumCulled = false;
    this.sparkPoints.onBeforeRender = (renderer) => {
      if (renderer?.getDrawingBufferSize) {
        renderer.getDrawingBufferSize(this._tmpSize);
        this.sparkMat.uniforms.uViewportH.value = Math.max(1, this._tmpSize.y);
      }
    };

    // Dynamic match PointLight mounted directly on scene (NOT inside this.group!) so hiding the match
    // never drops NUM_POINT_LIGHTS and never triggers a synchronous shader recompile freeze frame!
    this.flameLight = new THREE.PointLight(0xff9232, 0, 7.5, 1.8);
    this.flameLight.name = 'MatchFlameLight';
    this.flameLight.castShadow = false;

    this.scene.add(this.group);
    this.scene.add(this.sparkPoints);
    this.scene.add(this.flameLight);

    // Scratch math objects (zero per-frame allocations)
    this._restOffset = new THREE.Vector3(2.85, -1.05, 0.35);
    this._restWorldPos = new THREE.Vector3(2.85, -1.05, 0.35);
    this._litTargetPos = this._restWorldPos.clone();
    this._userOffset = this._restOffset.clone();
    this._stowedPos = new THREE.Vector3();
    this._contactPos = new THREE.Vector3();
    this._currentPos = new THREE.Vector3();
    this._prevPos = new THREE.Vector3();
    this._velMatch = new THREE.Vector3();
    this._flameHotPos = new THREE.Vector3();
    this._flameBasePos = new THREE.Vector3();
    this._flameTopPos = new THREE.Vector3();
    this._flameDir = new THREE.Vector3(0, -1, 0);
    this._lastTipPos = new THREE.Vector3();
    this._lastCigA = new THREE.Vector3();
    this._lastCigB = new THREE.Vector3();
    this._lastCigR = 0;
    this._lastCigCapsule = { a: this._lastCigA, b: this._lastCigB, radius: 0 };
    this._colScratch = new THREE.Vector3();
    this._segScratch = { dx: 0, dy: 0, dz: 0, dist: 0, s: 0, t: 0 };
    this._tmpSize = new THREE.Vector2();
    this._tmpVecA = new THREE.Vector3();
    this._tmpVecB = new THREE.Vector3();
    this._tmpCamLocal = new THREE.Vector3();
    this._tmpInvStick = new THREE.Matrix4();
    this._lightOut = { position: new THREE.Vector3(), intensity: 0 };
    this._hasPrevPos = false;

    this._currentPos.copy(this._restWorldPos);
    this._flameBasePos.copy(this._currentPos);
    this._flameTopPos.set(this._currentPos.x, this._currentPos.y + this.opts.flameHeight, this._currentPos.z);
    this.group.position.copy(this._currentPos);
    this.flameLight.position.set(
      this._currentPos.x,
      this._currentPos.y + this.opts.flameHeight * 0.44,
      this._currentPos.z + 0.12,
    );
  }

  /**
   * Resolve physical anti-penetration clearance for candidate match head world position against:
   * 1) walnut tabletop (y >= -2.52 for both match head and wooden shaft tail),
   * 2) stoneware ceramic ashtray solid rim/bowl,
   * 3) full cigarette barrel capsule vs entire tilted matchstick segment [head, tail].
   * Zero allocations; mutates and returns `candidatePos`.
   */
  resolveCollision(candidatePos, cigCapsule = null) {
    if (!candidatePos) return candidatePos;
    const activeCig =
      cigCapsule && cigCapsule.a && cigCapsule.b && cigCapsule.radius > 0
        ? cigCapsule
        : this._lastCigR > 0
          ? this._lastCigCapsule
          : null;

    // Current wooden shaft offset vector from match head to tail (length 3.35 along stick local -Y)
    const rotZ = this.stickGroup?.rotation?.z ?? 1.32;
    const rotX = this.stickGroup?.rotation?.x ?? 0.12;
    const cz = Math.cos(rotZ);
    const sz = Math.sin(rotZ);
    const cx = Math.cos(rotX);
    const sx = Math.sin(rotX);
    const stickLen = 3.35;
    const sdx = stickLen * sz;
    const sdy = -stickLen * cz * cx;
    const sdz = -stickLen * cz * sx;

    let x = candidatePos.x;
    let y = candidatePos.y;
    let z = candidatePos.z;
    const minHeadY = -2.52 - Math.min(0, sdy);
    const trayX = ASHTRAY_BOUNDS.centerX;
    const trayZ = ASHTRAY_BOUNDS.centerZ;
    const trayOuter = ASHTRAY_BOUNDS.outerRadius + 0.13;
    const trayTopY = ASHTRAY_BOUNDS.rimY + 0.14;

    for (let pass = 0; pass < 2; pass++) {
      // 1. Keep both match head and stick tail cleanly above walnut tabletop (y >= -2.52)
      if (y < minHeadY) y = minHeadY;

      // 2. Keep match head outside/above stoneware ashtray solid wall & bowl
      const hdx = x - trayX;
      const hdz = z - trayZ;
      const hr = Math.hypot(hdx, hdz);
      if (hr < trayOuter && y < trayTopY) {
        const liftDelta = trayTopY - y;
        const outDelta = trayOuter - hr;
        if (liftDelta <= outDelta * 0.85 || hr < 2.8) {
          y = trayTopY;
        } else {
          const inv = 1 / Math.max(hr, 1e-4);
          x = trayX + hdx * inv * trayOuter;
          z = trayZ + hdz * inv * trayOuter;
        }
      }

      // 3. Exact segment-vs-segment separation between entire tilted matchstick [head, tail] & cigarette barrel
      if (activeCig) {
        const minClear = activeCig.radius + 0.19;
        const seg = closestSegSeg(
          x, y, z,
          x + sdx, y + sdy, z + sdz,
          activeCig.a.x, activeCig.a.y, activeCig.a.z,
          activeCig.b.x, activeCig.b.y, activeCig.b.z,
          this._segScratch,
        );
        if (seg.dist < minClear) {
          let nx;
          let ny;
          let nz;
          if (seg.dist > 0.06) {
            nx = seg.dx / seg.dist;
            ny = seg.dy / seg.dist;
            nz = seg.dz / seg.dist;
          } else {
            // Near-centerline intersection: slide smoothly downward & forward (+Z) rather than snapping unpredictably
            const biasY = y > activeCig.a.y + 0.12 ? 0.35 : -0.78;
            const biasZ = z < activeCig.a.z - 0.10 ? -0.62 : 0.62;
            const invB = 1 / Math.hypot(biasY, biasZ);
            nx = 0;
            ny = biasY * invB;
            nz = biasZ * invB;
          }
          const push = minClear - seg.dist + 0.004;
          x += nx * push;
          y += ny * push;
          z += nz * push;
        }
      }
    }

    if (y < minHeadY) y = minHeadY;
    candidatePos.set(x, y, z);
    return candidatePos;
  }

  /**
   * Copy world-space flame base (match head) and live flame apex (with bend & height) for external thermal VFX (e.g. CigaretteScorchSystem).
   */
  getFlameSegmentWorld(outBase = null, outTop = null) {
    if (outBase) outBase.copy(this._flameBasePos);
    if (outTop) outTop.copy(this._flameTopPos);
    return { base: this._flameBasePos, top: this._flameTopPos };
  }

  /**
   * Adjust quality tier ('software' caps raymarch steps at 18 and RT scale at 0.65 for smooth SwiftShader/CPU fallback;
   * 'high' enables full adaptive 18..36 steps and 0.65..1.0 macro resolution scaling).
   */
  setQualityTier(tier) {
    this.qualityTier = tier === 'software' ? 'software' : 'high';
    if (this.qualityTier === 'software') {
      this._activeResScale = Math.min(this._activeResScale, 0.65);
      if (this.coreMat?.uniforms?.uSteps) {
        this.coreMat.uniforms.uSteps.value = Math.min(this.coreMat.uniforms.uSteps.value, 18);
      }
    }
  }

  /**
   * Stochastic regime transition between calm laminar stretches, strong buoyant surges, and brief draft dips.
   */
  pickNextCombustionRegime() {
    const r = this.random();
    if (r < 0.44) {
      // Calm laminar breathing stretch
      this.regimeTimer = 0.55 + this.random() * 1.15;
      this.targetHeightMult = 0.94 + this.random() * 0.12;
      this.targetTurb = 0.58 + this.random() * 0.30;
      this.targetSurge = -0.04 + this.random() * 0.14;
      this.targetPuffAmp = 0.35 + this.random() * 0.30;
      this.targetDraftX = (this.random() - 0.5) * 0.10;
      this.targetDraftZ = (this.random() - 0.5) * 0.10;
    } else if (r < 0.78) {
      // Energetic surge / flare-up (flame stretches taller, glows warmer, stronger Kelvin-Helmholtz waves)
      this.regimeTimer = 0.28 + this.random() * 0.48;
      this.targetHeightMult = 1.08 + this.random() * 0.18;
      this.targetTurb = 1.05 + this.random() * 0.50;
      this.targetSurge = 0.18 + this.random() * 0.32;
      this.targetPuffAmp = 0.78 + this.random() * 0.45;
      this.targetDraftX = (this.random() - 0.5) * 0.22;
      this.targetDraftZ = (this.random() - 0.5) * 0.22;
    } else {
      // Brief draft dip (flame ducks & leans sideways before rebounding!)
      this.regimeTimer = 0.22 + this.random() * 0.38;
      this.targetHeightMult = 0.78 + this.random() * 0.14;
      this.targetTurb = 0.90 + this.random() * 0.45;
      this.targetSurge = -0.28 + this.random() * 0.16;
      this.targetPuffAmp = 0.65 + this.random() * 0.35;
      const ang = this.random() * Math.PI * 2;
      const mag = 0.14 + this.random() * 0.16;
      this.targetDraftX = Math.cos(ang) * mag;
      this.targetDraftZ = Math.sin(ang) * mag;
    }
  }

  setHolding(active) {
    if (this.state === IGNITION_STATE.LIT) {
      this.isHolding = false;
      return;
    }
    const next = Boolean(active);
    if (next && !this.isHolding) {
      this.crackleTimer = 0.04;
    }
    this.isHolding = next;
  }

  setDragging(active) {
    this.isDragging = Boolean(active);
    if (this.isDragging) {
      this.isHolding = false;
    }
  }

  setWorldPosition(worldPos, cigCapsule = null) {
    if (
      !worldPos ||
      !Number.isFinite(worldPos.x) ||
      !Number.isFinite(worldPos.y) ||
      !Number.isFinite(worldPos.z)
    ) {
      return;
    }
    this._colScratch.set(worldPos.x, worldPos.y, worldPos.z);
    if (cigCapsule && cigCapsule.a && cigCapsule.b && cigCapsule.radius > 0) {
      this._lastCigA.copy(cigCapsule.a);
      this._lastCigB.copy(cigCapsule.b);
      this._lastCigR = cigCapsule.radius;
      this._lastCigCapsule.radius = cigCapsule.radius;
    }
    this.resolveCollision(this._colScratch, cigCapsule);

    const maxR = this.opts.maxDragRadius;
    if (this.state === IGNITION_STATE.LIT) {
      const dist = Math.hypot(this._colScratch.x, this._colScratch.y, this._colScratch.z);
      const scale = dist > maxR ? maxR / dist : 1;
      this._litTargetPos.set(this._colScratch.x * scale, this._colScratch.y * scale, this._colScratch.z * scale);
      return;
    }
    const ox = this._colScratch.x - this._lastTipPos.x;
    const oy = this._colScratch.y - this._lastTipPos.y;
    const oz = this._colScratch.z - this._lastTipPos.z;
    const dist = Math.hypot(ox, oy, oz);
    const scale = dist > maxR ? maxR / dist : 1;
    this._userOffset.set(ox * scale, oy * scale, oz * scale);
  }

  reset() {
    this.state = IGNITION_STATE.UNLIT;
    this.isHolding = false;
    this.isDragging = false;
    this.withdraw = 0;
    this.flameIntensity = 1;
    this.scorchProgress = 0;
    this.ignitionProgress = 0;
    this.flameHeat = 0;
    this.contactFactor = 0;
    this._userOffset.copy(this._restOffset);
    this._litTargetPos.copy(this._restWorldPos);
    this._currentPos.copy(this._restWorldPos);
    this._prevPos.copy(this._currentPos);
    this._hasPrevPos = false;
    this.bendPos.set(0, 0);
    this.bendVel.set(0, 0);
    this._flameDir.set(0, -1, 0);
    this.group.position.copy(this._currentPos);
    this.group.visible = true;
    this.flameLight.position.set(
      this._currentPos.x,
      this._currentPos.y + this.opts.flameHeight * 0.44,
      this._currentPos.z + 0.12,
    );

    this.headMat.emissiveIntensity = 0.65;
    this.stickMat.emissiveIntensity = 0.52;
    this.sparkActive.fill(0);
    this.sparkLife.fill(0);
    this.sparkVertLife.fill(0);
    this.sparkGeo.attributes.aLife.needsUpdate = true;
  }

  forceLit() {
    this.state = IGNITION_STATE.LIT;
    this.isHolding = false;
    this.isDragging = false;
    this.scorchProgress = 1;
    this.ignitionProgress = 1;
    this.flameHeat = 0;
    this.contactFactor = 0;
    this.withdraw = 0;
    this.flameIntensity = 1;
    this._litTargetPos.copy(this._restWorldPos);
    this._currentPos.copy(this._restWorldPos);
    this._prevPos.copy(this._currentPos);
    this._hasPrevPos = false;
    this.group.position.copy(this._currentPos);
    this.group.visible = true;
    this.headMat.emissiveIntensity = 0.65;
    this.stickMat.emissiveIntensity = 0.52;
    this.flameLight.position.set(
      this._currentPos.x,
      this._currentPos.y + this.opts.flameHeight * 0.44,
      this._currentPos.z + 0.12,
    );
    this.flameLight.intensity = 10.3;
  }

  spawnCrackle(worldOrigin, count = 1) {
    const maxS = this.opts.maxFlintSparks;
    let spawned = 0;
    for (let i = 0; i < maxS && spawned < count; i++) {
      if (this.sparkActive[i]) continue;
      this.sparkActive[i] = 1;
      const i3 = i * 3;
      this.sparkPos[i3] = worldOrigin.x + (this.random() - 0.5) * 0.14;
      this.sparkPos[i3 + 1] = worldOrigin.y + 0.04 + this.random() * 0.28;
      this.sparkPos[i3 + 2] = worldOrigin.z + (this.random() - 0.5) * 0.14;

      const ang = this.random() * Math.PI * 2;
      const isNeedlePop = this.random() < 0.72;
      const spd = isNeedlePop ? 1.05 + this.random() * 1.65 : 0.35 + this.random() * 0.70;
      this.sparkVel[i3] = Math.cos(ang) * spd;
      this.sparkVel[i3 + 1] = (isNeedlePop ? 1.35 : 0.85) + this.random() * 1.55;
      this.sparkVel[i3 + 2] = Math.sin(ang) * spd;

      this.sparkAge[i] = 0;
      this.sparkMax[i] = (isNeedlePop ? 0.15 : 0.22) + this.random() * 0.26;
      this.sparkLife[i] = 1;
      this.sparkSize[i] = (isNeedlePop ? 0.042 : 0.056) + this.random() * 0.046;
      this.sparkSeed[i] = this.random();
      spawned++;
    }
  }

  updateSparks(dt, wind) {
    const maxS = this.opts.maxFlintSparks;
    const wx = wind?.x ?? 0;
    const wz = wind?.z ?? 0;
    const vPos = this.sparkVertPos;
    const vVel = this.sparkVertVel;
    const vLife = this.sparkVertLife;
    const vSize = this.sparkVertSize;
    const vSeed = this.sparkVertSeed;
    let anyChanged = false;

    for (let i = 0; i < maxS; i++) {
      if (!this.sparkActive[i]) continue;
      anyChanged = true;
      this.sparkAge[i] += dt;
      const v4 = i * 4;
      if (this.sparkAge[i] >= this.sparkMax[i]) {
        this.sparkActive[i] = 0;
        this.sparkLife[i] = 0;
        vLife[v4] = 0;
        vLife[v4 + 1] = 0;
        vLife[v4 + 2] = 0;
        vLife[v4 + 3] = 0;
        continue;
      }

      const p = this.sparkAge[i] / this.sparkMax[i];
      const life = 1 - p * p;
      this.sparkLife[i] = life;

      const i3 = i * 3;
      const seed = this.sparkSeed[i];
      const drag = Math.exp(-2.85 * dt);
      const swirlPh = this.elapsed * 14.0 + seed * 37.0;
      const swirlX = Math.cos(swirlPh) * 0.42;
      const swirlZ = Math.sin(swirlPh * 1.13) * 0.42;

      this.sparkVel[i3] = this.sparkVel[i3] * drag + (wx * 0.55 + swirlX) * dt;
      this.sparkVel[i3 + 1] = this.sparkVel[i3 + 1] * drag - 3.1 * dt;
      this.sparkVel[i3 + 2] = this.sparkVel[i3 + 2] * drag + (wz * 0.55 + swirlZ) * dt;

      this.sparkPos[i3] += this.sparkVel[i3] * dt;
      this.sparkPos[i3 + 1] += this.sparkVel[i3 + 1] * dt;
      this.sparkPos[i3 + 2] += this.sparkVel[i3 + 2] * dt;

      // Soft bounce above walnut tabletop surface so falling sulfur sparks never clip through table
      if (this.sparkPos[i3 + 1] < -2.58) {
        this.sparkPos[i3 + 1] = -2.58;
        this.sparkVel[i3 + 1] = Math.abs(this.sparkVel[i3 + 1]) * 0.36;
        this.sparkVel[i3] *= 0.65;
        this.sparkVel[i3 + 2] *= 0.65;
      }

      const px = this.sparkPos[i3];
      const py = this.sparkPos[i3 + 1];
      const pz = this.sparkPos[i3 + 2];
      const vx = this.sparkVel[i3];
      const vy = this.sparkVel[i3 + 1];
      const vz = this.sparkVel[i3 + 2];
      const sz = this.sparkSize[i];

      for (let k = 0; k < 4; k++) {
        const vi = v4 + k;
        const vi3 = vi * 3;
        vPos[vi3] = px;
        vPos[vi3 + 1] = py;
        vPos[vi3 + 2] = pz;
        vVel[vi3] = vx;
        vVel[vi3 + 1] = vy;
        vVel[vi3 + 2] = vz;
        vLife[vi] = life;
        vSize[vi] = sz;
        vSeed[vi] = seed;
      }
    }

    if (anyChanged) {
      this.sparkGeo.attributes.position.needsUpdate = true;
      this.sparkGeo.attributes.aVel.needsUpdate = true;
      this.sparkGeo.attributes.aLife.needsUpdate = true;
      this.sparkGeo.attributes.aSize.needsUpdate = true;
      this.sparkGeo.attributes.aSeed.needsUpdate = true;
    }
  }

  getLightState(targetPos = null) {
    if (targetPos) targetPos.copy(this._lightOut.position);
    return this._lightOut;
  }

  /**
   * Advance match positioning, OU puffing dynamics, spatial proximity heat-transfer, and single-pass volumetric uniforms.
   * @param {number} deltaTime - frame delta in seconds
   * @param {{ tipWorldPos: THREE.Vector3, wind?: THREE.Vector3, camera?: THREE.Camera, cigCapsule?: { a: THREE.Vector3, b: THREE.Vector3, radius: number } }} ctx
   */
  update(deltaTime, ctx = {}) {
    if (!Number.isFinite(deltaTime) || deltaTime <= 0) {
      return this.getSnapshot();
    }
    const dt = Math.min(deltaTime, 0.1);
    this.elapsed += dt;

    const tipPos = ctx.tipWorldPos ?? this._contactPos.set(0, 0, 0);
    this._lastTipPos.copy(tipPos);
    const wind = ctx.wind;
    const cigCapsule = ctx.cigCapsule && ctx.cigCapsule.a && ctx.cigCapsule.b && ctx.cigCapsule.radius > 0
      ? ctx.cigCapsule
      : null;
    if (cigCapsule) {
      this._lastCigA.copy(cigCapsule.a);
      this._lastCigB.copy(cigCapsule.b);
      this._lastCigR = cigCapsule.radius;
      this._lastCigCapsule.radius = cigCapsule.radius;
    }

    // 1. Target Position Choreography (clears wider stoneware ashtray rim y=-1.35, walnut tabletop y=-2.65 & cig barrel)
    this._contactPos.set(tipPos.x + 0.12, tipPos.y - 0.88, tipPos.z + 0.16);
    this._stowedPos.copy(this._restWorldPos);

    this.withdraw = 0;
    this.flameIntensity += (1 - this.flameIntensity) * (1 - Math.exp(-12 * dt));

    const tremorScale = this.isDragging ? 0.22 : 1.0;
    const tremorX = Math.sin(this.elapsed * 2.7) * 0.022 * tremorScale;
    const tremorY = Math.cos(this.elapsed * 2.1) * 0.020 * tremorScale;
    const tremorZ = Math.sin(this.elapsed * 1.8 + 1.1) * 0.016 * tremorScale;

    let targetX;
    let targetY;
    let targetZ;
    let followRate;

    if (this.state === IGNITION_STATE.LIT) {
      // Stay visibly burning beside the ashtray at a FIXED world position (independent of burning tipPos.x!),
      // or wherever the user drags the lit matchstick.
      targetX = this._litTargetPos.x + tremorX;
      targetY = this._litTargetPos.y + tremorY;
      targetZ = this._litTargetPos.z + tremorZ;
      followRate = this.isDragging ? 26.0 : 5.5;
    } else {
      if (this.isHolding && !this.isDragging) {
        const glide = 1 - Math.exp(-7.5 * dt);
        this._userOffset.x += (0.12 - this._userOffset.x) * glide;
        this._userOffset.y += (-0.88 - this._userOffset.y) * glide;
        this._userOffset.z += (0.16 - this._userOffset.z) * glide;
      }
      targetX = tipPos.x + this._userOffset.x + tremorX;
      targetY = tipPos.y + this._userOffset.y + tremorY;
      targetZ = tipPos.z + this._userOffset.z + tremorZ;
      followRate = this.isDragging ? 26.0 : 12.0;
    }

    if (cigCapsule) {
      this._colScratch.set(targetX, targetY, targetZ);
      this.resolveCollision(this._colScratch, cigCapsule);
      targetX = this._colScratch.x;
      targetY = this._colScratch.y;
      targetZ = this._colScratch.z;
    }

    const alpha = 1 - Math.exp(-followRate * dt);
    if (!this._hasPrevPos) {
      this._currentPos.set(targetX, targetY, targetZ);
    } else {
      this._currentPos.x += (targetX - this._currentPos.x) * alpha;
      this._currentPos.y += (targetY - this._currentPos.y) * alpha;
      this._currentPos.z += (targetZ - this._currentPos.z) * alpha;
    }
    if (cigCapsule) {
      this.resolveCollision(this._currentPos, cigCapsule);
    }

    if (this._hasPrevPos) {
      this._velMatch.subVectors(this._currentPos, this._prevPos).divideScalar(Math.max(1e-4, dt));
    } else {
      this._velMatch.set(0, 0, 0);
      this._hasPrevPos = true;
    }
    this._prevPos.copy(this._currentPos);

    // 2. Chaotic Ornstein-Uhlenbeck Puffing & Gust Dynamics (10-14 Hz buoyancy instability)
    this.regimeTimer -= dt;
    if (this.regimeTimer <= 0) {
      this.pickNextCombustionRegime();
    }
    const windSpeed = Math.hypot(wind?.x ?? 0, wind?.z ?? 0);
    const dragSpeed = Math.hypot(this._velMatch.x, this._velMatch.z);
    const motionTurbulence = Math.min(0.65, windSpeed * 0.18 + dragSpeed * 0.06);

    this.heightMult = THREE.MathUtils.clamp(
      ouStep(this.heightMult, this.targetHeightMult, 0.22, 0.065, dt, this.random),
      0.72,
      1.32,
    );
    this.turbState = THREE.MathUtils.clamp(
      ouStep(this.turbState, this.targetTurb + motionTurbulence, 0.24, 0.16, dt, this.random),
      0.42,
      1.85,
    );
    this.surgeState = THREE.MathUtils.clamp(
      ouStep(this.surgeState, this.targetSurge, 0.16, 0.14, dt, this.random),
      -0.42,
      0.58,
    );
    this.puffAmp = THREE.MathUtils.clamp(
      ouStep(this.puffAmp, this.targetPuffAmp + motionTurbulence * 0.5, 0.22, 0.12, dt, this.random),
      0.22,
      1.35,
    );
    this.freqOU = THREE.MathUtils.clamp(
      ouStep(this.freqOU, 0.0, 0.18, 1.35, dt, this.random),
      -2.4,
      2.6,
    );
    this.draftX = THREE.MathUtils.clamp(
      ouStep(this.draftX, this.targetDraftX, 0.35, 0.055, dt, this.random),
      -0.38,
      0.38,
    );
    this.draftZ = THREE.MathUtils.clamp(
      ouStep(this.draftZ, this.targetDraftZ, 0.35, 0.055, dt, this.random),
      -0.38,
      0.38,
    );

    // 2nd-order damped spring for organic flame whip/overshoot when user drags match or wind gusts
    const targetBendX = THREE.MathUtils.clamp(
      (wind?.x ?? 0) * 0.15 - THREE.MathUtils.clamp(this._velMatch.x * 0.068, -0.50, 0.50),
      -0.55,
      0.55,
    );
    const targetBendZ = THREE.MathUtils.clamp(
      (wind?.z ?? 0) * 0.15 - THREE.MathUtils.clamp(this._velMatch.z * 0.068, -0.50, 0.50),
      -0.55,
      0.55,
    );
    const omega = 13.5;
    const zeta = 0.54;
    const ax = omega * omega * (targetBendX - this.bendPos.x) - 2 * zeta * omega * this.bendVel.x;
    const az = omega * omega * (targetBendZ - this.bendPos.y) - 2 * zeta * omega * this.bendVel.y;
    this.bendVel.x += ax * dt;
    this.bendVel.y += az * dt;
    this.bendPos.x = THREE.MathUtils.clamp(this.bendPos.x + this.bendVel.x * dt, -0.68, 0.68);
    this.bendPos.y = THREE.MathUtils.clamp(this.bendPos.y + this.bendVel.y * dt, -0.68, 0.68);

    // Phase-integrated 10-14 Hz buoyancy puffing + strictly monotonic upward flow advection
    const bendMag = Math.hypot(this.bendPos.x, this.bendPos.y);
    const puffHz = THREE.MathUtils.clamp(11.4 + this.freqOU + 1.6 * (this.turbState - 0.85) + 1.5 * bendMag, 9.2, 15.0);
    this.puffPhase += dt * Math.PI * 2 * puffHz;
    if (this.puffPhase > Math.PI * 200) this.puffPhase -= Math.PI * 200;
    this.advect += dt * (2.15 + 1.45 * Math.max(0, 0.45 + this.surgeState) + 0.72 * this.turbState);

    // 3. Real 3D Spatial Proximity Detection Between Flame Belly/Tip & Cigarette Tip
    const liveHeight = this.opts.flameHeight * this.heightMult * (0.35 + 0.65 * smoothstep(0, 1, this.flameIntensity));
    this._flameBasePos.copy(this._currentPos);
    this._flameTopPos.set(
      this._currentPos.x + this.bendPos.x * 0.90 + this.draftX * 0.55,
      this._currentPos.y + liveHeight * 0.94,
      this._currentPos.z + this.bendPos.y * 0.90 + this.draftZ * 0.55,
    );
    this._flameHotPos.set(
      this._currentPos.x + this.bendPos.x * 0.35,
      this._currentPos.y + liveHeight * 0.56,
      this._currentPos.z + this.bendPos.y * 0.35,
    );
    const dx = this._flameHotPos.x - tipPos.x;
    const dy = this._flameHotPos.y - tipPos.y;
    const dz = this._flameHotPos.z - tipPos.z;
    const dist = Math.hypot(dx, dy, dz);

    const contactFactor =
      this.state !== IGNITION_STATE.LIT && this.flameIntensity > 0.35
        ? 1 - smoothstep(this.opts.contactInnerRadius, this.opts.contactOuterRadius, dist)
        : 0;
    this.contactFactor = contactFactor;

    if (contactFactor > 0.02 && dist > 1e-4) {
      const dirA = 1 - Math.exp(-10 * dt);
      this._flameDir.x += (dx / dist - this._flameDir.x) * dirA;
      this._flameDir.y += (dy / dist - this._flameDir.y) * dirA;
      this._flameDir.z += (dz / dist - this._flameDir.z) * dirA;
    }

    if (this.state !== IGNITION_STATE.LIT) {
      if (contactFactor > 0.05) {
        this.scorchProgress = clamp01(this.scorchProgress + (dt / 0.90) * contactFactor);
        const preHeatBonus = 1.0 + this.scorchProgress * 0.25;
        this.ignitionProgress = clamp01(
          this.ignitionProgress + (dt / this.opts.contactDuration) * contactFactor * preHeatBonus,
        );
        this.flameHeat = clamp01(this.flameHeat + dt * 2.4 * contactFactor);

        if (this.ignitionProgress >= this.opts.latchThreshold) {
          this.ignitionProgress = 1.0;
          this.scorchProgress = 1.0;
          this.state = IGNITION_STATE.LIT;
          this.isHolding = false;
          this.isDragging = false;
          this._litTargetPos.copy(this._restWorldPos);
          this.spawnCrackle(tipPos, 6);
        } else if (this.ignitionProgress >= 0.42) {
          this.state = IGNITION_STATE.IGNITING;
        } else {
          this.state = IGNITION_STATE.SCORCHING;
        }
      } else {
        this.flameHeat = Math.max(0, this.flameHeat - dt * 1.4);
        this.ignitionProgress = Math.max(0, this.ignitionProgress - dt * 0.55);
        this.state = this.scorchProgress > 0.02 ? IGNITION_STATE.SCORCHING : IGNITION_STATE.UNLIT;
      }
    } else {
      this.ignitionProgress = 1.0;
      this.scorchProgress = 1.0;
      this.flameHeat = Math.max(0, this.flameHeat - dt * 2.2);
    }

    // 4. Sync Transform, Solid-Head SDF Matrix, Camera-Inside Flip & Unified Volumetric Uniforms
    this.group.visible = this.withdraw < 0.98 || this.flameIntensity > 0.01;
    if (this.group.visible) {
      this.group.position.copy(this._currentPos);
      const velTilt = THREE.MathUtils.clamp(-this._velMatch.x * 0.018, -0.22, 0.22);
      this.stickGroup.rotation.z = 1.32 + velTilt + Math.sin(this.elapsed * 2.0) * 0.016;
      this.group.updateMatrixWorld(true);

      const u = this.coreMat.uniforms;
      u.uTime.value = this.elapsed;
      u.uAdvect.value = this.advect;
      u.uIntensity.value = this.flameIntensity;
      u.uFlameHeight.value = liveHeight;
      // Width gently anticorrelates with stretch surges (conservation of gas plume volume!)
      u.uBaseRadius.value = this.opts.flameWidth * (1.0 - 0.16 * (this.heightMult - 1.0)) * (0.45 + 0.55 * smoothstep(0, 1, this.flameIntensity));
      u.uPuffPhase.value = this.puffPhase;
      u.uPuffAmp.value = this.puffAmp;
      u.uSurge.value = this.surgeState;
      u.uTurbBoost.value = this.turbState;
      u.uContact.value = contactFactor;
      u.uBend.value.copy(this.bendPos);
      u.uDraft.value.set(this.draftX, this.draftZ);

      this.coreMesh.matrixWorld.copy(this.flameRoot.matrixWorld);
      this.coreMesh.matrix.copy(this.flameRoot.matrixWorld);
      u.uInvModel.value.copy(this.flameRoot.matrixWorld).invert();
      this._tmpInvStick.copy(this.stickGroup.matrixWorld).invert();
      u.uStickFromFlame.value.multiplyMatrices(this._tmpInvStick, this.flameRoot.matrixWorld);

      // Compute charred wood neck & head apex anchors in metric flame-local XZ so flame hugs the tilted match head!
      this._tmpVecA.set(0, -0.26, 0).applyMatrix4(this.stickGroup.matrixWorld).applyMatrix4(u.uInvModel.value);
      this._tmpVecB.set(0, 0.22, 0).applyMatrix4(this.stickGroup.matrixWorld).applyMatrix4(u.uInvModel.value);
      u.uNeckBaseXZ.value.set(this._tmpVecA.x, this._tmpVecA.z);
      u.uHeadApexXZ.value.set(this._tmpVecB.x, this._tmpVecB.z);

      // Transform cigarette capsule into flame-local space for clean analytic behind-cigarette occlusion
      if (ctx.cigCapsule && ctx.cigCapsule.a && ctx.cigCapsule.b && ctx.cigCapsule.radius > 0) {
        u.uCigA.value.copy(ctx.cigCapsule.a).applyMatrix4(u.uInvModel.value);
        u.uCigB.value.copy(ctx.cigCapsule.b).applyMatrix4(u.uInvModel.value);
        u.uCigR.value = ctx.cigCapsule.radius;
      } else {
        u.uCigR.value = 0;
      }

      // Adaptive raymarch step count (18 overview -> 36 deep macro) + dynamic RT resolution scale + camera-inside flip!
      if (ctx.camera && ctx.camera.position) {
        this._tmpCamLocal.copy(ctx.camera.position).applyMatrix4(u.uInvModel.value);
        const camDist = Math.hypot(this._tmpCamLocal.x, this._tmpCamLocal.y - 0.85, this._tmpCamLocal.z);
        this._lastCamDist = camDist;
        const rawSteps = camDist >= 11 ? 18 : camDist >= 6 ? 24 : camDist >= 3.5 ? 28 : 36;
        // Scale offscreen flame RT smoothly from halfResScale (0.65 at dist >= 8.0) up to full 1.0 at deep macro (dist <= 4.5)
        const macroT = 1.0 - smoothstep(4.5, 8.0, camDist);
        const rawScale = this.halfResScale + (1.0 - this.halfResScale) * macroT;
        if (this.qualityTier === 'software') {
          u.uSteps.value = Math.min(rawSteps, 18);
          this._activeResScale = Math.min(rawScale, 0.65);
        } else {
          u.uSteps.value = rawSteps;
          this._activeResScale = rawScale;
        }
        const inside =
          Math.hypot(this._tmpCamLocal.x, this._tmpCamLocal.z) < 0.72 &&
          this._tmpCamLocal.y > -0.54 &&
          this._tmpCamLocal.y < 2.50;
        this.coreMat.side = inside ? THREE.BackSide : THREE.FrontSide;
        this.coreMat.depthTest = !inside;
      }

      // Unified light & ember fissure pulsation driven by the EXACT SAME OU combustion state!
      const lightPulse = THREE.MathUtils.clamp(
        0.86 + 0.28 * this.surgeState + 0.08 * Math.sin(this.puffPhase) * this.puffAmp,
        0.54,
        1.42,
      );
      u.uHaloPulse.value = lightPulse;
      const contactBoost = 1.0 + contactFactor * 0.22;
      this.headMat.emissiveIntensity = (0.14 + 0.44 * this.flameIntensity) * lightPulse * contactBoost;
      this.stickMat.emissiveIntensity = (0.10 + 0.46 * this.flameIntensity) * lightPulse * contactBoost;
      this.flameLight.position.set(
        this._currentPos.x,
        this._currentPos.y + this.opts.flameHeight * 0.44,
        this._currentPos.z + 0.12,
      );
      this.flameLight.intensity = 12.0 * this.flameIntensity * lightPulse;
      this._lightOut.position.copy(this.flameLight.position);
      this._lightOut.intensity = this.flameIntensity * lightPulse;

      if (this.flameIntensity > 0.55) {
        this.crackleTimer -= dt;
        if (this.crackleTimer <= 0) {
          this.spawnCrackle(contactFactor > 0.45 ? tipPos : this._currentPos, contactFactor > 0.45 ? 2 : 1);
          this.crackleTimer = contactFactor > 0.45
            ? 0.18 + this.random() * 0.28
            : 0.65 + this.random() * 0.95;
        }
      }
    } else {
      this.headMat.emissiveIntensity = 0;
      this.stickMat.emissiveIntensity = 0;
      this.flameLight.intensity = 0;
      this._lightOut.intensity = 0;
    }

    this.sparkMat.uniforms.uTime.value = this.elapsed;
    this.updateSparks(dt, wind);
    return this.getSnapshot();
  }

  getSnapshot() {
    const smokeDrive =
      this.state === IGNITION_STATE.LIT
        ? 1.0
        : clamp01(smoothstep(0.18, 0.95, this.ignitionProgress) * 0.65 + this.flameHeat * this.scorchProgress * 0.25);

    return {
      state: this.state,
      isLit: this.state === IGNITION_STATE.LIT,
      isHolding: this.isHolding,
      isDragging: this.isDragging,
      isContacting: this.contactFactor > 0.08,
      contactFactor: this.contactFactor,
      flameActive: this.flameIntensity > 0.05,
      scorchProgress: this.scorchProgress,
      ignitionProgress: this.ignitionProgress,
      flameHeat: this.flameHeat,
      flameHeightMult: this.heightMult,
      flameSurge: this.surgeState,
      flameDir: this._flameDir,
      flameBasePos: this._flameBasePos,
      flameTopPos: this._flameTopPos,
      flameIntensity: this.flameIntensity,
      smokeDrive,
    };
  }

  /**
   * Render volumetric flame into an adaptive-resolution offscreen RenderTarget
   * (0.65x at overview for ~2.4x fill-rate savings, scaling smoothly up to 1.0x at deep macro zoom).
   * Uses HalfFloat linear HDR RT under WebGPURenderer (avoiding double ACES tonemapping during WebGPURenderer's
   * unified output pass), and RGBA8 + inline Hill ACES/sRGB fallback when HalfFloat RT is unavailable.
   * Call BEFORE renderer.render(scene, camera); then call compositeFlame(renderer) right after!
   */
  renderFlamePass(renderer, camera) {
    const RenderTargetCtor = THREE.RenderTarget ?? THREE.WebGLRenderTarget;
    if (!renderer || !camera || !this.volumeScene || !RenderTargetCtor) return false;
    if (!this.group.visible || this.flameIntensity <= 0.005) {
      this._usingHalfRes = false;
      return false;
    }

    // Move volumetric mesh cleanly out of main scene into isolated volumeScene on first half-res pass
    if (this.coreMesh.parent !== this.volumeScene) {
      this.coreMesh.removeFromParent();
      this.coreMesh.matrixAutoUpdate = false;
      this.volumeScene.add(this.coreMesh);
    }
    this.group.updateMatrixWorld(true);
    this.coreMesh.matrixWorld.copy(this.flameRoot.matrixWorld);
    this.coreMesh.matrix.copy(this.flameRoot.matrixWorld);

    renderer.getDrawingBufferSize(this._rtSizeScratch);
    const maxScale = this.qualityTier === 'software' ? 0.65 : 1.0;
    const scale = THREE.MathUtils.clamp(this._activeResScale ?? this.halfResScale, 0.5, maxScale);
    // Quantize RT dimensions to 16px steps so smooth camera zooming avoids reallocating the RT every frame
    const rawW = Math.max(64, Math.round(this._rtSizeScratch.x * scale));
    const rawH = Math.max(64, Math.round(this._rtSizeScratch.y * scale));
    const w = scale >= 0.99 ? this._rtSizeScratch.x : Math.max(64, Math.round(rawW / 16) * 16);
    const h = scale >= 0.99 ? this._rtSizeScratch.y : Math.max(64, Math.round(rawH / 16) * 16);
    if (!this.flameRT) {
      const isNodeRenderer = Boolean(renderer.isWebGPURenderer || renderer.backend);
      const gl = renderer.backend?.gl;
      const canHalfFloatRT = Boolean(
        THREE.HalfFloatType !== undefined &&
        (renderer.backend?.isWebGPUBackend ||
          !gl ||
          gl.getExtension?.('EXT_color_buffer_float') ||
          gl.getExtension?.('EXT_color_buffer_half_float')),
      );
      const useLinearHDR = Boolean(
        isNodeRenderer &&
        canHalfFloatRT &&
        renderer.getOutputBufferType?.() !== THREE.UnsignedByteType,
      );
      this._flameRTIsLinearHDR = useLinearHDR;
      this.flameRT = new RenderTargetCtor(w, h, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: useLinearHDR ? THREE.HalfFloatType : THREE.UnsignedByteType,
        depthBuffer: false,
        stencilBuffer: false,
      });
      this.flameRTWidth = w;
      this.flameRTHeight = h;
      this.compositeMat.uniforms.uFlameTex.value = this.flameRT.texture;
    } else if (this.flameRTWidth !== w || this.flameRTHeight !== h) {
      this.flameRT.setSize(w, h);
      this.flameRTWidth = w;
      this.flameRTHeight = h;
    }

    // Offscreen pass has no depth buffer; occlusion is handled analytically via sdSolidMatch + cigCapsule!
    // Under WebGPURenderer (with HalfFloat linear HDR RT), output pure linear HDR (`uOffscreenEncode = 0.0`) so
    // `compositeFlame()` blends linear HDR onto WebGPURenderer's internal `frameBufferTarget` and ACESFilmic + sRGB
    // executes ONCE across the composited scene; on legacy WebGLRenderer / UnsignedByteType RGBA8 fallback where
    // `WebGPURenderer`'s output pass is absent, encode inline Hill ACES + sRGB (`uOffscreenEncode = 1.0`).
    const isNodeRenderer = Boolean(renderer.isWebGPURenderer || renderer.backend);
    const encodeInlineAces = !this._flameRTIsLinearHDR && !isNodeRenderer;
    const prevDepthTest = this.coreMat.depthTest;
    this.coreMat.depthTest = false;
    this.coreMat.uniforms.uOffscreenEncode.value = encodeInlineAces ? 1.0 : 0.0;
    this.coreMat.uniforms.uExposure.value = renderer.toneMappingExposure ?? 1.08;
    const prevTarget = renderer.getRenderTarget();
    const prevClearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this._prevClearCol);
    const prevAutoClear = renderer.autoClear;

    renderer.setRenderTarget(this.flameRT);
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = true;
    renderer.clearColor();
    renderer.render(this.volumeScene, camera);

    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(this._prevClearCol, prevClearAlpha);
    renderer.autoClear = prevAutoClear;
    this.coreMat.uniforms.uOffscreenEncode.value = 0.0;
    this.coreMat.depthTest = prevDepthTest;
    this._usingHalfRes = true;
    return true;
  }

  /**
   * Bilinearly composite the cached adaptive-resolution volumetric flame RT onto the active framebuffer.
   */
  compositeFlame(renderer) {
    if (!this._usingHalfRes || !renderer || !this.compositeScene || !this.compositeCamera || !this.flameRT) return;
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.compositeScene, this.compositeCamera);
    renderer.autoClear = prevAutoClear;
  }

  dispose() {
    this.scene.remove(this.group);
    this.scene.remove(this.sparkPoints);
    this.scene.remove(this.flameLight);

    this.stickMesh.geometry.dispose();
    this.stickMesh.material.dispose();
    this.headMesh.geometry.dispose();
    this.headMat.dispose();
    this.grabGeo.dispose();
    this.flameGrabGeo.dispose();
    this.grabMat.dispose();

    this.coreGeo.dispose();
    this.coreMat.dispose();
    this.compositeGeo.dispose();
    this.compositeMat.userData?._placeholderTex?.dispose();
    this.compositeMat.dispose();
    this.flameRT?.dispose();
    this.flameRT = null;

    this.sparkGeo.dispose();
    this.sparkMat.dispose();

    this.flameAtlas.dispose();
    this.woodTexture.dispose();
    this.woodEmissiveTexture.dispose();
    this.woodBumpTexture.dispose();
    this.headTexture.dispose();
    this.headEmissiveTexture.dispose();
    this.headBumpTexture.dispose();
  }
}
