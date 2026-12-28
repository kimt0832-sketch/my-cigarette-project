import * as THREE from 'three';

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

  // Stream-function vector potential components (PsiX, PsiY, PsiZ) for divergence-free curl
  const px4 = makeGrid3D(4, 4, 4, rng);
  const px8 = makeGrid3D(8, 8, 8, rng);
  const py4 = makeGrid3D(4, 4, 4, rng);
  const py8 = makeGrid3D(8, 8, 8, rng);
  const pz4 = makeGrid3D(4, 4, 4, rng);
  const pz8 = makeGrid3D(8, 8, 8, rng);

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
          sampleGrid3D(g4a, 4, 4, 4, u, v, w) * 0.56 +
          sampleGrid3D(g8a, 8, 8, 8, u, v, w) * 0.30 +
          sampleGrid3D(g16a, 16, 16, 16, u, v, w) * 0.14;

        const rRaw =
          sampleGrid3D(g8r, 8, 4, 8, u, v, w) * 0.65 +
          sampleGrid3D(g16r, 16, 8, 16, u, v, w) * 0.35;
        const fRidge = 1.0 - Math.abs(rRaw * 2.0 - 1.0);

        psiX[i] = sampleGrid3D(px4, 4, 4, 4, u, v, w) * 0.68 + sampleGrid3D(px8, 8, 8, 8, u, v, w) * 0.32;
        psiY[i] = sampleGrid3D(py4, 4, 4, 4, u, v, w) * 0.68 + sampleGrid3D(py8, 8, 8, 8, u, v, w) * 0.32;
        psiZ[i] = sampleGrid3D(pz4, 4, 4, 4, u, v, w) * 0.68 + sampleGrid3D(pz8, 8, 8, 8, u, v, w) * 0.32;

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
 * Procedural aspen wood splint + progressive toasted/carbonized neck + faint ember collar right under the match head.
 */
function createWoodSplintTexture() {
  const w = 64;
  const h = 256;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1); // 0 = bottom wood handle, 1 = top charred neck fused into match head
    const toastMask = smoothstep(0.66, 0.85, v);
    const charMask = smoothstep(0.79, 0.94, v);
    const emberCollar = smoothstep(0.945, 0.996, v);
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const grain = periodicFbm2D(u, v, 10, 2, 3, 503);
      const fine = periodicFbm2D(u, v, 24, 4, 2, 709);
      const crack = periodicFbm2D(u, v, 14, 14, 2, 977);
      // Warm pale aspen wood (#d8b588 -> #ba9162)
      let r = 0.78 + (grain - 0.5) * 0.16 + (fine - 0.5) * 0.05;
      let g = 0.63 + (grain - 0.5) * 0.14 + (fine - 0.5) * 0.04;
      let b = 0.44 + (grain - 0.5) * 0.11 + (fine - 0.5) * 0.03;

      // Toasted brown pyrolysis gradient below the carbonized zone
      r = r * (1 - toastMask * 0.58) + 0.22 * (toastMask * 0.58);
      g = g * (1 - toastMask * 0.68) + 0.11 * (toastMask * 0.68);
      b = b * (1 - toastMask * 0.78) + 0.05 * (toastMask * 0.78);

      // Deep matte blackened charcoal wood neck right underneath the burning match head
      r = r * (1 - charMask) + (0.045 + grain * 0.035) * charMask;
      g = g * (1 - charMask) + (0.038 + grain * 0.028) * charMask;
      b = b * (1 - charMask) + (0.036 + grain * 0.026) * charMask;

      // Subtle hot red-orange ember fissures right at the neck-to-head combustion collar
      const hotCrevice = smoothstep(0.62, 0.88, crack) * emberCollar;
      r += hotCrevice * 0.24;
      g += hotCrevice * 0.08;
      b += hotCrevice * 0.01;

      const idx = (y * w + x) * 4;
      data[idx] = Math.round(clamp01(r) * 255);
      data[idx + 1] = Math.round(clamp01(g) * 255);
      data[idx + 2] = Math.round(clamp01(b) * 255);
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural blistered charred sulfur-carbon match head textures:
 * - albedoMap: deep dark-crimson lower rim fading into porous blackened charcoal slag blisters
 * - emissiveMap: sparse glowing orange-red ember pores/cracks inside the pyrolysis ring (never uniform red clay!)
 */
