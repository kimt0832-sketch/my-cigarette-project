import * as THREE from 'three';
import * as TSL from 'three/tsl';

export const ASH_STYLES = Object.freeze({
  random: 'Ngẫu nhiên (All 4)',
  crust: 'Mảnh vỏ vỡ (Crust Shards)',
  cluster: 'Vỡ vụn theo chùm (Crumble)',
  eroded: 'Mẩu gãy khuyết (Eroded)',
  flakes: 'Vảy cháy bay gió (Flakes)',
});

const RANDOM_STYLE_POOL = ['crust', 'cluster', 'eroded', 'flakes'];

const SHARD_COUNT = 56;
const CLUMP_COUNT = 104;
const ERODED_COUNT = 32;
const FLAKE_COUNT = 96;

function hash3(x, y, z, seed = 0) {
  let h =
    Math.imul(x, 374761393) ^
    Math.imul(y, 668265263) ^
    Math.imul(z, 2147483647) ^
    Math.imul(seed, 1597334677);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const fade = t => t * t * (3 - 2 * t);
const lerp = (a, b, t) => a + (b - a) * t;

function noise3(x, y, z, seed = 0) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const u = fade(x - xi);
  const v = fade(y - yi);
  const w = fade(z - zi);
  const c = (dx, dy, dz) => hash3(xi + dx, yi + dy, zi + dz, seed);
  return lerp(
    lerp(lerp(c(0, 0, 0), c(1, 0, 0), u), lerp(c(0, 1, 0), c(1, 1, 0), u), v),
    lerp(lerp(c(0, 0, 1), c(1, 0, 1), u), lerp(c(0, 1, 1), c(1, 1, 1), u), v),
    w,
  );
}

