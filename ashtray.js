import * as THREE from 'three';
import * as TSL from 'three/tsl';

export const SCENE_LAYOUT = Object.freeze({
  tableY: -2.65,
  ashtrayCenterX: -1.75,
  ashtrayCenterZ: 0.0,
  outerRadius: 3.55,
  innerRimRadius: 3.02,
  innerFloorRadius: 2.62,
  floorY: -2.32,
  floorConcavity: 0.055,
  rimY: -1.35,
  restNotchX: -5.05,
  restNotchY: -0.585,
  maxMoundHeight: 0.72,
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2(ix, iy, seed = 0) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function periodicNoise2(u, v, px, py, seed = 0) {
  const x = u * px;
  const y = v * py;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const w = (a, p) => ((a % p) + p) % p;
  const n00 = hash2(w(ix, px), w(iy, py), seed);
  const n10 = hash2(w(ix + 1, px), w(iy, py), seed);
  const n01 = hash2(w(ix, px), w(iy + 1, py), seed);
  const n11 = hash2(w(ix + 1, px), w(iy + 1, py), seed);
  return (n00 * (1 - sx) + n10 * sx) * (1 - sy) + (n01 * (1 - sx) + n11 * sx) * sy;
}

function periodicFbm2(u, v, px, py, octaves, seed = 0) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = px;
  let fy = py;
  for (let o = 0; o < octaves; o++) {
    sum += amp * periodicNoise2(u, v, fx, fy, seed + o * 53);
    norm += amp;
    amp *= 0.5;
    fx *= 2;
    fy *= 2;
  }
  return sum / Math.max(1e-5, norm);
}

/**
 * Compute rim elevation adjustment around theta (0 = +X, PI = -X) for the sculpted left cigarette cradle.
 * Raises smoothly around -X (theta ≈ PI) up to y = -0.45 with a crisp U-notch saddle at y = -0.585 (z = 0)
 * so the horizontal cigarette (bottom y = -0.580) seats naturally into the ashtray!
 */
function leftCradleRimDelta(theta, rNorm, layout) {
  // Angular distance from -X (theta = PI)
  let dAng = Math.abs(Math.atan2(Math.sin(theta - Math.PI), Math.cos(theta - Math.PI)));
  const lipMask = 1 - smoothstep(0.18, 0.48, dAng);
  if (lipMask <= 1e-4) return 0;

  // Radial taper: peaks across the rim band (rNorm = 0 at inner rim, 1 at outer wall)
  const radMask = smoothstep(0.0, 0.16, rNorm) * (1 - smoothstep(0.86, 1.0, rNorm));
  const peakHeight = (-0.42 - layout.rimY) * lipMask * radMask;

  // U-shaped cylindrical saddle for cigarette barrel (radius ~0.58 at r ≈ 3.00 -> half-angle ~0.205 rad)
  const notchHalfAng = 0.215;
  const u = clamp(dAng / notchHalfAng, 0, 1);
  // Smooth circular-bottom saddle profile
  const notchCarve = u < 1 ? Math.sqrt(Math.max(0, 1 - u * u)) : 0;
  const targetSaddleY = layout.restNotchY;
  const maxNotchDepth = Math.max(0, (-0.42 - targetSaddleY)) * radMask;
  return peakHeight - maxNotchDepth * Math.pow(notchCarve, 0.85);
}

/**
 * Procedural Dark Charcoal Stoneware Ceramic PBR maps (albedo, roughness, bump).
 * Deep matte charcoal basin makes chalky off-white ash pop while satin glazed rim catches warm lamp & flame speculars.
 */
function createStonewareTextures(size = 512) {
  if (typeof document === 'undefined' || !THREE.CanvasTexture) {
    return { map: null, roughnessMap: null, bumpMap: null };
  }
  const makeCanvas = () => {
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    return c;
  };
  const cAlb = makeCanvas();
  const cRgh = makeCanvas();
  const cBmp = makeCanvas();
  const ctxA = cAlb.getContext('2d');
  const ctxR = cRgh.getContext('2d');
  const ctxB = cBmp.getContext('2d');
  const imgA = ctxA.createImageData(size, size);
  const imgR = ctxR.createImageData(size, size);
  const imgB = ctxB.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    const v = y / size; // 0 = bowl center, ~0.52 = inner rim, ~0.68 = outer rim, 1.0 = base bottom
    // Satin glaze band near rim (v in [0.46, 0.78]), matte raw charcoal stoneware inside basin
    const rimGlaze = smoothstep(0.42, 0.54, v) * (1 - smoothstep(0.76, 0.90, v));
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macro = periodicFbm2(u, v, 8, 6, 4, 17);
      const grain = periodicFbm2(u, v, 42, 32, 3, 91);
      const speck = hash2(x, y, 313);
      const wheelRing = 0.5 + 0.5 * Math.sin(v * Math.PI * 56 + macro * 2.2);

      // Base charcoal stoneware (#1b1c20 -> #292a30) with subtle mineral flecks & lathe rings
      let lum = 27 + macro * 13 + (grain - 0.5) * 9 + (wheelRing - 0.5) * 3.5 + rimGlaze * 8;
      if (speck > 0.984) lum += 16; // mineral grit fleck
      else if (speck < 0.025) lum -= 8;
      const r = clamp(Math.round(lum * 0.98), 14, 72);
      const g = clamp(Math.round(lum * 0.99), 14, 74);
      const b = clamp(Math.round(lum * 1.05), 16, 80);

      // Roughness: matte 0.82 inside basin (so ash doesn't get mirror-glare), satin 0.36 on glazed rim
      const rgh = clamp(0.84 - rimGlaze * 0.46 + (grain - 0.5) * 0.10 - (speck > 0.984 ? 0.08 : 0), 0.24, 0.94);
      const rghByte = Math.round(rgh * 255);

      const bmp = clamp(Math.round((0.5 + (grain - 0.5) * 0.6 + (wheelRing - 0.5) * 0.22) * 255), 0, 255);

      const idx = (y * size + x) * 4;
      imgA.data[idx] = r;
      imgA.data[idx + 1] = g;
      imgA.data[idx + 2] = b;
      imgA.data[idx + 3] = 255;

      imgR.data[idx] = rghByte;
      imgR.data[idx + 1] = rghByte;
      imgR.data[idx + 2] = rghByte;
      imgR.data[idx + 3] = 255;

      imgB.data[idx] = bmp;
      imgB.data[idx + 1] = bmp;
      imgB.data[idx + 2] = bmp;
      imgB.data[idx + 3] = 255;
    }
  }

  ctxA.putImageData(imgA, 0, 0);
  ctxR.putImageData(imgR, 0, 0);
  ctxB.putImageData(imgB, 0, 0);

  const map = new THREE.CanvasTexture(cAlb);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(cRgh);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  roughnessMap.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBmp);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.ClampToEdgeWrapping;
  bumpMap.needsUpdate = true;

  return { map, roughnessMap, bumpMap };
}