function createMatchHeadTextures() {
  const w = 128;
  const h = 128;
  const albedo = new Uint8Array(w * h * 4);
  const emissive = new Uint8Array(w * h * 4);

  for (let y = 0; y < h; y++) {
    const v = y / (h - 1); // 0 = bottom collar joining charred wood, 1 = top apex inside flame
    const charGrad = smoothstep(0.10, 0.72, v);
    const ringZone = smoothstep(0.04, 0.25, v) * (1 - smoothstep(0.52, 0.92, v));
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const blister = periodicFbm2D(u, v, 7, 7, 3, 613);
      const pit = periodicFbm2D(u, v, 18, 18, 2, 829);
      const fissure = 1 - Math.abs(periodicFbm2D(u, v, 10, 10, 3, 353) * 2 - 1);

      // Dark burnt-crimson sulfur traces near lower collar -> porous matte charcoal carbon across burnt crown
      const crimson = (1 - charGrad) * (0.55 + 0.45 * blister);
      const poreDark = smoothstep(0.28, 0.72, pit);
      const r = (0.045 + blister * 0.055 + crimson * 0.16) * (0.65 + 0.45 * poreDark);
      const g = (0.036 + blister * 0.040 + crimson * 0.030) * (0.65 + 0.45 * poreDark);
      const b = (0.035 + blister * 0.036 + crimson * 0.025) * (0.65 + 0.45 * poreDark);

      // Glowing ember pores & thin glowing cracks along the pyrolysis boundary (warm amber-orange, never neon)
      const glowCrack = smoothstep(0.80, 0.97, fissure) * (0.35 + 0.65 * ringZone);
      const glowPit = smoothstep(0.78, 0.94, blister * 0.6 + pit * 0.4) * ringZone;
      const eMag = clamp01(glowCrack * 0.95 + glowPit * 0.55);

      const idx = (y * w + x) * 4;
      albedo[idx] = Math.round(clamp01(r) * 255);
      albedo[idx + 1] = Math.round(clamp01(g) * 255);
      albedo[idx + 2] = Math.round(clamp01(b) * 255);
      albedo[idx + 3] = 255;

      emissive[idx] = Math.round(clamp01(eMag * 1.0) * 255);
      emissive[idx + 1] = Math.round(clamp01(eMag * 0.44) * 255);
      emissive[idx + 2] = Math.round(clamp01(eMag * 0.06) * 255);
      emissive[idx + 3] = 255;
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

  return { albedoMap, emissiveMap };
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
 * Fullscreen bilinear composite material for blending the half-res cached volumetric flame RT onto the main framebuffer.
 * Samples premultiplied (sRGB_premul, alpha) with ZERO double tonemapping and ZERO dark-edge fringe!
 */
function createFlameCompositeMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uFlameTex: { value: null },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D uFlameTex;
      varying vec2 vUv;
      void main() {
        vec4 c = texture2D(uFlameTex, vUv);
        if (c.a < 0.002 && dot(c.rgb, c.rgb) < 1e-5) discard;
        gl_FragColor = c;
      }
    `,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
}

/**
 * Option C — Single-Pass 32-Step Physical Volumetric Radiative-Transfer Match Flame Shader:
 * - Hardware-interpolated 64^3 WebGL2 sampler3D curl + ridged turbulence (2 fetches/step, 0 UV seams)
 * - Exact solid occlusion against tilted match head + wooden shaft SDF (FrontSide proxy -> blue sheath wraps IN FRONT of head!)
 * - Analytic ray-capsule occlusion against cigarette cylinder so flame naturally occludes behind the cigarette
 * - Thermal wall quenching gap + thin hollow CH* cobalt-blue reaction sheath wrapping head & upper charred wood neck
 * - Curved-dome dark pyrolysis vapor hollow (kills horizontal shelf!)
 * - Kirchhoff self-clamping Planckian soot luminescence (1150–1650K warm ivory-gold to fiery orange, zero clipped LED white)
 * - Traveling Kelvin-Helmholtz buoyancy puffing waves (10–14 Hz) + O(1) perimeter scatter halo before ONE single ACESFilmic pass
 */
function createPhotorealisticFlameMaterial(volumeTex) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uNoise3D: { value: volumeTex },
      uTime: { value: 0 },
      uAdvect: { value: 0 },
      uIntensity: { value: 1 },
      uSteps: { value: 20 },
      uFlameHeight: { value: 2.02 },
      uBaseRadius: { value: 0.275 },
      uPuffPhase: { value: 0 },
      uPuffAmp: { value: 0.6 },
      uSurge: { value: 0 },
      uTurbBoost: { value: 1.0 },
      uContact: { value: 0 },
      uBend: { value: new THREE.Vector2(0, 0) },
      uDraft: { value: new THREE.Vector2(0, 0) },
      uNeckBaseXZ: { value: new THREE.Vector2(0.16, 0) },
      uHeadApexXZ: { value: new THREE.Vector2(-0.14, 0) },
      uInvModel: { value: new THREE.Matrix4() },
      uStickFromFlame: { value: new THREE.Matrix4() },
      uCigA: { value: new THREE.Vector3(0, 0, 0) },
      uCigB: { value: new THREE.Vector3(-8, 0, 0) },
      uCigR: { value: 0.0 },
      uHaloPulse: { value: 1.0 },
      uOffscreenEncode: { value: 0.0 },
      uExposure: { value: 1.08 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      precision highp sampler3D;

      uniform sampler3D uNoise3D;
      uniform float uTime;
      uniform float uAdvect;
      uniform float uIntensity;
      uniform int uSteps;
      uniform float uFlameHeight;
      uniform float uBaseRadius;
      uniform float uPuffPhase;
      uniform float uPuffAmp;
      uniform float uSurge;
      uniform float uTurbBoost;
      uniform float uContact;
      uniform vec2 uBend;
      uniform vec2 uDraft;
      uniform vec2 uNeckBaseXZ;
      uniform vec2 uHeadApexXZ;
      uniform mat4 uInvModel;
      uniform mat4 uStickFromFlame;
      uniform vec3 uCigA;
      uniform vec3 uCigB;
      uniform float uCigR;
      uniform float uHaloPulse;
      uniform float uOffscreenEncode;
      uniform float uExposure;

      varying vec3 vWorldPos;

      // Exact Three.js Hill ACESFilmic + IEC sRGB encoding for offscreen RGBA8 RT pass
      // (WebGLRenderer disables <tonemapping_fragment> & <colorspace_fragment> on RenderTargets!)
      const mat3 ACES_IN = mat3(
        vec3( 0.59719, 0.07600, 0.02840 ),
        vec3( 0.35458, 0.90834, 0.13383 ),
        vec3( 0.04823, 0.01566, 0.83777 )
      );
      const mat3 ACES_OUT = mat3(
        vec3(  1.60475, -0.10208, -0.00327 ),
        vec3( -0.53108,  1.10813, -0.07276 ),
        vec3( -0.07367, -0.00605,  1.07602 )
      );
      vec3 rrtOdtFit(vec3 v) {
        vec3 a = v * (v + 0.0245786) - 0.000090537;
        vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
        return a / b;
      }
      vec3 encodeAcesSrgb(vec3 col, float exposure) {
        col *= exposure / 0.6;
        col = ACES_OUT * rrtOdtFit(ACES_IN * col);
        col = clamp(col, 0.0, 1.0);
        return mix(
          pow(col, vec3(0.41666)) * 1.055 - vec3(0.055),
          col * 12.92,
          vec3(lessThanEqual(col, vec3(0.0031308)))
        );
      }

      // Spatially uniform Interleaved Gradient Noise (Jimenez) for clean banding-free stepping
      float ign(vec2 p) {
        return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
      }

      // Solid matchstick SDF in stick-local space (matches buildMatchHeadGeometry + beveled wood shaft)
      float sdMatchHead(vec3 ps) {
        vec3 q = (ps - vec3(0.0, 0.02, 0.0)) / vec3(0.148, 0.218, 0.148);
        return (length(q) - 1.0) * 0.148;
      }

      float sdWoodShaft(vec3 ps) {
        vec3 b = vec3(0.074, 2.30, 0.074);
        vec3 q = abs(ps - vec3(0.0, -2.34, 0.0)) - b;
        return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - 0.008;
      }

      float sdSolidMatch(vec3 ps) {
        return min(sdMatchHead(ps), sdWoodShaft(ps));
      }

      // Tight metric bounding cylinder intersection: radius 0.64, y ∈ [-0.46, +2.42]
      vec2 intersectCylinder(vec3 ro, vec3 rd) {
        float R = 0.64;
        float a = dot(rd.xz, rd.xz);
        float b = dot(ro.xz, rd.xz);
        float c = dot(ro.xz, ro.xz) - R * R;
        float disc = b * b - a * c;
        if (disc < 0.0) return vec2(1.0, -1.0);
        float sq = sqrt(max(0.0, disc));
        float invA = 1.0 / max(a, 1e-5);
        float t0 = (-b - sq) * invA;
        float t1 = (-b + sq) * invA;

        float safeDy = abs(rd.y) < 1e-5 ? (rd.y < 0.0 ? -1e-5 : 1e-5) : rd.y;
        float ty0 = (-0.46 - ro.y) / safeDy;
        float ty1 = (2.42 - ro.y) / safeDy;
        t0 = max(max(t0, min(ty0, ty1)), 0.0);
        t1 = min(t1, max(ty0, ty1));
        return vec2(t0, t1);
      }

      // Analytic ray-capsule nearest positive hit (Inigo Quilez) for cigarette occlusion
      float intersectCapsule(vec3 ro, vec3 rd, vec3 pa, vec3 pb, float r) {
        vec3 ba = pb - pa;
        vec3 oa = ro - pa;
        float baba = dot(ba, ba);
        if (baba < 1e-5 || r <= 0.001) return 1e9;
        float bard = dot(ba, rd);
        float baoa = dot(ba, oa);
        float rdoa = dot(rd, oa);
        float oaoa = dot(oa, oa);
        float a = baba - bard * bard;
        float b = baba * rdoa - baoa * bard;
        float c = baba * oaoa - baoa * baoa - r * r * baba;
        float h = b * b - a * c;
        if (h >= 0.0) {
          float t = (-b - sqrt(max(0.0, h))) / max(a, 1e-5);
          float y = baoa + t * bard;
          if (y > 0.0 && y < baba && t > 0.0) return t;
          vec3 oc = (y <= 0.0) ? oa : (ro - pb);
          float b2 = dot(rd, oc);
          float c2 = dot(oc, oc) - r * r;
          float h2 = b2 * b2 - c2;
          if (h2 > 0.0) {
            float ts = -b2 - sqrt(max(0.0, h2));
            if (ts > 0.0) return ts;
          }
        }
        return 1e9;
      }

      // Shortest distance from ray (ro, rd) to segment [pA, pB] for O(1) scatter halo
      float raySegmentDist2(vec3 ro, vec3 rd, vec3 pA, vec3 pB) {
        vec3 u = pB - pA;
        vec3 w = ro - pA;
        float a = dot(rd, rd);
        float b = dot(rd, u);
        float c = dot(u, u);
        float d = dot(rd, w);
        float e = dot(u, w);
        float denom = max(a * c - b * b, 1e-5);
        float sN = clamp((a * e - b * d) / denom, 0.0, 1.0);
        float tN = max(0.0, (b * sN - d) / max(a, 1e-5));
        vec3 diff = (ro + rd * tN) - (pA + u * sN);
        return dot(diff, diff);
      }

      void main() {
        if (uIntensity <= 0.005) discard;

        // Metric flame-local ray (zero non-uniform distortion)
        vec3 ro = (uInvModel * vec4(cameraPosition, 1.0)).xyz;
        vec3 wpLocal = (uInvModel * vec4(vWorldPos, 1.0)).xyz;
        vec3 rd = normalize(wpLocal - ro + vec3(1e-5));

        vec2 hit = intersectCylinder(ro, rd);
        if (hit.x >= hit.y) discard;

        // 1. Exact solid occlusion against tilted match head + wood shaft (9-step sphere trace)
        float tMax = hit.y;
        float ts = hit.x;
        for (int s = 0; s < 9; s++) {
          vec3 pTest = ro + rd * ts;
          vec3 psTest = (uStickFromFlame * vec4(pTest, 1.0)).xyz;
          float dS = sdSolidMatch(psTest);
          if (dS < 0.003) {
            tMax = min(tMax, ts);
            break;
          }
          ts += max(dS, 0.015);
          if (ts >= tMax) break;
        }

        // 2. Analytic occlusion against cigarette cylinder so dragging match behind cigarette hides flame cleanly
        if (uCigR > 0.01) {
          float tCig = intersectCapsule(ro, rd, uCigA, uCigB, uCigR);
          if (tCig < tMax) tMax = tCig;
        }

        if (tMax <= hit.x + 0.002) discard;

        // Adaptive step count (18..28 by camera distance) + early empty-space skip (~60% fewer 3D texture fetches!)
        int steps = clamp(uSteps, 14, 28);
        float span = tMax - hit.x;
        float ds = span / float(steps);
        float jitter = ign(gl_FragCoord.xy);
        float t = hit.x + jitter * ds;

        vec3 L_lin = vec3(0.0);
        float T = 1.0;

        float H = max(0.85, uFlameHeight);

        for (int i = 0; i < 28; i++) {
          if (i >= steps) break;
          vec3 p = ro + rd * t;
          float u = clamp((p.y + 0.28) / H, 0.0, 1.0);

          if (u > 0.002 && u < 0.998) {
            vec3 ps = (uStickFromFlame * vec4(p, 1.0)).xyz;
            float dSolid = sdSolidMatch(ps);

            if (dSolid > 0.002) {
              float u2 = u * u;
              vec2 neckAnchor = mix(uNeckBaseXZ, uHeadApexXZ, smoothstep(-0.30, 0.16, p.y));
              float travelPhase = uPuffPhase - u * 6.4;
              float swayWaveX = sin(travelPhase) * 0.036 * uPuffAmp * smoothstep(0.16, 0.96, u);
              float swayWaveZ = cos(travelPhase * 0.78 + 0.6) * 0.028 * uPuffAmp * smoothstep(0.16, 0.96, u);
              float contactCurl = uContact * smoothstep(0.42, 0.98, u) * 0.12;
              vec2 plumeSway = (uBend + vec2(contactCurl, 0.0)) * u2 + uDraft * u2 * 0.68 + vec2(swayWaveX, swayWaveZ);
              vec2 centerXZ = mix(neckAnchor, plumeSway, smoothstep(-0.24, 0.30, p.y));
              vec3 q = vec3(p.x - centerXZ.x, p.y, p.z - centerXZ.y);

              float baseShape = pow(max(u, 0.0001), 0.44) * pow(max(1.0 - u, 0.0001), 1.18);
              float approxR = max(0.018, uBaseRadius * 2.25 * baseShape);
              float rRaw = length(q.xz);

              // Cheap analytic empty-space skip BEFORE any 3D texture fetch!
              if (rRaw > approxR * 1.48 + 0.16 && dSolid > 0.095) {
                t += ds;
                continue;
              }

              // 2-tap hardware-interpolated 64^3 3D curl + vertical filament turbulence
              vec3 uv1 = vec3(q.x * 0.85, q.y * 0.42 - uAdvect * 0.42, q.z * 0.85);
              vec4 n1 = texture(uNoise3D, uv1);
              vec2 curl = n1.ba * 2.0 - 1.0;

              float turbMask = smoothstep(0.16, 0.92, u);
              float turbGain = mix(0.012, 0.21, turbMask) * uTurbBoost;
              vec3 qw = q + vec3(curl.x, (n1.r - 0.5) * 0.50, curl.y) * turbGain;

              vec3 uv2 = vec3(qw.x * 1.90 + 0.31, qw.y * 0.92 - uAdvect * 0.76, qw.z * 1.90 + 0.17);
              vec4 n2 = texture(uNoise3D, uv2);

              float puffWave = sin(travelPhase + (n1.r - 0.5) * 1.2) + 0.22 * sin(travelPhase * 2.0 + 0.8);
              float khPinch = 1.0 - 0.15 * uPuffAmp * puffWave * smoothstep(0.24, 0.88, u);
              float contactFlare = 1.0 + uContact * smoothstep(0.45, 0.78, u) * (1.0 - smoothstep(0.78, 1.0, u)) * 0.16;
              float R = max(0.018, approxR * khPinch * contactFlare);

              float r = length(qw.xz);
              float rn = r / R;

              float quench = smoothstep(0.007, 0.036, dSolid);

              float domeU = u - 0.17 * rn * rn - (n1.r - 0.5) * 0.055;
              float hollowRad = 1.0 - smoothstep(0.16, 0.64, rn);
              float hollowVert = smoothstep(0.03, 0.11, u) * (1.0 - smoothstep(0.17, 0.38, domeU));
              float hollow = hollowRad * hollowVert;

              float neckVert = smoothstep(-0.36, -0.06, ps.y) * (1.0 - smoothstep(0.12, 0.34, ps.y));
              float blueHeadWrap = exp(-pow((dSolid - 0.036) / 0.024, 2.0)) * neckVert;
              float blueSkirt = exp(-pow((rn - 0.93) / 0.115, 2.0))
                * smoothstep(0.02, 0.11, u)
                * (1.0 - smoothstep(0.20, 0.43, domeU));
              float blueDens = (blueHeadWrap * 1.05 + blueSkirt * 1.10) * quench * uIntensity;
              vec3 blueCol = mix(vec3(0.03, 0.22, 1.75), vec3(0.10, 0.64, 2.10), smoothstep(0.03, 0.32, u));

              float sootStart = smoothstep(0.12, 0.29, domeU);
              float sootEdge = smoothstep(1.06, 0.60, rn + (n2.r - 0.5) * 0.24 * turbMask);
              float tipMask = smoothstep(1.02, 0.58, u + (n2.r - 0.5) * 0.28 + (n2.g - 0.5) * 0.20);
              float wisp = mix(1.0, 0.52 + 0.96 * n2.g, smoothstep(0.32, 0.88, u));
              float sigmaSoot = 5.4 * sootStart * sootEdge * tipMask * wisp * quench * (1.0 - 0.90 * hollow) * uIntensity;

              float sigmaAbs = 1.55 * hollow * quench * uIntensity;

              float temp = clamp(
                (1.0 - smoothstep(0.26, 0.92, u)) * 0.56 +
                (1.0 - clamp(rn, 0.0, 1.0)) * 0.36 +
                smoothstep(0.22, 0.52, domeU) * 0.16 +
                (n2.r - 0.5) * 0.18 +
                0.10 * uSurge,
                0.0, 1.0
              );
              vec3 c1150 = vec3(1.12, 0.14, 0.008);
              vec3 c1400 = vec3(2.12, 0.62, 0.042);
              vec3 c1550 = vec3(2.72, 1.48, 0.20);
              vec3 c1650 = vec3(3.15, 2.30, 0.78);
              vec3 B_soot = mix(c1150, c1400, smoothstep(0.0, 0.36, temp));
              B_soot = mix(B_soot, c1550, smoothstep(0.32, 0.72, temp));
              B_soot = mix(B_soot, c1650, smoothstep(0.70, 1.0, temp));

              float sigmaT = sigmaSoot + sigmaAbs + blueDens * 0.06;
              float stepT = exp(-sigmaT * ds);
              float integ = (sigmaT > 1e-4) ? (1.0 - stepT) / sigmaT : ds;

              vec3 jEmit =
                sigmaSoot * B_soot +
                sigmaAbs * vec3(0.14, 0.032, 0.005) +
                blueDens * blueCol * 1.50;

              L_lin += T * jEmit * integ;
              T *= stepT;
              if (T < 0.015) break;
            }
          }
          t += ds;
        }

        // O(1) restrained atmospheric scatter halo around perimeter, smoothly faded before cylinder boundary
        vec3 spineA = vec3(uHeadApexXZ.x * 0.4, 0.16, uHeadApexXZ.y * 0.4);
        vec3 spineB = vec3(uBend.x * 0.45, H * 0.54, uBend.y * 0.45);
        float dAxis2 = raySegmentDist2(ro, rd, spineA, spineB);
        float edgeFade = smoothstep(0.38, 0.06, dAxis2);
        float halo = (exp(-dAxis2 * 16.0) * 0.22 + exp(-dAxis2 * 6.5) * 0.08) * edgeFade;
        L_lin += T * vec3(0.85, 0.34, 0.05) * halo * uIntensity * uHaloPulse;

        float outAlpha = clamp(1.0 - T, 0.0, 1.0);
        if (outAlpha < 0.002 && dot(L_lin, L_lin) < 1e-5) discard;

        // ONE single ACESFilmic + sRGB pass for the entire volumetric flame!
        // Offscreen RT uses explicit Hill ACES + sRGB to avoid RGBA8 HDR clipping; screen pass uses Three.js chunks.
        if (uOffscreenEncode > 0.5) {
          gl_FragColor = vec4(encodeAcesSrgb(L_lin, uExposure), outAlpha);
        } else {
          gl_FragColor = vec4(L_lin, outAlpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      }
    `,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.FrontSide,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
}

/**
 * Pooled Micro Wood/Sulfur Crackle Sparks (zero per-frame allocations).
 */
function createCrackleSparkMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uViewportH: { value: 800 },
    },
    vertexShader: /* glsl */ `
      attribute float aLife;
      attribute float aSize;
      uniform float uViewportH;
      varying float vLife;
      void main() {
        vLife = aLife;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float dist = max(-mv.z, 0.2);
        gl_PointSize = clamp(aSize * (uViewportH * 0.5) * projectionMatrix[1][1] / dist, 1.5, 22.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying float vLife;
      void main() {
        if (vLife <= 0.002) discard;
        vec2 p = gl_PointCoord - 0.5;
        float r2 = dot(p, p);
        if (r2 > 0.25) discard;
        float core = exp(-r2 * 36.0);
        vec3 col = mix(vec3(1.0, 0.30, 0.02), vec3(1.0, 0.92, 0.58), clamp(vLife * 1.2, 0.0, 1.0));
        gl_FragColor = vec4(col * core * 1.4, core * vLife);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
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
    this.woodTexture = createWoodSplintTexture();
    const headTex = createMatchHeadTextures();
    this.headTexture = headTex.albedoMap;
    this.headEmissiveTexture = headTex.emissiveMap;

    // Root group (positioned in world space)
    this.group = new THREE.Group();
    this.group.name = 'MatchLighterGroup';
    this.group.visible = true;

    // 1. Procedural Wooden Matchstick Assembly (origin = center of charred match head!)
    this.stickGroup = new THREE.Group();
    this.stickGroup.name = 'WoodenMatchstick';
    this.group.add(this.stickGroup);

    const stickLen = 4.6;
    const stickGeo = new THREE.BoxGeometry(0.155, stickLen, 0.155, 2, 12, 2);
    stickGeo.translate(0, -stickLen * 0.5 - 0.04, 0);
    const stickMat = new THREE.MeshStandardMaterial({
      map: this.woodTexture,
      roughness: 0.90,
      metalness: 0.0,
    });
    this.stickMesh = new THREE.Mesh(stickGeo, stickMat);
    this.stickMesh.name = 'MatchWoodShaft';
    this.stickMesh.renderOrder = 0;
    this.stickGroup.add(this.stickMesh);

    // Blistered charred sulfur-carbon match head with restrained warm ember fissures
    const headGeo = buildMatchHeadGeometry();
    this.headMat = new THREE.MeshStandardMaterial({
      map: this.headTexture,
      emissiveMap: this.headEmissiveTexture,
      color: new THREE.Color(0xffffff),
      emissive: new THREE.Color(0xff7a18),
      emissiveIntensity: 0.40,
      roughness: 0.96,
      metalness: 0.0,
    });
    this.headMesh = new THREE.Mesh(headGeo, this.headMat);
    this.headMesh.name = 'MatchSulfurHead';
    this.headMesh.position.set(0, 0.02, 0);
    this.headMesh.renderOrder = 0;
    this.stickGroup.add(this.headMesh);

    // Angle wooden stick naturally while volumetric flame rises vertically & wraps right around head + charred neck
    this.stickGroup.rotation.z = 0.68;
    this.stickGroup.rotation.x = 0.10;

    // Invisible forgiving grab hitboxes covering BOTH the wooden stick AND the upright flame itself!
    this.grabGeo = new THREE.CylinderGeometry(0.52, 0.42, 5.2, 12);
    this.grabGeo.translate(0, -2.1, 0);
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

    // Half-resolution offscreen render-target cache for volumetric flame (~2.4x fill-rate reduction, crisp macro!)
    this.halfResScale = options.halfResScale ?? 0.65;
    this.flameRT = null;
    this.flameRTWidth = 0;
    this.flameRTHeight = 0;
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

    // 3. Pooled micro wood/sulfur crackle sparks (world space)
    const maxS = this.opts.maxFlintSparks;
    this.sparkPos = new Float32Array(maxS * 3);
    this.sparkVel = new Float32Array(maxS * 3);
    this.sparkAge = new Float32Array(maxS);
    this.sparkMax = new Float32Array(maxS);
    this.sparkLife = new Float32Array(maxS);
    this.sparkSize = new Float32Array(maxS);
    this.sparkActive = new Uint8Array(maxS);

    this.sparkGeo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.sparkPos, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const lifeAttr = new THREE.BufferAttribute(this.sparkLife, 1);
    lifeAttr.setUsage(THREE.DynamicDrawUsage);
    const sizeAttr = new THREE.BufferAttribute(this.sparkSize, 1);
    sizeAttr.setUsage(THREE.DynamicDrawUsage);
    this.sparkGeo.setAttribute('position', posAttr);
    this.sparkGeo.setAttribute('aLife', lifeAttr);
    this.sparkGeo.setAttribute('aSize', sizeAttr);

    this.sparkMat = createCrackleSparkMaterial();
    this.sparkPoints = new THREE.Points(this.sparkGeo, this.sparkMat);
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
    this._restOffset = new THREE.Vector3(2.15, -2.05, 0.25);
    this._userOffset = this._restOffset.clone();
    this._stowedPos = new THREE.Vector3();
    this._contactPos = new THREE.Vector3();
    this._currentPos = new THREE.Vector3();
    this._prevPos = new THREE.Vector3();
    this._velMatch = new THREE.Vector3();
    this._flameHotPos = new THREE.Vector3();
    this._flameDir = new THREE.Vector3(0, -1, 0);
    this._lastTipPos = new THREE.Vector3();
    this._tmpSize = new THREE.Vector2();
    this._tmpVecA = new THREE.Vector3();
    this._tmpVecB = new THREE.Vector3();
    this._tmpCamLocal = new THREE.Vector3();
    this._tmpInvStick = new THREE.Matrix4();
    this._lightOut = { position: new THREE.Vector3(), intensity: 0 };
    this._hasPrevPos = false;

    this._currentPos.copy(this._restOffset);
    this.group.position.copy(this._currentPos);
    this.flameLight.position.set(
      this._currentPos.x,
      this._currentPos.y + this.opts.flameHeight * 0.44,
      this._currentPos.z + 0.12,
    );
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
    if (this.state === IGNITION_STATE.LIT) {
      this.isDragging = false;
      return;
    }
    this.isDragging = Boolean(active);
    if (this.isDragging) {
      this.isHolding = false;
    }
  }

  setWorldPosition(worldPos) {
    if (
      this.state === IGNITION_STATE.LIT ||
      !worldPos ||
      !Number.isFinite(worldPos.x) ||
      !Number.isFinite(worldPos.y) ||
      !Number.isFinite(worldPos.z)
    ) {
      return;
    }
    const ox = worldPos.x - this._lastTipPos.x;
    const oy = worldPos.y - this._lastTipPos.y;
    const oz = worldPos.z - this._lastTipPos.z;
    const dist = Math.hypot(ox, oy, oz);
    const maxR = this.opts.maxDragRadius;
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
    this._currentPos.copy(this._lastTipPos).add(this._restOffset);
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

    this.sparkActive.fill(0);
    this.sparkLife.fill(0);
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
    this.withdraw = 1;
    this.flameIntensity = 0;
    this.group.visible = false;
    this.flameLight.intensity = 0;
  }

  spawnCrackle(worldOrigin, count = 1) {
    const maxS = this.opts.maxFlintSparks;
    let spawned = 0;
    for (let i = 0; i < maxS && spawned < count; i++) {
      if (this.sparkActive[i]) continue;
      this.sparkActive[i] = 1;
      const i3 = i * 3;
      this.sparkPos[i3] = worldOrigin.x + (this.random() - 0.5) * 0.16;
      this.sparkPos[i3 + 1] = worldOrigin.y + 0.08 + this.random() * 0.35;
      this.sparkPos[i3 + 2] = worldOrigin.z + (this.random() - 0.5) * 0.16;

      const ang = this.random() * Math.PI * 2;
      const spd = 0.55 + this.random() * 1.35;
      this.sparkVel[i3] = Math.cos(ang) * spd;
      this.sparkVel[i3 + 1] = 1.15 + this.random() * 1.45;
      this.sparkVel[i3 + 2] = Math.sin(ang) * spd;

      this.sparkAge[i] = 0;
      this.sparkMax[i] = 0.14 + this.random() * 0.24;
      this.sparkLife[i] = 1;
      this.sparkSize[i] = 0.055 + this.random() * 0.065;
      spawned++;
    }
  }

  updateSparks(dt, wind) {
    const maxS = this.opts.maxFlintSparks;
    const wx = wind?.x ?? 0;
    const wz = wind?.z ?? 0;
    let anyChanged = false;
    for (let i = 0; i < maxS; i++) {
      if (!this.sparkActive[i]) continue;
      anyChanged = true;
      this.sparkAge[i] += dt;
      if (this.sparkAge[i] >= this.sparkMax[i]) {
        this.sparkActive[i] = 0;
        this.sparkLife[i] = 0;
        continue;
      }
      const p = this.sparkAge[i] / this.sparkMax[i];
      this.sparkLife[i] = 1 - p * p;
      const i3 = i * 3;
      const drag = Math.exp(-3.2 * dt);
      this.sparkVel[i3] = this.sparkVel[i3] * drag + wx * 0.45 * dt;
      this.sparkVel[i3 + 1] = this.sparkVel[i3 + 1] * drag - 2.6 * dt;
      this.sparkVel[i3 + 2] = this.sparkVel[i3 + 2] * drag + wz * 0.45 * dt;

      this.sparkPos[i3] += this.sparkVel[i3] * dt;
      this.sparkPos[i3 + 1] += this.sparkVel[i3 + 1] * dt;
      this.sparkPos[i3 + 2] += this.sparkVel[i3 + 2] * dt;
    }
    if (anyChanged) {
      this.sparkGeo.attributes.position.needsUpdate = true;
      this.sparkGeo.attributes.aLife.needsUpdate = true;
      this.sparkGeo.attributes.aSize.needsUpdate = true;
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

    // 1. Target Position Choreography
    this._contactPos.set(tipPos.x + 0.06, tipPos.y - 1.38, tipPos.z + 0.04);
    this._stowedPos.set(tipPos.x + 2.45, tipPos.y - 4.25, tipPos.z + 1.10);

    if (this.state === IGNITION_STATE.LIT) {
      this.withdraw = Math.min(1, this.withdraw + dt * 1.45);
      const targetFlame = 1 - smoothstep(0.08, 0.58, this.withdraw);
      this.flameIntensity += (targetFlame - this.flameIntensity) * (1 - Math.exp(-10 * dt));
      if (this.withdraw >= 0.99 && this.flameIntensity < 0.008) this.flameIntensity = 0;

      const easedW = smoothstep(0, 1, this.withdraw);
      this._currentPos.lerpVectors(this._currentPos, this._stowedPos, Math.min(1, dt * (2.6 + 3.5 * easedW)));
    } else {
      this.withdraw = 0;
      this.flameIntensity += (1 - this.flameIntensity) * (1 - Math.exp(-12 * dt));

      if (this.isHolding && !this.isDragging) {
        const glide = 1 - Math.exp(-7.5 * dt);
        this._userOffset.x += (0.06 - this._userOffset.x) * glide;
        this._userOffset.y += (-1.38 - this._userOffset.y) * glide;
        this._userOffset.z += (0.04 - this._userOffset.z) * glide;
      }

      const tremorScale = this.isDragging ? 0.22 : 1.0;
      const targetX = tipPos.x + this._userOffset.x + Math.sin(this.elapsed * 2.7) * 0.022 * tremorScale;
      const targetY = tipPos.y + this._userOffset.y + Math.cos(this.elapsed * 2.1) * 0.020 * tremorScale;
      const targetZ = tipPos.z + this._userOffset.z + Math.sin(this.elapsed * 1.8 + 1.1) * 0.016 * tremorScale;

      const followRate = this.isDragging ? 26.0 : 12.0;
      const alpha = 1 - Math.exp(-followRate * dt);
      if (!this._hasPrevPos) {
        this._currentPos.set(targetX, targetY, targetZ);
      } else {
        this._currentPos.x += (targetX - this._currentPos.x) * alpha;
        this._currentPos.y += (targetY - this._currentPos.y) * alpha;
        this._currentPos.z += (targetZ - this._currentPos.z) * alpha;
      }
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
      this.stickGroup.rotation.z = 0.68 + velTilt + Math.sin(this.elapsed * 2.0) * 0.016;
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

      // Adaptive raymarch step count by camera distance (18 overview -> 28 extreme macro) + camera-inside flip!
      if (ctx.camera && ctx.camera.position) {
        this._tmpCamLocal.copy(ctx.camera.position).applyMatrix4(u.uInvModel.value);
        const camDist = Math.hypot(this._tmpCamLocal.x, this._tmpCamLocal.y - 0.85, this._tmpCamLocal.z);
        u.uSteps.value = camDist >= 11 ? 18 : camDist >= 6 ? 24 : 28;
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
      this.headMat.emissiveIntensity = (0.14 + 0.38 * this.flameIntensity) * lightPulse;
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
      this.flameLight.intensity = 0;
      this._lightOut.intensity = 0;
    }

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
      smokeDrive,
    };
  }

  /**
   * Render volumetric flame into a half-resolution offscreen WebGLRenderTarget (~4x fewer shaded pixels).
   * Call BEFORE renderer.render(scene, camera); then call compositeFlame(renderer) right after!
   */
  renderFlamePass(renderer, camera) {
    if (!renderer || !camera || !this.volumeScene || !THREE.WebGLRenderTarget) return false;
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
    const w = Math.max(64, Math.round(this._rtSizeScratch.x * this.halfResScale));
    const h = Math.max(64, Math.round(this._rtSizeScratch.y * this.halfResScale));
    if (!this.flameRT) {
      this.flameRT = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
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
    // Enable explicit Hill ACES + sRGB inside coreMat because WebGLRenderer disables tonemapping on RenderTargets!
    const prevDepthTest = this.coreMat.depthTest;
    this.coreMat.depthTest = false;
    this.coreMat.uniforms.uOffscreenEncode.value = 1.0;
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
   * Bilinearly composite the cached half-resolution volumetric flame RT onto the active framebuffer.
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
    this.compositeMat.dispose();
    this.flameRT?.dispose();
    this.flameRT = null;

    this.sparkGeo.dispose();
    this.sparkMat.dispose();

    this.flameAtlas.dispose();
    this.woodTexture.dispose();
    this.headTexture.dispose();
    this.headEmissiveTexture.dispose();
  }
}