function smoothstepRange(edge0, edge1, x) {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// 1) Curved hollow crescent crust shard (broken ash shell, NOT a full cylinder).
function buildCrustShardGeometry(seed) {
  const arcSegs = 9;
  const lenSegs = 6;
  const arcSpan = Math.PI * 0.78; // ~140 deg crescent shell
  const positions = [];
  const indices = [];

  const pushV = (x, y, z) => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    return idx;
  };

  const outerGrid = [];
  const innerGrid = [];
  for (let i = 0; i <= lenSegs; i++) {
    const u = i / lenSegs;
    const baseX = -0.5 + u;
    const endTaper = 1 - Math.pow(Math.abs(u * 2 - 1), 2.4) * 0.14;
    const oRow = [];
    const iRow = [];
    for (let j = 0; j <= arcSegs; j++) {
      const v = j / arcSegs;
      const ang = (v - 0.5) * arcSpan;
      const cy = Math.cos(ang);
      const cz = Math.sin(ang);
      const n1 = noise3(baseX * 11, cy * 11, cz * 11, seed);
      const n2 = noise3(baseX * 23, cy * 23, cz * 23, seed + 19);
      const edgeFade = Math.sin(v * Math.PI);
      const xJag = (n1 - 0.5) * (i === 0 || i === lenSegs ? 0.34 : 0.12) + (n2 - 0.5) * 0.08;
      const rOuter = (0.86 + n1 * 0.18) * endTaper;
      const thickness = (0.24 + n2 * 0.22) * (0.45 + 0.55 * edgeFade);
      const rInner = Math.max(0.28, rOuter - thickness);
      const twist = (u - 0.5) * 0.18;
      const oy = Math.cos(ang + twist) * rOuter;
      const oz = Math.sin(ang + twist) * rOuter;
      const iy = Math.cos(ang + twist) * rInner;
      const iz = Math.sin(ang + twist) * rInner;
      oRow.push(pushV(baseX + xJag, oy, oz));
      iRow.push(pushV(baseX + xJag * 0.85, iy, iz));
    }
    outerGrid.push(oRow);
    innerGrid.push(iRow);
  }

  for (let i = 0; i < lenSegs; i++) {
    for (let j = 0; j < arcSegs; j++) {
      const a = outerGrid[i][j];
      const b = outerGrid[i][j + 1];
      const c = outerGrid[i + 1][j + 1];
      const d = outerGrid[i + 1][j];
      indices.push(a, d, c, a, c, b);

      const ia = innerGrid[i][j];
      const ib = innerGrid[i][j + 1];
      const ic = innerGrid[i + 1][j + 1];
      const id = innerGrid[i + 1][j];
      indices.push(ia, ic, id, ia, ib, ic);
    }
  }

  // Seal both arc edges (j = 0 and j = arcSegs) and both fractured ends (i = 0 and i = lenSegs).
  for (let i = 0; i < lenSegs; i++) {
    indices.push(outerGrid[i][0], innerGrid[i][0], innerGrid[i + 1][0]);
    indices.push(outerGrid[i][0], innerGrid[i + 1][0], outerGrid[i + 1][0]);

    indices.push(outerGrid[i][arcSegs], outerGrid[i + 1][arcSegs], innerGrid[i + 1][arcSegs]);
    indices.push(outerGrid[i][arcSegs], innerGrid[i + 1][arcSegs], innerGrid[i][arcSegs]);
  }
  for (let j = 0; j < arcSegs; j++) {
    indices.push(outerGrid[0][j], outerGrid[0][j + 1], innerGrid[0][j + 1]);
    indices.push(outerGrid[0][j], innerGrid[0][j + 1], innerGrid[0][j]);

    indices.push(outerGrid[lenSegs][j], innerGrid[lenSegs][j + 1], outerGrid[lenSegs][j + 1]);
    indices.push(outerGrid[lenSegs][j], innerGrid[lenSegs][j], innerGrid[lenSegs][j + 1]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// 2) Irregular porous angular ash lump / nugget (subdivided deformed icosahedron).
function buildJaggedClumpGeometry(seed) {
  const phi = (1 + Math.sqrt(5)) * 0.5;
  const verts = [
    [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
    [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
    [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1],
  ].map(([x, y, z]) => {
    const l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
  });
  let faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];

  // One midpoint subdivision -> 42 verts, 80 crisp irregular faces.
  const midCache = new Map();
  const mid = (a, b) => {
    const key = a < b ? `${a}_${b}` : `${b}_${a}`;
    if (midCache.has(key)) return midCache.get(key);
    const va = verts[a];
    const vb = verts[b];
    const mx = va[0] + vb[0];
    const my = va[1] + vb[1];
    const mz = va[2] + vb[2];
    const l = Math.hypot(mx, my, mz) || 1;
    const idx = verts.length;
    verts.push([mx / l, my / l, mz / l]);
    midCache.set(key, idx);
    return idx;
  };
  const nextFaces = [];
  for (const [a, b, c] of faces) {
    const ab = mid(a, b);
    const bc = mid(b, c);
    const ca = mid(c, a);
    nextFaces.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
  }
  faces = nextFaces;

  const positions = new Float32Array(verts.length * 3);
  for (let i = 0; i < verts.length; i++) {
    const [nx, ny, nz] = verts[i];
    const n1 = noise3(nx * 5.2, ny * 5.2, nz * 5.2, seed);
    const n2 = noise3(nx * 11.5, ny * 11.5, nz * 11.5, seed + 41);
    // Asymmetric cavity bite + jagged ridge so it looks fractured and porous.
    const bite = Math.max(0, nx * 0.55 + ny * 0.45 - 0.15) * 0.42;
    const r = Math.max(0.36, 0.62 + n1 * 0.46 + (n2 - 0.5) * 0.24 - bite);
    positions[i * 3] = nx * r * 0.68;
    positions[i * 3 + 1] = ny * r * 0.58;
    positions[i * 3 + 2] = nz * r * 0.78;
  }

  const indices = [];
  for (const [a, b, c] of faces) indices.push(a, b, c);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// 3) Heavily eroded, notched, diagonal-sheared ash knuckle (non-cylindrical silhouette).
function buildErodedChunkGeometry(seed) {
  const radialSegs = 20;
  const lengthSegs = 7;
  const positions = [];
  const indices = [];
  const pushV = (x, y, z) => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    return idx;
  };

  const ringStarts = [];
  for (let i = 0; i <= lengthSegs; i++) {
    const t = i / lengthSegs;
    const baseX = -0.5 + t;
    // Asymmetric pinched taper toward the burnt tip.
    const waist = 1.0 - 0.18 * Math.sin(t * Math.PI) - 0.16 * t;
    ringStarts.push(positions.length / 3);
    for (let j = 0; j < radialSegs; j++) {
      const ang = (j / radialSegs) * Math.PI * 2;
      const cy = Math.cos(ang);
      const cz = Math.sin(ang);
      const n1 = noise3(baseX * 10, cy * 10, cz * 10, seed);
      const n2 = noise3(baseX * 22, cy * 22, cz * 22, seed + 29);
      // Deep eroded side-notch & diagonal shear so ends never look flat/cylindrical.
      const notch1 = Math.max(0, Math.cos(ang - 1.1) * Math.sin(t * Math.PI)) * 0.44;
      const notch2 = Math.max(0, Math.cos(ang + 2.3) * t) * 0.36;
      const r = Math.max(0.32, waist * (0.76 + n1 * 0.30 + (n2 - 0.5) * 0.16 - notch1 - notch2));
      const bevelX = cy * (t < 0.5 ? 0.22 : -0.18) + cz * 0.12;
      const endJag = i === 0 || i === lengthSegs ? (n1 - 0.5) * 0.32 : (n2 - 0.5) * 0.08;
      const sagY = -t * t * 0.14;
      pushV(baseX + bevelX * (i === 0 || i === lengthSegs ? 1 : 0.45) + endJag, cy * r + sagY, cz * r);
    }
  }

  for (let i = 0; i < lengthSegs; i++) {
    const r0 = ringStarts[i];
    const r1 = ringStarts[i + 1];
    for (let j = 0; j < radialSegs; j++) {
      const jn = (j + 1) % radialSegs;
      indices.push(r0 + j, r1 + j, r1 + jn, r0 + j, r1 + jn, r0 + jn);
    }
  }

  // Concave rough end caps.
  const capEnd = (ringStart, xCenter, yCenter, outwardNegX) => {
    const cIdx = pushV(xCenter, yCenter, 0);
    for (let j = 0; j < radialSegs; j++) {
      const jn = (j + 1) % radialSegs;
      if (outwardNegX) indices.push(ringStart + j, ringStart + jn, cIdx);
      else indices.push(ringStart + j, cIdx, ringStart + jn);
    }
  };
  capEnd(ringStarts[0], -0.44, 0, true);
  capEnd(ringStarts[lengthSegs], 0.40, -0.14, false);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// 4) Thin curled papery burnt-ash flake / petal.
function buildCurledFlakeGeometry(seed) {
  const segU = 4;
  const segV = 4;
  const positions = [];
  const indices = [];
  const pushV = (x, y, z) => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    return idx;
  };
  const top = [];
  const bot = [];
  for (let i = 0; i <= segU; i++) {
    const u = i / segU - 0.5;
    const tRow = [];
    const bRow = [];
    for (let j = 0; j <= segV; j++) {
      const v = j / segV - 0.5;
      const n = noise3(u * 12, v * 12, 0.5, seed);
      const rad = Math.hypot(u, v);
      const squeeze = 1 - Math.min(0.42, rad * 0.65);
      const x = u * 1.15 * squeeze + (n - 0.5) * 0.14;
      const z = v * 0.95 * squeeze + (n - 0.5) * 0.14;
      const curlY = (u * u * 0.48 - v * v * 0.28) + (n - 0.5) * 0.08;
      const thick = 0.065 * (0.55 + 0.45 * (1 - rad));
      tRow.push(pushV(x, curlY + thick, z));
      bRow.push(pushV(x, curlY - thick, z));
    }
    top.push(tRow);
    bot.push(bRow);
  }
  for (let i = 0; i < segU; i++) {
    for (let j = 0; j < segV; j++) {
      indices.push(top[i][j], top[i + 1][j], top[i + 1][j + 1], top[i][j], top[i + 1][j + 1], top[i][j + 1]);
      indices.push(bot[i][j], bot[i + 1][j + 1], bot[i + 1][j], bot[i][j], bot[i][j + 1], bot[i + 1][j + 1]);
    }
  }
  for (let i = 0; i < segU; i++) {
    indices.push(top[i][0], bot[i][0], bot[i + 1][0], top[i][0], bot[i + 1][0], top[i + 1][0]);
    indices.push(top[i][segV], top[i + 1][segV], bot[i + 1][segV], top[i][segV], bot[i + 1][segV], bot[i][segV]);
  }
  for (let j = 0; j < segV; j++) {
    indices.push(top[0][j], top[0][j + 1], bot[0][j + 1], top[0][j], bot[0][j + 1], bot[0][j]);
    indices.push(top[segU][j], bot[segU][j + 1], top[segU][j + 1], top[segU][j], bot[segU][j], bot[segU][j + 1]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function attachInstanceAttributes(geometry, count) {
  const chunkArray = new Float32Array(count * 4);
  const heatArray = new Float32Array(count * 2);
  const chunkAttr = new THREE.InstancedBufferAttribute(chunkArray, 4);
  const heatAttr = new THREE.InstancedBufferAttribute(heatArray, 2);
  chunkAttr.setUsage?.(THREE.DynamicDrawUsage);
  heatAttr.setUsage?.(THREE.DynamicDrawUsage);
  geometry.setAttribute('aChunk', chunkAttr);
  geometry.setAttribute('aHeat', heatAttr);
  return { chunkArray, heatArray, chunkAttr, heatAttr };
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

function createAshMaterial(uniforms = {}) {
  const uTime = toUniformNode(uniforms.uTime, 0);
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
    name: 'ashHash31',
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
    name: 'ashNoise3D',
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
    name: 'ashFbm',
    type: 'float',
    inputs: [{ name: 'pIn', type: 'vec3' }],
  });

  const computeDeepCrack = TSL.Fn(([coord]) => {
    const crackNet1 = TSL.float(1.0).sub(
      TSL.abs(fbm(coord.mul(TSL.vec3(1.4, 2.8, 2.8))).sub(0.5)).mul(2.0),
    );
    const crackNet2 = TSL.float(1.0).sub(
      TSL.abs(noise3D(coord.mul(TSL.vec3(3.2, 2.0, 2.0))).sub(0.5)).mul(2.0),
    );
    return TSL.max(
      TSL.smoothstep(0.76, 0.96, crackNet1),
      TSL.smoothstep(0.80, 0.97, crackNet2),
    );
  });
  computeDeepCrack.setLayout?.({
    name: 'ashDeepCrack',
    type: 'float',
    inputs: [{ name: 'coord', type: 'vec3' }],
  });

  const aChunk = TSL.attribute('aChunk', 'vec4');
  const aHeat = TSL.attribute('aHeat', 'vec2');
  const posGeo = TSL.positionGeometry;
  const axial = posGeo.x.add(0.5).mul(aChunk.y);

  const vChunkPos = TSL.varying(
    TSL.vec3(
      aChunk.x.add(axial),
      posGeo.y.mul(aChunk.z).add(aChunk.w),
      posGeo.z.mul(aChunk.z),
    ),
    'vChunkPos',
  );
  const vFrac = TSL.varying(TSL.float(axial), 'vFrac');
  const vRad = TSL.varying(TSL.length(TSL.vec2(posGeo.y, posGeo.z)), 'vRad');
  const vHeat = TSL.varying(TSL.float(aHeat.x), 'vHeat');

  const nCoord = vChunkPos.mul(16.0);
  const deepCrack = computeDeepCrack(nCoord);
  const fm = TSL.float(1.0).sub(TSL.smoothstep(0.0, 0.18, vFrac));

  const material = new THREE.MeshStandardNodeMaterial({
    roughness: 0.96,
    metalness: 0.0,
  });

  material.colorNode = TSL.Fn(() => {
    const coord = nCoord.toVar();
    const nBase = fbm(coord);
    const nDetail = noise3D(coord.mul(3.8));

    const h1 = nBase.mul(0.6).add(nDetail.mul(0.4)).toVar();
    const h2 = fbm(coord.add(TSL.vec3(0.08, 0.08, 0.0)))
      .mul(0.6)
      .add(noise3D(coord.add(TSL.vec3(0.08, 0.08, 0.08)).mul(3.8)).mul(0.4));
    const bumpLight = TSL.clamp(TSL.float(0.90).add(h1.sub(h2).mul(2.8)), 0.50, 1.35);

    // Match cigarette.js chalky light-grey / off-white ash palette 1:1 with dark charcoal cracks!
    const ashDark = TSL.vec3(0.32, 0.315, 0.31);
    const ashMid = TSL.vec3(0.68, 0.675, 0.66);
    const ashLight = TSL.vec3(0.95, 0.94, 0.91);

    let ashCol = TSL.mix(ashDark, ashMid, TSL.smoothstep(0.18, 0.50, h1));
    ashCol = TSL.mix(ashCol, ashLight, TSL.smoothstep(0.44, 0.70, h1).mul(0.90));
    ashCol = ashCol.mul(bumpLight);
    ashCol = TSL.mix(ashCol, TSL.vec3(0.075, 0.075, 0.075), deepCrack.mul(0.68));

    // Torn rear fracture-seam darkening along the newly broken core face
    const core = TSL.float(1.0).sub(TSL.smoothstep(0.45, 0.96, vRad));
    ashCol = TSL.mix(ashCol, ashCol.mul(0.56), fm.mul(core).mul(0.65));

    return TSL.clamp(ashCol, TSL.vec3(0.0, 0.0, 0.0), TSL.vec3(1.0, 1.0, 1.0));
  })();

  material.emissiveNode = TSL.Fn(() => {
    const worldPos = TSL.positionWorld;
    const worldNorm = TSL.normalWorld;
    const nLen = TSL.length(worldNorm);
    const N = TSL.select(nLen.greaterThan(1e-5), worldNorm.div(nLen), TSL.vec3(0.0, 1.0, 0.0)).toVar();

    // Subtle directional ember bounce strictly on faces pointing back toward the hot cigarette tip.
    const toTip = uTipPos.sub(worldPos).toVar();
    const tipDist = TSL.length(toTip).toVar();
    const tipAtten = TSL.float(1.0).div(TSL.float(1.0).add(tipDist.mul(tipDist).mul(1.9)));
    const tipFace = TSL.max(TSL.float(0.0), TSL.dot(N, toTip.div(TSL.max(tipDist, 0.001))));
    const tipBounce = TSL.vec3(0.95, 0.22, 0.02)
      .mul(tipAtten)
      .mul(tipFace)
      .mul(TSL.min(uGlowIntensity, 1.2))
      .mul(0.12);

    // Restrained flickering highlight from nearby flying sparks (keeps outer ash matte grey!).
    const toSpark = uSparkLightPos.sub(worldPos).toVar();
    const sparkDist = TSL.length(toSpark).toVar();
    const sparkAtten = TSL.float(1.0).div(TSL.float(1.0).add(sparkDist.mul(sparkDist).mul(2.4)));
    const sparkFace = TSL.max(TSL.float(0.0), TSL.dot(N, toSpark.div(TSL.max(sparkDist, 0.001))));
    const sparkBounce = TSL.vec3(1.0, 0.40, 0.07)
      .mul(sparkAtten)
      .mul(sparkFace)
      .mul(TSL.min(uSparkLightIntensity, 1.35))
      .mul(0.13);

    // Glowing internal ember veins concentrated right along the torn rear fracture seam, cool matte grey on outer tip!
    const tShift = uTime.mul(0.22);
    const emberPulse = fbm(nCoord.mul(1.6).add(TSL.vec3(tShift, tShift, tShift))).toVar();
    const heatClamped = TSL.min(vHeat, 1.15).toVar();
    const crackGlow = deepCrack
      .mul(TSL.smoothstep(0.50, 0.85, emberPulse))
      .mul(heatClamped)
      .mul(TSL.float(0.16).add(fm.mul(0.84)))
      .mul(0.58);
    const seamGlow = fm
      .mul(TSL.smoothstep(0.46, 0.84, emberPulse))
      .mul(heatClamped)
      .mul(0.72);
    const deepGlow = TSL.vec3(0.98, 0.20, 0.02).mul(seamGlow.add(crackGlow));

    return tipBounce.add(sparkBounce).add(deepGlow);
  })();

  material.uniforms = {
    uTime,
    uTipPos,
    uSparkLightPos,
    uSparkLightIntensity,
    uGlowIntensity,
  };
  return material;
}

function makeSlot(meshIndex, indexInMesh, kind) {
  const isFlake = kind === 'flake';
  return {
    meshIndex,
    indexInMesh,
    kind,
    isFlake,
    active: false,
    resting: false,
    restZone: 'none',
    persistent: false,
    deposited: false,
    bounced: false,
    age: 0,
    startDelay: 0,
    peelDuration: 0.14,
    maxLife: 6.0,
    restAge: 0,
    restLife: 12.0,
    scaleX: 0.35,
    scaleY: 0.35,
    scaleZ: 0.35,
    length: 0.35,
    radius: 0.35,
    x0: -0.35,
    droopYc: -0.01,
    heat0: 0.5,
    heat: 0,
    heatTau: isFlake ? 0.5 : 1.15,
    sparkTimer: 0.12,
    splitDone: false,
    gravity: isFlake ? 1.55 : 3.8,
    drag: isFlake ? 1.55 : 0.48,
    windFactor: isFlake ? 0.85 : 0.28,
    flutterAmp: isFlake ? 0.42 : 0.12,
    flutterFreq: 4.5,
    flutterPhase: 0,
    localX: 0.25,
    localY: 0,
    localZ: 0,
    rollOffset: 0,
    hinging: false,
    hingeAge: 0,
    hingeDuration: 0.16,
    hingeMaxAngle: -0.46,
    hingePivotX: 0.14,
    hingePivotY: -0.20,
    relPivotX: 0.15,
    relPivotY: 0.20,
    relPivotZ: 0,
    crackDirX: 0.3,
    crackDirY: 0.2,
    crackDirZ: 0,
    crackSpread: 0.05,
    crackDust: false,
    releaseBoost: 0.18,
    source: 'burn',
    sparkBurstPending: 0,
    releaseSparkBurst: 0,
    baseLocalQuat: new THREE.Quaternion(),
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
    angVel: new THREE.Vector3(),
  };
}

export class AshSystem {
  constructor(
    scene,
    emitter = null,
    {
      random = Math.random,
      ashRadius = 0.3456,
      burnStartX = -0.22,
      burnRateX = 5.23,
      maxAshLen = 0.68,
      tipCapX = 0.12,
      dropStep = 0.08,
      style = 'random',
      onAshSpark = null,
      onAshDrop = null,
    } = {},
  ) {
    this.scene = scene;
    this.emitter = emitter;
    this.random = random;
    this.disposed = false;

    this.ashRadius = ashRadius;
    this._measuredPlugGeo = null;
    this.burnStartX = burnStartX;
    this.burnRateX = burnRateX;
    this.maxAshLen = maxAshLen;
    this.tipCapX = tipCapX;
    this.dropStep = dropStep;
    this.style = ASH_STYLES[style] ? style : 'random';
    this.onAshSpark = typeof onAshSpark === 'function' ? onAshSpark : null;
    this.onAshDrop = typeof onAshDrop === 'function' ? onAshDrop : null;

    this.emitterPosition = new THREE.Vector3(0, 0, 0);
    this.heatFactor = 1.0;
    this.burnProgress = 0.0;
    this.lastAshBurnProgress = 0.0;
    this.burnSpeed = 0.5;
    this.groundY = null;
    this.ashtrayCollider = null;
    this._tmpGrad = { dx: 0, dz: 0 };
    this._poolDirty = [true, true, true, true];

    this.manualCooldown = 0;
    this.hasPrevMotion = false;
    this.prevTipPos = new THREE.Vector3();
    this.prevTipVel = new THREE.Vector3();
    this.tipVel = new THREE.Vector3();

    this.uniforms = {
      uTime: TSL.uniform(0),
      uTipPos: TSL.uniform(new THREE.Vector3()),
      uSparkLightPos: TSL.uniform(new THREE.Vector3()),
      uSparkLightIntensity: TSL.uniform(0),
      uGlowIntensity: TSL.uniform(1.0),
    };
    this.material = createAshMaterial(this.uniforms);

    this.tmpEmitterMat = new THREE.Matrix4();
    this.tmpLocalMat = new THREE.Matrix4();
    this.tmpWorldMat = new THREE.Matrix4();
    this.tmpRotZ = new THREE.Matrix4();
    this.tmpPos = new THREE.Vector3();
    this.tmpScale = new THREE.Vector3();
    this.tmpQuat = new THREE.Quaternion();
    this.tmpDeltaQuat = new THREE.Quaternion();
    this.tmpEmitterQuat = new THREE.Quaternion();
    this.tmpAxis = new THREE.Vector3();
    this.tmpBasisX = new THREE.Vector3(1, 0, 0);
    this.tmpBasisY = new THREE.Vector3(0, 1, 0);
    this.tmpBasisZ = new THREE.Vector3(0, 0, 1);

    this.geometries = [];
    this.meshes = [];
    this.instanceAttrs = [];
    this.slotsByMesh = [];
    this.slots = [];

    this.group = new THREE.Group();
    this.group.name = 'FallingAsh';

    const specs = [
      { kind: 'shard', name: 'AshCrustShards', count: SHARD_COUNT, build: () => buildCrustShardGeometry(101) },
      { kind: 'clump', name: 'AshJaggedClumps', count: CLUMP_COUNT, build: () => buildJaggedClumpGeometry(211) },
      { kind: 'eroded', name: 'AshErodedTips', count: ERODED_COUNT, build: () => buildErodedChunkGeometry(307) },
      { kind: 'flake', name: 'AshCurledFlakes', count: FLAKE_COUNT, build: () => buildCurledFlakeGeometry(409) },
    ];

    this.meshIndexByKind = {};
    for (let m = 0; m < specs.length; m++) {
      const spec = specs[m];
      this.meshIndexByKind[spec.kind] = m;
      const geo = spec.build();
      const attrs = attachInstanceAttributes(geo, spec.count);
      const mesh = new THREE.InstancedMesh(geo, this.material, spec.count);
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.instanceMatrix.setUsage?.(THREE.DynamicDrawUsage);
      mesh.name = spec.name;
      this.group.add(mesh);
      this.geometries.push(geo);
      this.meshes.push(mesh);
      this.instanceAttrs.push(attrs);

      const list = [];
      for (let i = 0; i < spec.count; i++) {
        const slot = makeSlot(m, i, spec.kind);
        list.push(slot);
        this.slots.push(slot);
      }
      this.slotsByMesh.push(list);
    }

    this.syncAllInstances();
    this.scene.add(this.group);
  }

  setStyle(style) {
    if (ASH_STYLES[style]) this.style = style;
  }

  getStyle() {
    return this.style;
  }

  setSparkLight(pos, intensity = 0) {
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z)) {
      this.uniforms.uSparkLightPos.value.copy(pos);
    }
    if (Number.isFinite(intensity)) {
      this.uniforms.uSparkLightIntensity.value = THREE.MathUtils.clamp(intensity, 0, 3);
    }
  }

  get burnRate() {
    return THREE.MathUtils.clamp(this.burnSpeed, 0, 20) * 0.01;
  }

  burnFrontX(p = this.burnProgress) {
    return this.burnStartX - p * this.burnRateX;
  }

  ashLen(p = this.burnProgress) {
    return Math.min(this.maxAshLen, this.tipCapX - this.burnFrontX(p));
  }

  droopY(d) {
    return -d * d * 0.055;
  }

  updateEmitterPosition(pos) {
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return;
    this.emitterPosition.copy(pos);
    this.uniforms.uTipPos.value.copy(pos);
  }

  setHeatFactor(heat) {
    if (!Number.isFinite(heat)) return;
    this.heatFactor = THREE.MathUtils.clamp(heat, 0, 2);
    this.uniforms.uGlowIntensity.value = this.heatFactor;
  }

  setBurnSpeed(speed) {
    if (!Number.isFinite(speed)) return;
    this.burnSpeed = THREE.MathUtils.clamp(speed, 0, 20);
  }

  setBurnProgress(progress) {
    if (!Number.isFinite(progress)) return;
    const c = THREE.MathUtils.clamp(progress, 0, 1);
    if (c < this.burnProgress - 0.05) {
      this.lastAshBurnProgress = c;
    }
    this.burnProgress = c;
    if (c - this.lastAshBurnProgress >= this.dropStep - 1e-9) {
      this.triggerAshFall({ source: 'burn' });
    }
  }

  setGroundY(y) {
    this.groundY = Number.isFinite(y) ? y : null;
  }

  setAshtrayCollider(collider) {
    this.ashtrayCollider = collider ?? null;
  }

  getSettledCount() {
    let n = 0;
    for (const slot of this.slots) {
      if (slot.active && slot.resting && slot.restZone === 'ashtray') n++;
    }
    return n;
  }

  clearSettledAsh() {
    let cleared = (this.ashtrayCollider?.totalVolume ?? 0) > 1e-6;
    for (const slot of this.slots) {
      if (slot.active && slot.resting) {
        cleared = true;
        slot.active = false;
        slot.resting = false;
        slot.restZone = 'none';
        slot.persistent = false;
        slot.deposited = false;
        slot.heat = 0;
        this._poolDirty[slot.meshIndex] = true;
      }
    }
    this.ashtrayCollider?.clearAshBed();
    this.syncAllInstances();
    return cleared;
  }

  slotVolume(slot) {
    return Math.max(0.002, slot.scaleX * slot.scaleY * slot.scaleZ * (slot.isFlake ? 0.25 : 0.72));
  }

  effectiveRestRadius(slot) {
    if (slot.kind === 'flake') return Math.max(0.015, slot.scaleY * 0.20);
    if (slot.kind === 'shard') return Math.max(0.035, slot.radius * 0.42);
    if (slot.kind === 'clump') return Math.max(0.045, slot.radius * 0.52);
    return Math.max(0.055, slot.radius * 0.62);
  }

  syncRadiusFromCigarette() {
    const parent = this.emitter?.parent;
    if (!parent?.children || parent.children.length < 3) return;
    const plug = parent.children.find(c => c?.isMesh && c.geometry);
    if (!plug || plug.geometry === this._measuredPlugGeo) return;
    plug.geometry.computeBoundingBox?.();
    const bb = plug.geometry.boundingBox;
    if (!bb?.min || !bb?.max) return;
    const halfYZ = ((bb.max.y - bb.min.y) + (bb.max.z - bb.min.z)) * 0.25;
    if (Number.isFinite(halfYZ) && halfYZ > 0.05) {
      this.ashRadius = halfYZ * 0.94;
      this._measuredPlugGeo = plug.geometry;
    }
  }

  readLiveEmitterBasis() {
    this.syncRadiusFromCigarette();
    if (this.emitter && this.emitter.matrixWorld) {
      this.emitter.updateWorldMatrix?.(true, false);
      this.tmpEmitterMat.copy(this.emitter.matrixWorld);
    } else {
      this.tmpEmitterMat.makeTranslation(
        this.emitterPosition.x,
        this.emitterPosition.y,
        this.emitterPosition.z,
      );
    }
    const e = this.tmpEmitterMat.elements;
    const setUnit = (vec, x, y, z, fx, fy, fz) => {
      const len = Math.hypot(x, y, z);
      if (len > 1e-6) vec.set(x / len, y / len, z / len);
      else vec.set(fx, fy, fz);
    };
    setUnit(this.tmpBasisX, e[0], e[1], e[2], 1, 0, 0);
    setUnit(this.tmpBasisY, e[4], e[5], e[6], 0, 1, 0);
    setUnit(this.tmpBasisZ, e[8], e[9], e[10], 0, 0, 1);
  }

  allocateSlot(kind) {
    const m = this.meshIndexByKind[kind] ?? 0;
    const list = this.slotsByMesh[m];
    for (const slot of list) {
      if (!slot.active) {
        this._poolDirty[m] = true;
        return slot;
      }
    }
    // Pool full: prefer recycling oldest tabletop speck, else compact oldest ashtray chunk into powdery ash mound!
    let oldestTable = null;
    let oldestTray = null;
    let oldestAir = list[0];
    for (const slot of list) {
      if (slot.resting) {
        if (slot.restZone === 'table') {
          if (!oldestTable || slot.restAge > oldestTable.restAge) oldestTable = slot;
        } else {
          if (!oldestTray || slot.age > oldestTray.age) oldestTray = slot;
        }
      } else if (slot.age > oldestAir.age) {
        oldestAir = slot;
      }
    }
    this._poolDirty[m] = true;
    if (oldestTable) return oldestTable;
    if (oldestTray) {
      if (this.ashtrayCollider && oldestTray.restZone === 'ashtray') {
        this.ashtrayCollider.depositAsh(
          oldestTray.pos.x,
          oldestTray.pos.z,
          this.slotVolume(oldestTray) * 0.80,
          true,
        );
      }
      return oldestTray;
    }
    return oldestAir;
  }

  computeSeamHeat(curAshLen, L) {
    const burnFrontProximity = smoothstepRange(0.42, 0.02, curAshLen - L);
    const speedFactor = 0.85 + 0.30 * THREE.MathUtils.clamp(this.burnSpeed / 1.5, 0, 1);
    return THREE.MathUtils.clamp(this.heatFactor, 0, 1.5) * (0.42 + 0.58 * burnFrontProximity) * speedFactor;
  }

  applyHingePose(slot, u) {
    const bend = u * u;
    const theta = slot.hingeMaxAngle * bend;
    const sepEase = u * u * (3 - 2 * u);
    const sep = slot.crackSpread * sepEase;

    const rx = slot.relPivotX + slot.crackDirX * sep;
    const ry = slot.relPivotY + slot.crackDirY * sep;
    const rz = slot.relPivotZ + slot.crackDirZ * sep;
    const c = Math.cos(theta);
    const s = Math.sin(theta);

    const lx = slot.hingePivotX + rx * c - ry * s;
    const ly = slot.hingePivotY + rx * s + ry * c;
    const lz = rz;

    this.tmpLocalMat.makeTranslation(lx, ly, lz);
    this.tmpWorldMat.multiplyMatrices(this.tmpEmitterMat, this.tmpLocalMat);
    this.tmpWorldMat.decompose(this.tmpPos, this.tmpEmitterQuat, this.tmpScale);
    slot.pos.copy(this.tmpPos);

    // Combine emitter world rotation, hinge downward bend around local +Z, and piece's initial local orientation.
    slot.quat.copy(slot.baseLocalQuat);
    if (Math.abs(theta) > 1e-5) {
      this.tmpAxis.set(0, 0, 1);
      this.tmpDeltaQuat.setFromAxisAngle(this.tmpAxis, theta);
      slot.quat.premultiply(this.tmpDeltaQuat);
    }
    slot.quat.premultiply(this.tmpEmitterQuat);
    return { lx, ly };
  }

  releaseFromHinge(slot, lx, ly) {
    slot.hinging = false;
    // Instantaneous tangential velocity at exact snap-off moment (zero velocity pop / zero teleport!).
    const rawOmega = (2.0 * slot.hingeMaxAngle) / Math.max(0.06, slot.hingeDuration);
    const omegaHinge = THREE.MathUtils.clamp(rawOmega, -5.2, -1.4);
    const armX = lx - slot.hingePivotX;
    const armY = ly - slot.hingePivotY;
    const vTanLocalX = -omegaHinge * armY;
    const vTanLocalY = omegaHinge * armX;

    const tipScale = slot.source === 'shake'
      ? Math.min(1, 4 / Math.max(1e-4, Math.hypot(this.tipVel.x, this.tipVel.y, this.tipVel.z)))
      : slot.source === 'burn' ? 0.85 : 1.0;

    slot.vel.copy(this.tipVel).multiplyScalar(tipScale);
    slot.vel.addScaledVector(this.tmpBasisX, vTanLocalX + slot.crackDirX * slot.releaseBoost);
    slot.vel.addScaledVector(this.tmpBasisY, vTanLocalY + slot.crackDirY * slot.releaseBoost);
    slot.vel.addScaledVector(this.tmpBasisZ, slot.crackDirZ * slot.releaseBoost);

    if (slot.source === 'manual') {
      slot.vel.y -= 0.14 + this.random() * 0.16;
      slot.vel.addScaledVector(this.tmpBasisX, 0.06 + this.random() * 0.10);
    } else if (slot.source === 'shake') {
      slot.vel.y -= 0.08 + this.random() * 0.14;
    } else {
      slot.vel.y -= 0.04 + this.random() * 0.06;
    }

    const pitchRate = omegaHinge * (0.58 + this.random() * 0.25);
    slot.angVel
      .set(0, 0, 0)
      .addScaledVector(this.tmpBasisZ, pitchRate)
      .addScaledVector(this.tmpBasisX, (this.random() - 0.5) * 2.2)
      .addScaledVector(this.tmpBasisY, (this.random() - 0.5) * 1.6);

    if (slot.releaseSparkBurst > 0 && this.onAshSpark && this.heatFactor > 0.05) {
      slot.releaseSparkBurst = 0;
    }
  }

  spawnPiece({
    kind,
    localX,
    localY = 0,
    localZ = 0,
    scaleX,
    scaleY,
    scaleZ,
    x0,
    source,
    heat0,
    rollOffset = 0,
    velSpread = 0.35,
    gravity,
    drag,
    windFactor,
    flutterAmp,
    sparkBurst = 0,
    releaseSparkBurst = 0,
    startDelay = 0,
    peelDuration,
    hingePivotX = 0.14,
    hingePivotY = -0.20,
    hingeDuration = 0.15,
    hingeMaxAngle = -0.44,
    crackSpread = 0.05,
    crackDust = false,
  }) {
    const slot = this.allocateSlot(kind);
    if (!slot) return null;

    const isFlake = kind === 'flake';
    const droopYc = this.droopY(localX) + localY;
    const pitchAngle = Math.atan(-0.11 * localX);

    // Build piece's local base orientation relative to the cigarette tip frame.
    slot.baseLocalQuat.set(0, 0, 0, 1);
    if (kind === 'clump' || isFlake) {
      this.tmpAxis.set(this.random() - 0.5 || 1, this.random() - 0.5, this.random() - 0.5);
      const len = Math.hypot(this.tmpAxis.x, this.tmpAxis.y, this.tmpAxis.z) || 1;
      this.tmpAxis.set(this.tmpAxis.x / len, this.tmpAxis.y / len, this.tmpAxis.z / len);
      this.tmpDeltaQuat.setFromAxisAngle(this.tmpAxis, this.random() * Math.PI * 2);
      slot.baseLocalQuat.premultiply(this.tmpDeltaQuat);
    }
    if (rollOffset !== 0) {
      this.tmpAxis.set(1, 0, 0);
      this.tmpDeltaQuat.setFromAxisAngle(this.tmpAxis, rollOffset);
      slot.baseLocalQuat.premultiply(this.tmpDeltaQuat);
    }
    if (Math.abs(pitchAngle) > 1e-5) {
      this.tmpAxis.set(0, 0, 1);
      this.tmpDeltaQuat.setFromAxisAngle(this.tmpAxis, pitchAngle);
      slot.baseLocalQuat.premultiply(this.tmpDeltaQuat);
    }

    // Fracture separation vector: fans interlocking chunks outward from the ash axis & gently forward as crack opens.
    const cdx = 0.28 + this.random() * 0.35;
    const cdy = localY * 1.8 + (this.random() - 0.5) * 0.35;
    const cdz = localZ * 1.8 + (this.random() - 0.5) * 0.45;
    const cdLen = Math.hypot(cdx, cdy, cdz) || 1;

    slot.active = true;
    slot.resting = false;
    slot.restZone = 'none';
    slot.persistent = false;
    slot.deposited = false;
    slot.bounced = isFlake;
    slot.age = 0;
    slot.startDelay = Math.max(0, startDelay);
    slot.peelDuration = peelDuration ?? (isFlake ? 0.06 : 0.10 + this.random() * 0.06);
    slot.maxLife = isFlake ? 3.8 + this.random() * 1.4 : 6.4;
    slot.restAge = 0;
    slot.restLife = isFlake ? 7 + this.random() * 3 : 10 + this.random() * 4;
    slot.scaleX = scaleX;
    slot.scaleY = scaleY;
    slot.scaleZ = scaleZ;
    slot.length = scaleX;
    slot.radius = (scaleY + scaleZ) * 0.5;
    slot.x0 = x0;
    slot.droopYc = droopYc;
    slot.localX = localX;
    slot.localY = localY;
    slot.localZ = localZ;
    slot.rollOffset = rollOffset;
    slot.source = source;
    slot.hinging = hingeDuration > 0.005;
    slot.hingeAge = 0;
    slot.hingeDuration = Math.max(0, hingeDuration);
    slot.hingeMaxAngle = hingeMaxAngle;
    slot.hingePivotX = hingePivotX;
    slot.hingePivotY = hingePivotY;
    slot.relPivotX = localX - hingePivotX;
    slot.relPivotY = droopYc - hingePivotY;
    slot.relPivotZ = localZ;
    slot.crackDirX = cdx / cdLen;
    slot.crackDirY = cdy / cdLen;
    slot.crackDirZ = cdz / cdLen;
    slot.crackSpread = crackSpread;
    slot.crackDust = Boolean(crackDust);
    slot.releaseBoost = (isFlake ? 0.24 : 0.14) + this.random() * velSpread * 0.55;
    slot.heat0 = heat0;
    slot.heat = heat0;
    slot.heatTau = isFlake ? 0.55 : 1.15;
    slot.sparkTimer = 0.10 + this.random() * 0.16;
    slot.splitDone = isFlake || this.random() > 0.72;
    // Feather-light porous ash physics: softer gravity + air drag + natural sway.
    slot.gravity = gravity ?? (isFlake ? 1.55 : 3.8);
    slot.drag = drag ?? (isFlake ? 1.55 : 0.48);
    slot.windFactor = windFactor ?? (isFlake ? 0.85 : 0.28);
    slot.flutterAmp = flutterAmp ?? (isFlake ? 0.42 : 0.12);
    slot.flutterFreq = 2.8 + this.random() * 2.2;
    slot.flutterPhase = this.random() * Math.PI * 2;
    slot.vel.set(0, 0, 0);
    slot.angVel.set(0, 0, 0);

    // Place flush onto the exact cigarette ash column volume at t = 0 (u = 0 -> zero gap, zero pop!).
    const { lx, ly } = this.applyHingePose(slot, 0);
    if (!slot.hinging) {
      this.releaseFromHinge(slot, lx, ly);
    }

    slot.sparkBurstPending = sparkBurst;
    slot.releaseSparkBurst = releaseSparkBurst;
    if (slot.startDelay <= 0 && sparkBurst > 0 && this.onAshSpark && this.heatFactor > 0.05) {
      this.onAshSpark(slot.pos, sparkBurst, this.tipVel);
      slot.sparkBurstPending = 0;
    }
    return slot;
  }

  triggerAshFall(options = {}) {
    if (this.disposed) return 0;
    const source = options.source ?? 'manual';
    if (source !== 'burn' && this.manualCooldown > 0) return 0;
    if (source === 'manual') this.manualCooldown = 0.28;
    else if (source === 'shake') this.manualCooldown = 0.55;

    const p = this.burnProgress;
    const accum = Math.max(0, p - this.lastAshBurnProgress) * this.burnRateX;
    const curAshLen = this.ashLen(p);
    this.lastAshBurnProgress = p;

    this.readLiveEmitterBasis();
    const frontX = this.burnFrontX(p);
    const requestedStyle = ASH_STYLES[options.style] ? options.style : this.style;
    const isRandomMode = requestedStyle === 'random';
    const activeStyle = isRandomMode
      ? RANDOM_STYLE_POOL[Math.floor(this.random() * RANDOM_STYLE_POOL.length)]
      : requestedStyle;

    // Align cigarette trim stub & detached fracture seam 1:1 so chunks break DIRECTLY off the tip with ZERO air gap!
    const stub =
      activeStyle === 'flakes'
        ? Math.max(0.22, curAshLen - 0.18)
        : activeStyle === 'crust'
          ? 0.18
          : 0.14;
    const fractureLocalX = Math.min(stub, Math.max(0.08, curAshLen - 0.14));
    const totalL = Math.max(0.16, Math.min(THREE.MathUtils.clamp(Math.max(accum, curAshLen - fractureLocalX), 0.18, 0.54), Math.max(0.16, curAshLen - fractureLocalX + 0.04)));
    const x0 = frontX + fractureLocalX;
    const heat0 = this.computeSeamHeat(curAshLen, totalL);
    const R = this.ashRadius;

    // Shared fracture-hinge parameters for this drop (bottom rim of the fracture seam pivots downward before snapping!)
    const hingePivotX = fractureLocalX;
    const hingePivotY = this.droopY(fractureLocalX) - R * 0.54;
    const baseHingeDur = source === 'manual'
      ? 0.11 + this.random() * 0.04
      : source === 'shake'
        ? 0.09 + this.random() * 0.03
        : 0.15 + this.random() * 0.06;
    const baseHingeAng = -(0.36 + this.random() * 0.20);
    let spawned = 0;

    if (activeStyle === 'crust') {
      // 1) Broken curved crescent shell shards hinging down from the tip, cracking apart top-first, then tumbling!
      const shardCount = options.chunks !== undefined
        ? Math.min(3, Math.max(0, Math.floor(options.chunks)))
        : (this.random() < 0.65 ? 2 : 1);
      const baseAngle = this.random() * Math.PI * 2;
      for (let i = 0; i < shardCount; i++) {
        const ang = baseAngle + i * (Math.PI * (0.78 + this.random() * 0.42));
        const pieceL = totalL * (i === 0 ? 0.78 + this.random() * 0.20 : 0.52 + this.random() * 0.22);
        const xc = fractureLocalX + pieceL * 0.5 + (i > 0 ? 0.03 : 0);
        const rScale = R * (0.88 + this.random() * 0.12);
        if (this.spawnPiece({
          kind: 'shard',
          localX: xc,
          localY: Math.cos(ang) * R * 0.14,
          localZ: Math.sin(ang) * R * 0.14,
          scaleX: pieceL,
          scaleY: rScale,
          scaleZ: rScale * (0.88 + this.random() * 0.16),
          x0,
          source,
          heat0: heat0 * (i === 0 ? 1.05 : 0.88),
          rollOffset: ang,
          velSpread: 0.42,
          gravity: 3.4 + this.random() * 0.8,
          drag: 0.52,
          windFactor: 0.30,
          flutterAmp: 0.16,
          hingePivotX,
          hingePivotY,
          hingeDuration: baseHingeDur * (i === 0 ? 0.92 : 1.08),
          hingeMaxAngle: baseHingeAng * (i === 0 ? 1.0 : 1.12),
          crackSpread: 0.055 + this.random() * 0.03,
          sparkBurst: i === 0 ? 9 : 0,
        })) spawned++;
      }
      // Inner porous ash crumbs breaking out from beneath the cracked shell shards!
      if (options.chunks === undefined) {
        for (let i = 0; i < 2; i++) {
          const ang = baseAngle + Math.PI * (0.45 + i * 0.95) + (this.random() - 0.5) * 0.5;
          const cSz = R * (0.28 + this.random() * 0.18);
          if (this.spawnPiece({
            kind: 'clump',
            localX: fractureLocalX + totalL * (0.18 + this.random() * 0.50),
            localY: Math.cos(ang) * R * 0.38,
            localZ: Math.sin(ang) * R * 0.38,
            scaleX: cSz * (0.9 + this.random() * 0.35),
            scaleY: cSz * (0.8 + this.random() * 0.3),
            scaleZ: cSz * (0.85 + this.random() * 0.3),
            x0,
            source,
            heat0: heat0 * (0.85 + this.random() * 0.3),
            velSpread: 0.68,
            gravity: 3.1 + this.random() * 0.9,
            drag: 0.65,
            windFactor: 0.38,
            flutterAmp: 0.18,
            hingePivotX,
            hingePivotY,
            hingeDuration: baseHingeDur * (0.80 + i * 0.16),
            hingeMaxAngle: baseHingeAng * 0.95,
            crackSpread: 0.075,
          })) spawned++;
        }
      }
      const flakeCount = options.flakes !== undefined ? Math.min(4, Math.max(0, Math.floor(options.flakes))) : (3 + Math.floor(this.random() * 2));
      for (let i = 0; i < flakeCount; i++) {
        const ang = this.random() * Math.PI * 2;
        const size = R * (0.14 + this.random() * 0.14);
        if (this.spawnPiece({
          kind: 'flake',
          localX: fractureLocalX + this.random() * totalL * 0.38,
          localY: Math.cos(ang) * R * 0.68,
          localZ: Math.sin(ang) * R * 0.68,
          scaleX: size * 1.25,
          scaleY: size,
          scaleZ: size * 0.95,
          x0,
          source,
          heat0: heat0 * 1.15,
          startDelay: baseHingeDur * (0.28 + i * 0.16),
          hingePivotX,
          hingePivotY,
          hingeDuration: baseHingeDur * 0.35,
          hingeMaxAngle: baseHingeAng * 0.45,
          crackSpread: 0.07,
          crackDust: true,
          velSpread: 0.68,
        })) spawned++;
      }
    } else if (activeStyle === 'cluster') {
      // 2) Cohesive porous ash tip hinging down, widening hairline cracks between core + nuggets, then shattering apart!
      const mainSize = Math.min(R * 0.92, Math.max(R * 0.58, totalL * 0.88));
      const xc = fractureLocalX + totalL * 0.48;
      if (this.spawnPiece({
        kind: 'clump',
        localX: xc,
        localY: (this.random() - 0.5) * R * 0.18,
        localZ: (this.random() - 0.5) * R * 0.18,
        scaleX: mainSize * (0.95 + this.random() * 0.22),
        scaleY: mainSize * (0.86 + this.random() * 0.20),
        scaleZ: mainSize * (0.90 + this.random() * 0.20),
        x0,
        source,
        heat0: heat0 * 1.1,
        velSpread: 0.34,
        gravity: 4.0,
        drag: 0.42,
        windFactor: 0.22,
        flutterAmp: 0.10,
        hingePivotX,
        hingePivotY,
        hingeDuration: baseHingeDur * 1.04,
        hingeMaxAngle: baseHingeAng,
        crackSpread: 0.04,
        sparkBurst: 10,
      })) spawned++;

      const subCount = 3 + Math.floor(this.random() * 3);
      for (let i = 0; i < subCount; i++) {
        const ang = (i / subCount) * Math.PI * 2 + this.random() * 0.5;
        const s = mainSize * (0.36 + this.random() * 0.30);
        const isUpper = Math.cos(ang) > 0;
        if (this.spawnPiece({
          kind: 'clump',
          localX: fractureLocalX + totalL * (0.22 + this.random() * 0.62),
          localY: Math.cos(ang) * R * 0.48,
          localZ: Math.sin(ang) * R * 0.48,
          scaleX: s * (0.85 + this.random() * 0.35),
          scaleY: s * (0.75 + this.random() * 0.35),
          scaleZ: s * (0.85 + this.random() * 0.35),
          x0,
          source,
          heat0: heat0 * (0.78 + this.random() * 0.42),
          velSpread: 0.72,
          gravity: 2.9 + this.random() * 1.1,
          drag: 0.68,
          windFactor: 0.42,
          flutterAmp: 0.18,
          hingePivotX,
          hingePivotY,
          // Upper rim nuggets shear free a beat earlier as the top crack opens!
          hingeDuration: baseHingeDur * (isUpper ? 0.76 + this.random() * 0.14 : 0.96 + this.random() * 0.16),
          hingeMaxAngle: baseHingeAng * (isUpper ? 0.92 : 1.08),
          crackSpread: 0.065 + this.random() * 0.035,
        })) spawned++;
      }
      for (let i = 0; i < 3; i++) {
        const ang = this.random() * Math.PI * 2;
        const size = R * (0.14 + this.random() * 0.12);
        if (this.spawnPiece({
          kind: 'flake',
          localX: fractureLocalX + this.random() * totalL * 0.35,
          localY: Math.cos(ang) * R * 0.68,
          localZ: Math.sin(ang) * R * 0.68,
          scaleX: size * 1.2,
          scaleY: size,
          scaleZ: size,
          x0,
          source,
          heat0: heat0 * 1.2,
          startDelay: baseHingeDur * (0.35 + i * 0.25),
          hingePivotX,
          hingePivotY,
          hingeDuration: baseHingeDur * 0.30,
          hingeMaxAngle: baseHingeAng * 0.40,
          crackSpread: 0.08,
          crackDust: true,
          velSpread: 0.85,
        })) spawned++;
      }
    } else if (activeStyle === 'eroded') {
      // 3) Asymmetric eroded tip hinges down cleanly as one piece, shearing off its side splinter right before release!
      const pieceL = totalL * (0.90 + this.random() * 0.14);
      const xc = fractureLocalX + pieceL * 0.5;
      if (this.spawnPiece({
        kind: 'eroded',
        localX: xc,
        localY: 0,
        localZ: 0,
        scaleX: pieceL,
        scaleY: R * 0.92,
        scaleZ: R * 0.88,
        x0,
        source,
        heat0: heat0 * 1.12,
        rollOffset: this.random() * Math.PI * 2,
        velSpread: 0.24,
        gravity: 4.1,
        drag: 0.40,
        windFactor: 0.20,
        flutterAmp: 0.08,
        hingePivotX,
        hingePivotY,
        hingeDuration: baseHingeDur * 1.05,
        hingeMaxAngle: baseHingeAng * 1.05,
        crackSpread: 0.03,
        sparkBurst: 9,
      })) spawned++;

      const ang = this.random() * Math.PI * 2;
      if (this.spawnPiece({
        kind: 'shard',
        localX: fractureLocalX + pieceL * 0.28,
        localY: Math.cos(ang) * R * 0.38,
        localZ: Math.sin(ang) * R * 0.38,
        scaleX: pieceL * 0.52,
        scaleY: R * 0.52,
        scaleZ: R * 0.48,
        x0,
        source,
        heat0: heat0 * 0.95,
        rollOffset: ang,
        velSpread: 0.55,
        gravity: 3.3,
        drag: 0.60,
        windFactor: 0.36,
        hingePivotX,
        hingePivotY,
        hingeDuration: baseHingeDur * 0.82,
        hingeMaxAngle: baseHingeAng * 0.92,
        crackSpread: 0.06,
      })) spawned++;

      // Secondary porous ash crumb shearing off the opposite side of the eroded tip!
      const cAng = ang + Math.PI * (0.85 + this.random() * 0.3);
      const crumbSz = R * (0.30 + this.random() * 0.16);
      if (this.spawnPiece({
        kind: 'clump',
        localX: fractureLocalX + pieceL * (0.18 + this.random() * 0.32),
        localY: Math.cos(cAng) * R * 0.44,
        localZ: Math.sin(cAng) * R * 0.44,
        scaleX: crumbSz * 1.05,
        scaleY: crumbSz * 0.85,
        scaleZ: crumbSz * 0.90,
        x0,
        source,
        heat0: heat0 * 0.95,
        velSpread: 0.66,
        gravity: 3.1 + this.random() * 0.8,
        drag: 0.66,
        windFactor: 0.38,
        flutterAmp: 0.16,
        hingePivotX,
        hingePivotY,
        hingeDuration: baseHingeDur * 0.74,
        hingeMaxAngle: baseHingeAng * 0.88,
        crackSpread: 0.075,
      })) spawned++;

      for (let i = 0; i < 3; i++) {
        const fa = this.random() * Math.PI * 2;
        const size = R * (0.14 + this.random() * 0.14);
        if (this.spawnPiece({
          kind: 'flake',
          localX: fractureLocalX + 0.03,
          localY: Math.cos(fa) * R * 0.68,
          localZ: Math.sin(fa) * R * 0.68,
          scaleX: size * 1.2,
          scaleY: size,
          scaleZ: size,
          x0,
          source,
          heat0: heat0 * 1.15,
          startDelay: baseHingeDur * (0.30 + i * 0.22),
          hingePivotX,
          hingePivotY,
          hingeDuration: baseHingeDur * 0.32,
          hingeMaxAngle: baseHingeAng * 0.4,
          crackSpread: 0.07,
          crackDust: true,
          velSpread: 0.70,
        })) spawned++;
      }
    } else {
      // 4) 'flakes': Tip ash disintegrates front-to-back into fluttering papery curved ash flakes drifting on wind!
      const count = 5 + Math.floor(this.random() * 2);
      for (let i = 0; i < count; i++) {
        const tierFrac = 1 - i / Math.max(1, count - 1); // front flakes peel off first!
        const ang = (i / count) * Math.PI * 2 + this.random() * 0.5;
        const size = R * (0.28 + this.random() * 0.28);
        if (this.spawnPiece({
          kind: 'flake',
          localX: fractureLocalX + (0.15 + tierFrac * 0.78) * totalL,
          localY: Math.cos(ang) * R * 0.56,
          localZ: Math.sin(ang) * R * 0.56,
          scaleX: size * (1.1 + this.random() * 0.45),
          scaleY: size * (0.9 + this.random() * 0.3),
          scaleZ: size * (0.85 + this.random() * 0.35),
          x0,
          source,
          heat0: heat0 * (0.9 + this.random() * 0.35),
          velSpread: 0.76,
          gravity: 1.35 + this.random() * 0.68,
          drag: 1.55 + this.random() * 0.45,
          windFactor: 0.92,
          flutterAmp: 0.48,
          hingePivotX,
          hingePivotY,
          hingeDuration: baseHingeDur * (0.48 + (1 - tierFrac) * 0.62),
          hingeMaxAngle: baseHingeAng * (0.65 + (1 - tierFrac) * 0.45),
          crackSpread: 0.065 + tierFrac * 0.04,
          sparkBurst: i === 0 ? 7 : 0,
        })) spawned++;
      }
    }

    // In random mode, occasionally blend 1 extra interlocking fragment from another pool for non-repeating variety.
    if (isRandomMode && this.random() < 0.45) {
      const extraKind = activeStyle === 'cluster' ? 'shard' : this.random() < 0.55 ? 'clump' : 'flake';
      const ang = this.random() * Math.PI * 2;
      const sz = R * (extraKind === 'flake' ? (0.16 + this.random() * 0.16) : (0.34 + this.random() * 0.24));
      if (this.spawnPiece({
        kind: extraKind,
        localX: fractureLocalX + this.random() * totalL * 0.65,
        localY: Math.cos(ang) * R * 0.50,
        localZ: Math.sin(ang) * R * 0.50,
        scaleX: sz * (0.9 + this.random() * 0.4),
        scaleY: sz * (0.8 + this.random() * 0.3),
        scaleZ: sz * (0.85 + this.random() * 0.3),
        x0,
        source,
        heat0: heat0 * (0.75 + this.random() * 0.40),
        rollOffset: ang,
        hingePivotX,
        hingePivotY,
        hingeDuration: baseHingeDur * (0.78 + this.random() * 0.26),
        hingeMaxAngle: baseHingeAng,
        crackSpread: 0.06,
        velSpread: 0.68,
      })) spawned++;
    }

    this.syncAllInstances();
    if (spawned > 0 && this.onAshDrop) {
      this.onAshDrop({ style: activeStyle, stub: fractureLocalX, source });
    }
    return spawned;
  }

  syncAllInstances(forceAll = false) {
    for (let m = 0; m < this.meshes.length; m++) {
      if (!forceAll && !this._poolDirty[m]) continue;
      this._poolDirty[m] = false;
      const mesh = this.meshes[m];
      const list = this.slotsByMesh[m];
      const { chunkArray, heatArray, chunkAttr, heatAttr } = this.instanceAttrs[m];
      for (let i = 0; i < list.length; i++) {
        const slot = list[i];
        const cOff = i * 4;
        const hOff = i * 2;
        if (!slot.active || slot.startDelay > 0) {
          this.tmpScale.set(0, 0, 0);
          this.tmpQuat.set(0, 0, 0, 1);
          this.tmpWorldMat.compose(slot.pos, this.tmpQuat, this.tmpScale);
          chunkArray[cOff] = 0;
          chunkArray[cOff + 1] = 0;
          chunkArray[cOff + 2] = 0;
          chunkArray[cOff + 3] = 0;
          heatArray[hOff] = 0;
          heatArray[hOff + 1] = 0;
        } else {
          let fadeFactor = 1;
          if (slot.resting) {
            if (!slot.persistent) {
              const rem = slot.restLife - slot.restAge;
              if (rem < 1.5) fadeFactor = Math.max(0, rem / 1.5);
            }
          } else {
            const rem = slot.maxLife - slot.age;
            if (rem < 0.9) fadeFactor = Math.max(0, rem / 0.9);
            // Primary fractured ash chunks start at FULL 1.0 scale flush with the tip (zero pop!).
            // Only fine crack-dust flakes emerging from inside the opening seam gently ease in.
            if (slot.crackDust && slot.age < 0.05) {
              fadeFactor *= 0.55 + 0.45 * (slot.age / 0.05);
            }
          }
          this.tmpScale.set(
            slot.scaleX * fadeFactor,
            slot.scaleY * fadeFactor,
            slot.scaleZ * fadeFactor,
          );
          this.tmpWorldMat.compose(slot.pos, slot.quat, this.tmpScale);
          chunkArray[cOff] = slot.x0;
          chunkArray[cOff + 1] = slot.length;
          chunkArray[cOff + 2] = slot.radius;
          chunkArray[cOff + 3] = slot.droopYc;
          heatArray[hOff] = slot.heat;
          heatArray[hOff + 1] = 0;
        }
        mesh.setMatrixAt(i, this.tmpWorldMat);
      }
      mesh.instanceMatrix.needsUpdate = true;
      chunkAttr.needsUpdate = true;
      heatAttr.needsUpdate = true;
    }
  }

  update(deltaTime, wind = { x: 0, y: 0, z: 0 }) {
    if (
      this.disposed ||
      !Number.isFinite(deltaTime) ||
      deltaTime <= 0 ||
      !wind ||
      !Number.isFinite(wind.x) ||
      !Number.isFinite(wind.z)
    ) {
      return;
    }

    const dt = Math.min(deltaTime, 0.1);
    this.uniforms.uTime.value += dt;
    if (this.manualCooldown > 0) this.manualCooldown = Math.max(0, this.manualCooldown - dt);

    if (!this.hasPrevMotion) {
      this.prevTipPos.copy(this.emitterPosition);
      this.prevTipVel.set(0, 0, 0);
      this.tipVel.set(0, 0, 0);
      this.hasPrevMotion = true;
    } else if (dt >= 1e-4) {
      const rawVx = (this.emitterPosition.x - this.prevTipPos.x) / dt;
      const rawVy = (this.emitterPosition.y - this.prevTipPos.y) / dt;
      const rawVz = (this.emitterPosition.z - this.prevTipPos.z) / dt;
      const acc = Math.hypot(
        (rawVx - this.prevTipVel.x) / dt,
        (rawVy - this.prevTipVel.y) / dt,
        (rawVz - this.prevTipVel.z) / dt,
      );
      this.prevTipPos.copy(this.emitterPosition);
      this.prevTipVel.set(rawVx, rawVy, rawVz);

      const speed = Math.hypot(rawVx, rawVy, rawVz);
      const clampScale = speed > 3 ? 3 / speed : 1;
      this.tipVel.set(rawVx * clampScale, rawVy * clampScale, rawVz * clampScale);

      const accum = Math.max(0, this.burnProgress - this.lastAshBurnProgress) * this.burnRateX;
      if (acc > 40 && accum >= 0.15 && this.manualCooldown <= 0) {
        this.triggerAshFall({ source: 'shake' });
      }
    }

    let needsEmitterSync = false;
    for (const slot of this.slots) {
      if (slot.active && (slot.startDelay > 0 || slot.hinging)) {
        needsEmitterSync = true;
        break;
      }
    }
    if (needsEmitterSync) this.readLiveEmitterBasis();

    for (const slot of this.slots) {
      if (!slot.active) continue;

      if (slot.resting) {
        slot.age += dt;
        const prevHeat = slot.heat;
        slot.heat = slot.age > 3.5 ? 0 : slot.heat0 * Math.exp(-slot.age / slot.heatTau);
        if (Math.abs(slot.heat - prevHeat) > 1e-4 || (prevHeat > 0 && slot.heat === 0)) {
          this._poolDirty[slot.meshIndex] = true;
        }
        if (!slot.persistent) {
          slot.restAge += dt;
          this._poolDirty[slot.meshIndex] = true;
          if (slot.restAge >= slot.restLife) {
            slot.active = false;
            slot.resting = false;
            slot.restZone = 'none';
          }
        }
        continue;
      }

      this._poolDirty[slot.meshIndex] = true;

      if (slot.startDelay > 0) {
        slot.startDelay = Math.max(0, slot.startDelay - dt);
        this.applyHingePose(slot, 0.25);
        if (slot.startDelay <= 0 && slot.sparkBurstPending > 0 && this.onAshSpark && this.heatFactor > 0.05) {
          this.onAshSpark(slot.pos, slot.sparkBurstPending, this.tipVel);
          slot.sparkBurstPending = 0;
        }
        continue;
      }

      slot.age += dt;
      slot.heat = slot.age > 3.5 ? 0 : slot.heat0 * Math.exp(-slot.age / slot.heatTau);

      // Stage 1: Cohesive fracture-hinge bend & hairline crack separation right on the cigarette tip!
      if (slot.hinging) {
        slot.hingeAge += dt;
        const u = slot.hingeDuration > 1e-4 ? Math.min(1, slot.hingeAge / slot.hingeDuration) : 1;
        const { lx, ly } = this.applyHingePose(slot, u);
        if (u >= 1) {
          this.releaseFromHinge(slot, lx, ly);
        }
        continue;
      }

      if (
        slot.age >= slot.maxLife ||
        (!this.ashtrayCollider && this.groundY === null && slot.pos.y < this.emitterPosition.y - 14)
      ) {
        slot.active = false;
        continue;
      }

      // Visible mid-air crumble: tumbling chunks shed a smaller jagged crumb + flake while slightly conserving parent volume!
      if (!slot.splitDone && slot.age > slot.hingeDuration + 0.12 && slot.age < slot.hingeDuration + 0.42 && !slot.resting) {
        slot.splitDone = true;
        // Slightly reduce parent scale so volume visibly transfers into the newly broken crumbs!
        if (slot.radius > 0.16) {
          slot.scaleX *= 0.88;
          slot.scaleY *= 0.88;
          slot.scaleZ *= 0.88;
          slot.length = slot.scaleX;
          slot.radius = (slot.scaleY + slot.scaleZ) * 0.5;
        }
        const subKind = slot.radius > 0.20 ? 'clump' : 'flake';
        const sub = this.allocateSlot(subKind);
        if (sub && !sub.active) {
          const isSubFlake = subKind === 'flake';
          const sz = Math.max(0.045, slot.radius * (isSubFlake ? 0.28 + this.random() * 0.16 : 0.36 + this.random() * 0.18));
          sub.active = true;
          sub.resting = false;
          sub.restZone = 'none';
          sub.persistent = false;
          sub.deposited = false;
          sub.bounced = isSubFlake;
          sub.hinging = false;
          sub.hingeAge = 0;
          sub.hingeDuration = 0;
          sub.crackDust = false;
          sub.releaseSparkBurst = 0;
          sub.age = 0;
          sub.startDelay = 0;
          sub.peelDuration = 0.04;
          sub.maxLife = isSubFlake ? 3.4 + this.random() * 1.2 : 5.2 + this.random() * 1.4;
          sub.restAge = 0;
          sub.restLife = 7;
          sub.scaleX = sz * (1.05 + this.random() * 0.25);
          sub.scaleY = sz * (0.85 + this.random() * 0.25);
          sub.scaleZ = sz * (0.85 + this.random() * 0.25);
          sub.length = sub.scaleX;
          sub.radius = (sub.scaleY + sub.scaleZ) * 0.5;
          sub.x0 = slot.x0;
          sub.droopYc = slot.droopYc;
          sub.heat0 = slot.heat * 0.88;
          sub.heat = sub.heat0;
          sub.heatTau = 0.55;
          sub.splitDone = true;
          sub.gravity = isSubFlake ? 1.45 : 3.0;
          sub.drag = isSubFlake ? 1.55 : 0.72;
          sub.windFactor = isSubFlake ? 0.90 : 0.42;
          sub.flutterAmp = isSubFlake ? 0.44 : 0.18;
          sub.flutterFreq = 3.2 + this.random() * 2.4;
          sub.flutterPhase = this.random() * Math.PI * 2;
          sub.pos.copy(slot.pos);
          sub.pos.x += (this.random() - 0.5) * slot.radius * 0.65;
          sub.pos.y += (this.random() - 0.35) * slot.radius * 0.55;
          sub.pos.z += (this.random() - 0.5) * slot.radius * 0.65;
          sub.quat.copy(slot.quat);
          sub.vel.copy(slot.vel).multiplyScalar(0.76);
          sub.vel.x += (this.random() - 0.5) * 0.55;
          sub.vel.y += 0.10 + this.random() * 0.18;
          sub.vel.z += (this.random() - 0.5) * 0.55;
          sub.angVel.set((this.random() - 0.5) * 5, (this.random() - 0.5) * 5, (this.random() - 0.5) * 5);
          this._poolDirty[sub.meshIndex] = true;
        }
      }

      // Stage 2: Smooth freefall with air drag & organic flutter (tangential release already gave exact initial momentum).
      const postHingeAge = Math.max(0, slot.age - slot.hingeDuration);
      const airRamp = slot.peelDuration > 1e-4 ? smoothstepRange(0, slot.peelDuration, postHingeAge) : 1;
      const dragFactor = Math.exp(-slot.drag * dt);
      slot.vel.multiplyScalar(dragFactor);
      slot.vel.y -= slot.gravity * (0.72 + 0.28 * airRamp) * dt;
      slot.vel.x += wind.x * slot.windFactor * (0.45 + 0.55 * airRamp) * dt;
      slot.vel.z += wind.z * slot.windFactor * (0.45 + 0.55 * airRamp) * dt;

      if (slot.flutterAmp > 0.01) {
        const phase = slot.age * slot.flutterFreq + slot.flutterPhase;
        const sway = slot.flutterAmp * airRamp;
        slot.pos.x += (slot.vel.x + Math.sin(phase) * sway) * dt;
        slot.pos.y += (slot.vel.y + Math.sin(phase * 1.4) * sway * 0.22) * dt;
        slot.pos.z += (slot.vel.z + Math.cos(phase * 0.87) * sway) * dt;
      } else {
        slot.pos.addScaledVector(slot.vel, dt);
      }

      const angDamp = Math.exp(-0.55 * dt);
      slot.angVel.multiplyScalar(angDamp);
      const omega = Math.hypot(slot.angVel.x, slot.angVel.y, slot.angVel.z);
      if (omega > 1e-5) {
        this.tmpAxis.set(slot.angVel.x / omega, slot.angVel.y / omega, slot.angVel.z / omega);
        this.tmpDeltaQuat.setFromAxisAngle(this.tmpAxis, omega * dt);
        slot.quat.premultiply(this.tmpDeltaQuat);
      }

      if (this.ashtrayCollider) {
        const col = this.ashtrayCollider;
        const L = col.layout;
        const rRest = this.effectiveRestRadius(slot);
        let dx = slot.pos.x - L.ashtrayCenterX;
        let dz = slot.pos.z - L.ashtrayCenterZ;
        let radial = Math.hypot(dx, dz);

        if (radial < L.innerRimRadius) {
          // Inside stoneware basin: enforce sloped inner wall containment below rim
          if (slot.pos.y < L.rimY + rRest) {
            const wallR = Math.max(0.25, col.innerWallRadiusAtY(slot.pos.y) - rRest * 0.92);
            if (radial > wallR && radial > 1e-5) {
              const invR = 1 / radial;
              const nx = -dx * invR;
              const nz = -dz * invR;
              slot.pos.x = L.ashtrayCenterX + dx * invR * wallR;
              slot.pos.z = L.ashtrayCenterZ + dz * invR * wallR;
              const vn = slot.vel.x * nx + slot.vel.z * nz;
              if (vn < 0) {
                slot.vel.x -= 1.25 * vn * nx;
                slot.vel.z -= 1.25 * vn * nz;
              }
              slot.vel.x *= 0.65;
              slot.vel.z *= 0.65;
              dx = slot.pos.x - L.ashtrayCenterX;
              dz = slot.pos.z - L.ashtrayCenterZ;
              radial = wallR;
            }
          }

          const preMoundH = col.sampleMoundHeight(slot.pos.x, slot.pos.z);
          const surfaceY = col.bowlFloorY(radial) + preMoundH;
          if (slot.pos.y <= surfaceY + rRest) {
            slot.pos.y = surfaceY + rRest;
            if (!slot.deposited) {
              slot.deposited = true;
              col.depositAsh(slot.pos.x, slot.pos.z, this.slotVolume(slot) * 0.55, false);
            }
            if (!slot.bounced && Math.abs(slot.vel.y) > 1.15) {
              col.sampleMoundGradient(slot.pos.x, slot.pos.z, this._tmpGrad);
              slot.vel.y *= -0.10;
              slot.vel.x = slot.vel.x * 0.34 - this._tmpGrad.dx * 0.48;
              slot.vel.z = slot.vel.z * 0.34 - this._tmpGrad.dz * 0.48;
              slot.angVel.multiplyScalar(0.28);
              slot.scaleY *= 0.92;
              slot.bounced = true;
            } else {
              const settledSurface = col.bowlFloorY(radial) + col.sampleMoundHeight(slot.pos.x, slot.pos.z);
              slot.pos.y = Math.min(L.rimY - 0.04, settledSurface + rRest * 0.95);
              slot.vel.set(0, 0, 0);
              slot.angVel.set(0, 0, 0);
              slot.resting = true;
              slot.restZone = 'ashtray';
              slot.persistent = true;
              slot.restAge = 0;
            }
          }
        } else {
          // Rim lip & outer ceramic wall deflection
          if (radial <= L.outerRadius + rRest * 0.65 && slot.pos.y <= L.rimY + rRest && slot.pos.y >= L.rimY - 0.32) {
            const rimMid = (L.innerRimRadius + L.outerRadius) * 0.5;
            const pushSign = radial < rimMid ? -1 : 1;
            const invR = 1 / Math.max(1e-5, radial);
            slot.pos.y = L.rimY + rRest;
            slot.vel.y = Math.max(0.08, Math.abs(slot.vel.y) * 0.12);
            slot.vel.x = slot.vel.x * 0.45 + dx * invR * pushSign * 0.68;
            slot.vel.z = slot.vel.z * 0.45 + dz * invR * pushSign * 0.68;
            slot.bounced = true;
          } else if (slot.pos.y < L.rimY - 0.32 && radial < L.outerRadius + rRest) {
            const invR = 1 / Math.max(1e-5, radial);
            const outR = L.outerRadius + rRest;
            slot.pos.x = L.ashtrayCenterX + dx * invR * outR;
            slot.pos.z = L.ashtrayCenterZ + dz * invR * outR;
            const ux = dx * invR;
            const uz = dz * invR;
            const vn = slot.vel.x * ux + slot.vel.z * uz;
            if (vn < 0) {
              slot.vel.x -= 1.2 * vn * ux;
              slot.vel.z -= 1.2 * vn * uz;
            }
          }

          // Wooden tabletop catch outside the ashtray
          if (slot.pos.y <= L.tableY + rRest) {
            slot.pos.y = L.tableY + rRest;
            if (!slot.bounced && Math.abs(slot.vel.y) > 1.2) {
              slot.vel.y *= -0.14;
              slot.vel.x *= 0.38;
              slot.vel.z *= 0.38;
              slot.angVel.multiplyScalar(0.3);
              slot.bounced = true;
            } else {
              slot.vel.set(0, 0, 0);
              slot.angVel.set(0, 0, 0);
              slot.resting = true;
              slot.restZone = 'table';
              slot.persistent = false;
              slot.restAge = 0;
              slot.restLife = 36 + this.random() * 12;
            }
          }
        }
      } else if (this.groundY !== null && slot.pos.y <= this.groundY + slot.radius) {
        slot.pos.y = this.groundY + slot.radius;
        if (!slot.bounced && Math.abs(slot.vel.y) > 1.5) {
          slot.vel.y *= -0.15;
          slot.vel.x *= 0.4;
          slot.vel.z *= 0.4;
          slot.angVel.multiplyScalar(0.3);
          slot.bounced = true;
        } else {
          slot.vel.set(0, 0, 0);
          slot.angVel.set(0, 0, 0);
          slot.resting = true;
          slot.restZone = 'table';
          slot.persistent = false;
          slot.restAge = 0;
        }
      }
    }

    this.ashtrayCollider?.syncBedMesh();
    this.syncAllInstances();
  }

  reset({ keepSettled = false } = {}) {
    this.heatFactor = 1.0;
    this.burnProgress = 0.0;
    this.lastAshBurnProgress = 0.0;
    this.manualCooldown = 0;
    this.hasPrevMotion = false;
    this.prevTipVel.set(0, 0, 0);
    this.tipVel.set(0, 0, 0);
    this.uniforms.uGlowIntensity.value = 1.0;
    this.uniforms.uSparkLightIntensity.value = 0;
    for (const slot of this.slots) {
      if (keepSettled && slot.active && slot.resting && slot.restZone === 'ashtray') {
        slot.heat = 0;
        slot.heat0 = 0;
        this._poolDirty[slot.meshIndex] = true;
        continue;
      }
      slot.active = false;
      slot.resting = false;
      slot.restZone = 'none';
      slot.persistent = false;
      slot.deposited = false;
      slot.hinging = false;
      slot.hingeAge = 0;
      slot.releaseSparkBurst = 0;
      slot.heat = 0;
      this._poolDirty[slot.meshIndex] = true;
    }
    if (!keepSettled) {
      this.ashtrayCollider?.clearAshBed();
    }
    this.syncAllInstances(true);
  }

  dispose() {
    this.disposed = true;
    this.group.removeFromParent();
    for (const mesh of this.meshes) mesh.dispose?.();
    for (const geo of this.geometries) geo.dispose();
    this.material.dispose();
    this.meshes = [];
    this.geometries = [];
    this.instanceAttrs = [];
  }
}