/**
 * Contact AO radial gradient decal placed flush on tabletop directly under the stoneware ashtray.
 */
function createContactAoMaterial(outerRadius) {
  if (typeof document === 'undefined' || !THREE.CanvasTexture) {
    return new THREE.MeshBasicMaterial({ color: 0x050302, transparent: true, opacity: 0.45, depthWrite: false });
  }
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, half * 0.56, half, half, half);
  grad.addColorStop(0.0, 'rgba(5, 3, 2, 0.78)');
  grad.addColorStop(0.68, 'rgba(6, 4, 2, 0.62)');
  grad.addColorStop(0.84, 'rgba(6, 4, 2, 0.24)');
  grad.addColorStop(1.0, 'rgba(6, 4, 2, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
}

/**
 * Build sculpted stoneware ceramic ashtray geometry centered at local (0, 0, 0) where y = 0 is the tabletop base!
 */
function buildAshtrayGeometry(layout) {
  const segs = 96;
  const hFloor = layout.floorY - layout.tableY; // ~0.33 above tabletop
  const hRim = layout.rimY - layout.tableY;     // ~1.30 above tabletop
  const rInFloor = layout.innerFloorRadius;
  const rInRim = layout.innerRimRadius;
  const rOut = layout.outerRadius;
  const conc = layout.floorConcavity;

  // Profile points [radius, localY, isRimBand (0..1 for cradle sculpting), vCoord]
  const profile = [
    [0.001, hFloor - conc, 0, 0.00],
    [rInFloor * 0.35, hFloor - conc * 0.88, 0, 0.10],
    [rInFloor * 0.70, hFloor - conc * 0.50, 0, 0.20],
    [rInFloor * 0.94, hFloor - conc * 0.12, 0, 0.28],
    [rInFloor, hFloor + 0.02, 0, 0.32],
    [rInFloor + (rInRim - rInFloor) * 0.28, hFloor + (hRim - hFloor) * 0.24, 0, 0.38],
    [rInFloor + (rInRim - rInFloor) * 0.68, hFloor + (hRim - hFloor) * 0.64, 0.18, 0.44],
    [rInRim - 0.04, hRim - 0.08, 0.65, 0.49],
    [rInRim + 0.02, hRim, 0.92, 0.53],
    [rInRim + (rOut - rInRim) * 0.35, hRim + 0.02, 1.0, 0.58],
    [rInRim + (rOut - rInRim) * 0.72, hRim + 0.015, 1.0, 0.63],
    [rOut - 0.05, hRim - 0.04, 0.85, 0.68],
    [rOut, hRim - 0.16, 0.42, 0.73],
    [rOut + 0.02, hRim * 0.58, 0.10, 0.81],
    [rOut - 0.08, 0.22, 0, 0.89],
    [rOut - 0.26, 0.04, 0, 0.94],
    [rOut - 0.42, 0.0, 0, 0.97],
    [0.001, 0.0, 0, 1.00],
  ];

  const rings = profile.length;
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let p = 0; p < rings; p++) {
    const [rad, baseY, rimWeight, v] = profile[p];
    const rNorm = clamp((rad - rInRim) / Math.max(0.01, rOut - rInRim), 0, 1);
    for (let s = 0; s <= segs; s++) {
      const u = s / segs;
      const theta = u * Math.PI * 2;
      const x = Math.cos(theta) * rad;
      const z = Math.sin(theta) * rad;
      let y = baseY;
      if (rimWeight > 0) {
        y += leftCradleRimDelta(theta, rNorm, layout) * rimWeight;
      }
      positions.push(x, y, z);
      uvs.push(u * 2.0, v);
    }
  }

  const stride = segs + 1;
  for (let p = 0; p < rings - 1; p++) {
    for (let s = 0; s < segs; s++) {
      const a = p * stride + s;
      const b = a + 1;
      const c = (p + 1) * stride + s + 1;
      const d = (p + 1) * stride + s;
      indices.push(a, b, c, a, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function toUniformNode(entry, fallback) {
  if (entry && (entry.isNode || entry.isUniformNode || typeof entry.mul === 'function')) {
    return entry;
  }
  const hasWrapper = Boolean(entry && typeof entry === 'object' && 'value' in entry);
  const val = hasWrapper ? entry.value : (entry ?? fallback);
  const node = TSL.uniform(val);
  if (hasWrapper && Object.isExtensible(entry)) {
    const desc = Object.getOwnPropertyDescriptor(entry, 'value');
    if (!desc || desc.configurable) {
      Object.defineProperty(entry, 'value', {
        get() { return node.value; },
        set(v) { node.value = v; },
        enumerable: true,
        configurable: true,
      });
    }
  }
  return node;
}

/**
 * Powdery accumulated ash bed material sharing the exact chalky off-white ash palette & noise with cigarette.js / ash.js.
 */
function createAshBedMaterial(uniforms = {}) {
  const uTipPos = toUniformNode(uniforms.uTipPos, new THREE.Vector3());
  const uSparkLightPos = toUniformNode(uniforms.uSparkLightPos, new THREE.Vector3());
  const uSparkLightIntensity = toUniformNode(uniforms.uSparkLightIntensity, 0);
  const uGlowIntensity = toUniformNode(uniforms.uGlowIntensity, 1.0);

  const hash31 = TSL.Fn(([pIn]) => {
    const p0 = TSL.fract(pIn.mul(0.1031)).toVar();
    const d = TSL.dot(p0, TSL.vec3(p0.y, p0.z, p0.x).add(33.33));
    const p = p0.add(TSL.vec3(d, d, d)).toVar();
    return TSL.fract(p.x.add(p.y).mul(p.z));
  });
  hash31.setLayout?.({
    name: 'bedHash31',
    type: 'float',
    inputs: [{ name: 'pIn', type: 'vec3' }],
  });

  const noise3D = TSL.Fn(([pIn]) => {
    const i = TSL.floor(pIn).toVar();
    const f0 = TSL.fract(pIn).toVar();
    const f = f0.mul(f0).mul(TSL.vec3(3.0, 3.0, 3.0).sub(f0.mul(2.0))).toVar();

    const n000 = hash31(i);
    const n100 = hash31(i.add(TSL.vec3(1.0, 0.0, 0.0)));
    const n010 = hash31(i.add(TSL.vec3(0.0, 1.0, 0.0)));
    const n110 = hash31(i.add(TSL.vec3(1.0, 1.0, 0.0)));
    const n001 = hash31(i.add(TSL.vec3(0.0, 0.0, 1.0)));
    const n101 = hash31(i.add(TSL.vec3(1.0, 0.0, 1.0)));
    const n011 = hash31(i.add(TSL.vec3(0.0, 1.0, 1.0)));
    const n111 = hash31(i.add(TSL.vec3(1.0, 1.0, 1.0)));

    const nx00 = TSL.mix(n000, n100, f.x);
    const nx10 = TSL.mix(n010, n110, f.x);
    const nx01 = TSL.mix(n001, n101, f.x);
    const nx11 = TSL.mix(n011, n111, f.x);

    const nxy0 = TSL.mix(nx00, nx10, f.y);
    const nxy1 = TSL.mix(nx01, nx11, f.y);

    return TSL.mix(nxy0, nxy1, f.z);
  });
  noise3D.setLayout?.({
    name: 'bedNoise3D',
    type: 'float',
    inputs: [{ name: 'pIn', type: 'vec3' }],
  });

  const fbm = TSL.Fn(([pIn]) => {
    const p0 = pIn.toVar();
    const n0 = noise3D(p0).mul(0.5);
    const p1 = p0.mul(2.1).toVar();
    const n1 = noise3D(p1).mul(0.25);
    const p2 = p1.mul(2.1).toVar();
    const n2 = noise3D(p2).mul(0.125);
    const p3 = p2.mul(2.1).toVar();
    const n3 = noise3D(p3).mul(0.0625);
    return n0.add(n1).add(n2).add(n3);
  });
  fbm.setLayout?.({
    name: 'bedFbm',
    type: 'float',
    inputs: [{ name: 'pIn', type: 'vec3' }],
  });

  const computeBedHeight = TSL.Fn(([worldPos]) => {
    const nCoord = worldPos.mul(12.5).toVar();
    const nBase = fbm(nCoord);
    const nFine = noise3D(nCoord.mul(4.2));
    return nBase.mul(0.62).add(nFine.mul(0.38));
  });
  computeBedHeight.setLayout?.({
    name: 'bedHeight',
    type: 'float',
    inputs: [{ name: 'worldPos', type: 'vec3' }],
  });

  const vBedDepth = TSL.varying(TSL.attribute('aDepth', 'float'), 'vBedDepth');
  const bedWorldPos = TSL.positionWorld;
  const bedWorldNorm = TSL.normalWorld;
  const h1Node = computeBedHeight(bedWorldPos);

  const mat = new THREE.MeshStandardNodeMaterial({
    roughness: 0.98,
    metalness: 0.0,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  mat.colorNode = TSL.Fn(() => {
    const nCoord = bedWorldPos.mul(12.5).toVar();
    const h1 = h1Node.toVar();
    const speck = hash31(TSL.floor(bedWorldPos.mul(42.0)));
    const crackNet = TSL.float(1.0).sub(
      TSL.abs(fbm(nCoord.mul(TSL.vec3(1.8, 2.2, 1.8))).sub(0.5)).mul(2.0),
    );
    const deepCrack = TSL.smoothstep(0.78, 0.96, crackNet);

    // Cool-neutral chalky cigarette ash albedo (counterbalances warm desk lamp so it matches ash.js chunks!)
    const ashDark = TSL.vec3(0.11, 0.115, 0.125);
    const ashMid = TSL.vec3(0.35, 0.365, 0.39);
    const ashLight = TSL.vec3(0.68, 0.70, 0.73);

    let col = TSL.mix(ashDark, ashMid, TSL.smoothstep(0.18, 0.54, h1));
    col = TSL.mix(col, ashLight, TSL.smoothstep(0.48, 0.78, h1).mul(0.88));
    col = col.mul(TSL.mix(TSL.float(0.76), TSL.float(1.04), TSL.smoothstep(0.005, 0.055, vBedDepth)));
    col = TSL.mix(col, TSL.vec3(0.055, 0.058, 0.062), deepCrack.mul(0.38));
    col = TSL.select(speck.greaterThan(0.90), col.mul(0.48), col);
    return col;
  })();

  mat.opacityNode = TSL.Fn(() => {
    // Soft organic powdery alpha feather so ash bed fades smoothly onto dark ceramic with zero hard polygon edges!
    const edgeFeather = TSL.smoothstep(
      0.0025,
      0.036,
      vBedDepth.mul(TSL.float(0.68).add(h1Node.mul(0.64))),
    ).toVar();
    TSL.If(edgeFeather.lessThan(0.015), () => {
      TSL.Discard();
    });
    return edgeFeather.mul(0.96);
  })();

  mat.emissiveNode = TSL.Fn(() => {
    const nLen = TSL.length(bedWorldNorm);
    const N = TSL.select(nLen.greaterThan(1e-5), bedWorldNorm.div(nLen), TSL.vec3(0.0, 1.0, 0.0)).toVar();

    const toTip = uTipPos.sub(bedWorldPos).toVar();
    const tipDist = TSL.length(toTip).toVar();
    const tipAtten = TSL.float(1.0).div(TSL.float(1.0).add(tipDist.mul(tipDist).mul(1.45)));
    const tipFace = TSL.max(TSL.float(0.0), TSL.dot(N, toTip.div(TSL.max(tipDist, 0.001))));
    const tipBounce = TSL.vec3(0.95, 0.24, 0.03)
      .mul(tipAtten)
      .mul(tipFace)
      .mul(TSL.min(uGlowIntensity, 1.2))
      .mul(0.22);

    const toSpark = uSparkLightPos.sub(bedWorldPos).toVar();
    const spDist = TSL.length(toSpark).toVar();
    const spAtten = TSL.float(1.0).div(TSL.float(1.0).add(spDist.mul(spDist).mul(1.8)));
    const spFace = TSL.max(TSL.float(0.0), TSL.dot(N, toSpark.div(TSL.max(spDist, 0.001))));
    const spBounce = TSL.vec3(1.0, 0.42, 0.08)
      .mul(spAtten)
      .mul(spFace)
      .mul(TSL.min(uSparkLightIntensity, 1.35))
      .mul(0.18);

    return tipBounce.add(spBounce);
  })();

  mat.uniforms = {
    uTipPos,
    uSparkLightPos,
    uSparkLightIntensity,
    uGlowIntensity,
  };
  return mat;
}

/**
 * AshtrayCollider — Analytical concave stoneware bowl + wall + rim + wooden table collider
 * paired with a 17x17 Cartesian heightfield (angle-of-repose relaxation) and a 241-vert polar ash bed mesh!
 */
export class AshtrayCollider {
  constructor(layout = SCENE_LAYOUT) {
    this.layout = { ...SCENE_LAYOUT, ...layout };
    this.gridN = 17;
    this.halfSpan = this.layout.innerRimRadius * 0.98;
    this.cellSize = (this.halfSpan * 2) / (this.gridN - 1);
    this.heights = new Float32Array(this.gridN * this.gridN);
    this.totalVolume = 0;
    this.moundDirty = false;

    this.bedRings = 18;
    this.bedSectors = 48;
    this.bedUniforms = {
      uTipPos: TSL.uniform(new THREE.Vector3()),
      uSparkLightPos: TSL.uniform(new THREE.Vector3()),
      uSparkLightIntensity: TSL.uniform(0),
      uGlowIntensity: TSL.uniform(1.0),
    };

    const { geometry, baseLocalXZ } = this.buildPolarBedGeometry();
    this.bedGeometry = geometry;
    this.bedLocalXZ = baseLocalXZ;
    this.bedMaterial = createAshBedMaterial(this.bedUniforms);
    this.bedMesh = new THREE.Mesh(this.bedGeometry, this.bedMaterial);
    this.bedMesh.name = 'AshtrayAshBed';
    this.bedMesh.position.set(this.layout.ashtrayCenterX, 0, this.layout.ashtrayCenterZ);
    this.bedMesh.receiveShadow = true;
    this.bedMesh.castShadow = false;
    this.bedMesh.renderOrder = 1;
    this.bedMesh.visible = false;
  }

  buildPolarBedGeometry() {
    const rings = this.bedRings;
    const sectors = this.bedSectors;
    const maxR = this.layout.innerFloorRadius + 0.14;
    const vertCount = 1 + rings * sectors;
    const pos = new Float32Array(vertCount * 3);
    const depths = new Float32Array(vertCount);
    const localXZ = new Float32Array(vertCount * 2);
    const indices = [];

    const yCenter = this.bowlFloorY(0) + 0.004;
    pos[0] = 0;
    pos[1] = yCenter;
    pos[2] = 0;
    localXZ[0] = 0;
    localXZ[1] = 0;

    let vi = 1;
    for (let r = 1; r <= rings; r++) {
      const frac = r / rings;
      const rad = maxR * frac;
      const baseY = this.bowlFloorY(rad) + 0.004;
      for (let s = 0; s < sectors; s++) {
        const ang = (s / sectors) * Math.PI * 2;
        const lx = Math.cos(ang) * rad;
        const lz = Math.sin(ang) * rad;
        pos[vi * 3] = lx;
        pos[vi * 3 + 1] = baseY;
        pos[vi * 3 + 2] = lz;
        localXZ[vi * 2] = lx;
        localXZ[vi * 2 + 1] = lz;
        vi++;
      }
    }

    // Center fan
    for (let s = 0; s < sectors; s++) {
      const next = (s + 1) % sectors;
      indices.push(0, 1 + next, 1 + s);
    }
    // Concentric quads
    for (let r = 1; r < rings; r++) {
      const ringA = 1 + (r - 1) * sectors;
      const ringB = 1 + r * sectors;
      for (let s = 0; s < sectors; s++) {
        const next = (s + 1) % sectors;
        const a = ringA + s;
        const b = ringA + next;
        const c = ringB + next;
        const d = ringB + s;
        indices.push(a, b, c, a, c, d);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute('aDepth', new THREE.BufferAttribute(depths, 1));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return { geometry, baseLocalXZ: localXZ };
  }

  bowlFloorY(r) {
    const t = clamp(r / Math.max(0.01, this.layout.innerFloorRadius), 0, 1);
    return this.layout.floorY - this.layout.floorConcavity * (1 - t * t);
  }

  innerWallRadiusAtY(y) {
    const t = clamp((y - this.layout.floorY) / Math.max(0.01, this.layout.rimY - this.layout.floorY), 0, 1);
    return this.layout.innerFloorRadius + (this.layout.innerRimRadius - this.layout.innerFloorRadius) * t;
  }

  sampleMoundHeight(wx, wz) {
    if (this.totalVolume <= 1e-6) return 0;
    const lx = wx - this.layout.ashtrayCenterX;
    const lz = wz - this.layout.ashtrayCenterZ;
    const r = Math.hypot(lx, lz);
    if (r >= this.layout.innerRimRadius) return 0;
    const N = this.gridN;
    const gx = clamp(((lx + this.halfSpan) / (this.halfSpan * 2)) * (N - 1), 0, N - 1.0001);
    const gz = clamp(((lz + this.halfSpan) / (this.halfSpan * 2)) * (N - 1), 0, N - 1.0001);
    const x0 = Math.floor(gx);
    const z0 = Math.floor(gz);
    const x1 = Math.min(N - 1, x0 + 1);
    const z1 = Math.min(N - 1, z0 + 1);
    const tx = gx - x0;
    const tz = gz - z0;
    const h00 = this.heights[z0 * N + x0];
    const h10 = this.heights[z0 * N + x1];
    const h01 = this.heights[z1 * N + x0];
    const h11 = this.heights[z1 * N + x1];
    return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
  }

  sampleMoundGradient(wx, wz, out) {
    const eps = this.cellSize * 0.65;
    const hx1 = this.sampleMoundHeight(wx + eps, wz);
    const hx0 = this.sampleMoundHeight(wx - eps, wz);
    const hz1 = this.sampleMoundHeight(wx, wz + eps);
    const hz0 = this.sampleMoundHeight(wx, wz - eps);
    out.dx = (hx1 - hx0) / (2 * eps);
    out.dz = (hz1 - hz0) / (2 * eps);
    return out;
  }

  /**
   * Deposit ash volume at world (wx, wz) into the 17x17 basin heightfield with local angle-of-repose relaxation (~33°).
   */
  depositAsh(wx, wz, volume, isCompaction = false) {
    if (!Number.isFinite(wx) || !Number.isFinite(wz) || !Number.isFinite(volume) || volume <= 0) return;
    const lx = wx - this.layout.ashtrayCenterX;
    const lz = wz - this.layout.ashtrayCenterZ;
    const r = Math.hypot(lx, lz);
    if (r > this.layout.innerFloorRadius + 0.18) return;

    const N = this.gridN;
    const gx = ((lx + this.halfSpan) / (this.halfSpan * 2)) * (N - 1);
    const gz = ((lz + this.halfSpan) / (this.halfSpan * 2)) * (N - 1);
    const cx = Math.round(clamp(gx, 1, N - 2));
    const cz = Math.round(clamp(gz, 1, N - 2));

    // Convert abstract chunk volume into realistic powdery mound delta (compaction transfers fuller height)
    const gain = isCompaction ? 0.55 : 0.30;
    const addH = clamp(volume * gain, 0.004, 0.09);
    const maxR = this.layout.innerFloorRadius + 0.12;
    const maxH = this.layout.maxMoundHeight;

    // 3x3 Gaussian splat
    const kernel = [
      [0.06, 0.12, 0.06],
      [0.12, 0.28, 0.12],
      [0.06, 0.12, 0.06],
    ];
    for (let dz = -1; dz <= 1; dz++) {
      const iz = cz + dz;
      if (iz < 0 || iz >= N) continue;
      const cellZ = -this.halfSpan + iz * this.cellSize;
      for (let dx = -1; dx <= 1; dx++) {
        const ix = cx + dx;
        if (ix < 0 || ix >= N) continue;
        const cellX = -this.halfSpan + ix * this.cellSize;
        const cellR = Math.hypot(cellX, cellZ);
        if (cellR > maxR) continue;
        const edgeDamp = 1 - smoothstep(maxR * 0.78, maxR, cellR);
        const idx = iz * N + ix;
        this.heights[idx] = Math.min(maxH, this.heights[idx] + addH * kernel[dz + 1][dx + 1] * 3.4 * edgeDamp);
      }
    }

    // 3 local avalanche relaxation passes enforcing ~33° angle of repose (delta <= 0.65 * cellSize)
    const maxSlopeDelta = this.cellSize * 0.65;
    const minZ = Math.max(1, cz - 3);
    const maxZ = Math.min(N - 2, cz + 3);
    const minX = Math.max(1, cx - 3);
    const maxX = Math.min(N - 2, cx + 3);
    const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];

    for (let pass = 0; pass < 3; pass++) {
      for (let iz = minZ; iz <= maxZ; iz++) {
        for (let ix = minX; ix <= maxX; ix++) {
          const idx = iz * N + ix;
          const h = this.heights[idx];
          if (h <= 0.002) continue;
          for (let d = 0; d < 4; d++) {
            const nx = ix + dirs[d][0];
            const nz = iz + dirs[d][1];
            const nCellX = -this.halfSpan + nx * this.cellSize;
            const nCellZ = -this.halfSpan + nz * this.cellSize;
            if (Math.hypot(nCellX, nCellZ) > maxR) continue;
            const nIdx = nz * N + nx;
            const diff = h - this.heights[nIdx];
            if (diff > maxSlopeDelta) {
              const flow = (diff - maxSlopeDelta) * 0.24;
              this.heights[idx] -= flow;
              this.heights[nIdx] = Math.min(maxH, this.heights[nIdx] + flow);
            }
          }
        }
      }
    }

    this.totalVolume += volume;
    this.moundDirty = true;
  }

  /**
   * Rebuild polar ash bed mesh vertices ONLY when dirty (zero CPU/GPU work when ash is stationary!).
   */
  syncBedMesh() {
    if (!this.moundDirty) return;
    this.moundDirty = false;
    if (this.totalVolume <= 1e-6) {
      this.bedMesh.visible = false;
      return;
    }
    this.bedMesh.visible = true;
    const posAttr = this.bedGeometry.attributes.position;
    const depthAttr = this.bedGeometry.attributes.aDepth;
    const arr = posAttr.array;
    const dArr = depthAttr.array;
    const cx = this.layout.ashtrayCenterX;
    const cz = this.layout.ashtrayCenterZ;
    const maxR = this.layout.innerFloorRadius + 0.14;
    const vertCount = posAttr.count;

    for (let i = 0; i < vertCount; i++) {
      const lx = this.bedLocalXZ[i * 2];
      const lz = this.bedLocalXZ[i * 2 + 1];
      const r = Math.hypot(lx, lz);
      const edgeTaper = 1 - smoothstep(maxR * 0.84, maxR, r);
      const h = this.sampleMoundHeight(cx + lx, cz + lz) * edgeTaper;
      // Micro organic grain roughness on the mound surface
      const micro = (Math.sin(lx * 13.7 + lz * 9.3) * Math.cos(lz * 15.1 - lx * 8.4)) * 0.008 * Math.min(1, h * 18);
      const baseFloor = this.bowlFloorY(r);
      // Keep vertices cleanly flush above concave ceramic floor; powdery alpha feather handles outer boundary!
      arr[i * 3 + 1] = baseFloor + 0.004 + h + micro;
      dArr[i] = h;
    }
    posAttr.needsUpdate = true;
    depthAttr.needsUpdate = true;
    this.bedGeometry.computeVertexNormals();
  }

  syncLighting(tipPos, sparkLightPos, sparkLightIntensity, glowIntensity) {
    if (tipPos) this.bedUniforms.uTipPos.value.copy(tipPos);
    if (sparkLightPos) this.bedUniforms.uSparkLightPos.value.copy(sparkLightPos);
    if (Number.isFinite(sparkLightIntensity)) this.bedUniforms.uSparkLightIntensity.value = sparkLightIntensity;
    if (Number.isFinite(glowIntensity)) this.bedUniforms.uGlowIntensity.value = glowIntensity;
  }

  clearAshBed() {
    this.heights.fill(0);
    this.totalVolume = 0;
    this.moundDirty = false;
    this.bedMesh.visible = false;
    const posAttr = this.bedGeometry.attributes.position;
    const depthAttr = this.bedGeometry.attributes.aDepth;
    if (posAttr && depthAttr) {
      const arr = posAttr.array;
      const dArr = depthAttr.array;
      for (let i = 0; i < posAttr.count; i++) {
        const lx = this.bedLocalXZ[i * 2];
        const lz = this.bedLocalXZ[i * 2 + 1];
        arr[i * 3 + 1] = this.bowlFloorY(Math.hypot(lx, lz)) + 0.004;
        dArr[i] = 0;
      }
      posAttr.needsUpdate = true;
      depthAttr.needsUpdate = true;
    }
  }

  dispose() {
    this.bedMesh.removeFromParent();
    this.bedGeometry.dispose();
    this.bedMaterial.dispose();
  }
}

/**
 * Create the complete Dark Charcoal Stoneware Ashtray assembly (mesh + contact AO + analytical collider + powdery ash bed).
 */
export function createAshtray(scene, layoutOverrides = {}) {
  const layout = { ...SCENE_LAYOUT, ...layoutOverrides };
  const group = new THREE.Group();
  group.name = 'CeramicAshtrayGroup';

  const textures = createStonewareTextures(512);
  const trayGeo = buildAshtrayGeometry(layout);
  const trayMat = new THREE.MeshStandardMaterial({
    color: textures.map ? 0xffffff : 0x222328,
    map: textures.map,
    roughnessMap: textures.roughnessMap,
    bumpMap: textures.bumpMap,
    bumpScale: 0.022,
    roughness: 1.0,
    metalness: 0.06,
  });

  const trayMesh = new THREE.Mesh(trayGeo, trayMat);
  trayMesh.name = 'StonewareAshtrayMesh';
  trayMesh.position.set(layout.ashtrayCenterX, layout.tableY, layout.ashtrayCenterZ);
  trayMesh.castShadow = true;
  trayMesh.receiveShadow = true;
  group.add(trayMesh);

  // Soft contact AO decal flush on tabletop underneath the ashtray
  const aoGeo = new THREE.PlaneGeometry(layout.outerRadius * 2.42, layout.outerRadius * 2.42);
  const aoMat = createContactAoMaterial(layout.outerRadius);
  const aoMesh = new THREE.Mesh(aoGeo, aoMat);
  aoMesh.name = 'AshtrayContactAO';
  aoMesh.rotation.x = -Math.PI / 2;
  aoMesh.position.set(layout.ashtrayCenterX, layout.tableY + 0.004, layout.ashtrayCenterZ);
  aoMesh.renderOrder = 0;
  group.add(aoMesh);

  const collider = new AshtrayCollider(layout);
  group.add(collider.bedMesh);

  if (scene) scene.add(group);

  return {
    group,
    trayMesh,
    aoMesh,
    collider,
    layout,
    dispose() {
      group.removeFromParent();
      trayGeo.dispose();
      trayMat.dispose();
      textures.map?.dispose?.();
      textures.roughnessMap?.dispose?.();
      textures.bumpMap?.dispose?.();
      aoGeo.dispose();
      aoMat.map?.dispose?.();
      aoMat.dispose();
      collider.dispose();
    },
  };
}
