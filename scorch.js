import * as THREE from 'three';
import * as TSL from 'three/tsl';

const BARREL_W = 256;
const BARREL_H = 96;
const TIP_SIZE = 48;
const TWO_PI = Math.PI * 2;
const INV_TWO_PI = 1 / TWO_PI;

const MAX_SCORCH_DIST = 1.15;
const MAX_SCORCH_DIST_SQ = MAX_SCORCH_DIST * MAX_SCORCH_DIST;
const CORE_SCORCH_DIST = 0.65;
const X_SLICE_PAD = 1.35;
const HEAT_COOL_TAU = 0.80;
const HEAT_RISE_TAU = 0.18;
const BARREL_SCORCH_RATE = 0.95;
const TIP_SCORCH_RATE = 1.05;
const TOBACCO_FACE_X = -0.012;

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-6) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / span);
  return t * t * (3 - 2 * t);
}

function isTslAvailable() {
  return typeof TSL !== 'undefined' && typeof TSL?.Fn === 'function' && typeof TSL?.uniform === 'function';
}

function makeUniform(initial) {
  return isTslAvailable() ? TSL.uniform(initial) : { value: initial };
}

function createScorchTexture(data, width, height, wrapS, wrapT) {
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = wrapS;
  tex.wrapT = wrapT;
  tex.generateMipmaps = false;
  tex.flipY = false;
  if (THREE.NoColorSpace !== undefined) tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createPlaceholderTexture(rgba, isSrgb) {
  const data = new Uint8Array(rgba);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  if (isSrgb && THREE.SRGBColorSpace !== undefined) {
    tex.colorSpace = THREE.SRGBColorSpace;
  } else if (!isSrgb && THREE.NoColorSpace !== undefined) {
    tex.colorSpace = THREE.NoColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

function buildNoiseHelpers() {
  const hash31 = TSL.Fn(([pIn]) => {
    const p0 = TSL.fract(pIn.mul(0.1031)).toVar();
    const d = TSL.dot(p0, p0.yzx.add(TSL.vec3(33.33, 33.33, 33.33)));
    const p = p0.add(TSL.vec3(d, d, d)).toVar();
    return TSL.fract(p.x.add(p.y).mul(p.z));
  });
  hash31.setLayout?.({
    name: 'scorchHash31',
    type: 'float',
    inputs: [{ name: 'pIn', type: 'vec3' }],
  });

  const noise3D = TSL.Fn(([p]) => {
    const i = TSL.floor(p).toVar();
    const fRaw = TSL.fract(p).toVar();
    const f = fRaw.mul(fRaw).mul(TSL.vec3(3.0, 3.0, 3.0).sub(fRaw.mul(2.0))).toVar();
    const n000 = hash31(i);
    const n100 = hash31(i.add(TSL.vec3(1.0, 0.0, 0.0)));
    const n010 = hash31(i.add(TSL.vec3(0.0, 1.0, 0.0)));
    const n110 = hash31(i.add(TSL.vec3(1.0, 1.0, 0.0)));
    const n001 = hash31(i.add(TSL.vec3(0.0, 0.0, 1.0)));
    const n101 = hash31(i.add(TSL.vec3(1.0, 0.0, 1.0)));
    const n011 = hash31(i.add(TSL.vec3(0.0, 1.0, 1.0)));
    const n111 = hash31(i.add(TSL.vec3(1.0, 1.0, 1.0)));
    const x00 = TSL.mix(n000, n100, f.x);
    const x10 = TSL.mix(n010, n110, f.x);
    const x01 = TSL.mix(n001, n101, f.x);
    const x11 = TSL.mix(n011, n111, f.x);
    return TSL.mix(TSL.mix(x00, x10, f.y), TSL.mix(x01, x11, f.y), f.z);
  });
  noise3D.setLayout?.({
    name: 'scorchNoise3D',
    type: 'float',
    inputs: [{ name: 'p', type: 'vec3' }],
  });

  const fbm = TSL.Fn(([p]) => {
    const p0 = p.toVar();
    const o0 = noise3D(p0).mul(0.5);
    const p1 = p0.mul(2.1).toVar();
    const o1 = noise3D(p1).mul(0.25);
    const p2 = p1.mul(2.1).toVar();
    const o2 = noise3D(p2).mul(0.125);
    const p3 = p2.mul(2.1).toVar();
    const o3 = noise3D(p3).mul(0.0625);
    return o0.add(o1).add(o2).add(o3);
  });
  fbm.setLayout?.({
    name: 'scorchFbm',
    type: 'float',
    inputs: [{ name: 'p', type: 'vec3' }],
  });

  const calcAshColor = TSL.Fn(([nCoord, nBase, nDetail, dVal]) => {
    const crackNet1 = TSL.float(1.0).sub(TSL.abs(fbm(nCoord.mul(TSL.vec3(1.4, 2.8, 2.8))).sub(0.5)).mul(2.0));
    const crackNet2 = TSL.float(1.0).sub(TSL.abs(noise3D(nCoord.mul(TSL.vec3(3.2, 2.0, 2.0))).sub(0.5)).mul(2.0));
    const deepCrack = TSL.max(TSL.smoothstep(0.76, 0.96, crackNet1), TSL.smoothstep(0.80, 0.97, crackNet2));

    const h1 = nBase.mul(0.6).add(nDetail.mul(0.4)).toVar();
    const off = nCoord.add(TSL.vec3(0.08, 0.08, 0.0)).toVar();
    const h2 = fbm(off).mul(0.6).add(noise3D(off.mul(3.8)).mul(0.4));
    const bumpLight = TSL.clamp(TSL.float(0.90).add(h1.sub(h2).mul(2.8)), 0.50, 1.35);

    const ashDark = TSL.vec3(0.11, 0.108, 0.104);
    const ashMid = TSL.vec3(0.42, 0.41, 0.395);
    const ashLight = TSL.vec3(0.84, 0.82, 0.78);

    const col0 = TSL.mix(ashDark, ashMid, TSL.smoothstep(0.18, 0.50, h1));
    const col1 = TSL.mix(col0, ashLight, TSL.smoothstep(0.44, 0.70, h1).mul(0.90));
    const edgeDarken = TSL.mix(0.58, 1.0, TSL.smoothstep(0.025, 0.14, dVal));
    const col2 = col1.mul(edgeDarken).mul(bumpLight);
    return TSL.mix(col2, TSL.vec3(0.014, 0.014, 0.014), deepCrack.mul(0.68));
  });
  calcAshColor.setLayout?.({
    name: 'scorchCalcAshColor',
    type: 'vec3',
    inputs: [
      { name: 'nCoord', type: 'vec3' },
      { name: 'nBase', type: 'float' },
      { name: 'nDetail', type: 'float' },
      { name: 'dVal', type: 'float' },
    ],
  });

  return { hash31, noise3D, fbm, calcAshColor };
}

function invertAffineElements(m, outElements) {
  const a00 = m[0], a10 = m[1], a20 = m[2];
  const a01 = m[4], a11 = m[5], a21 = m[6];
  const a02 = m[8], a12 = m[9], a22 = m[10];
  const det =
    a00 * (a11 * a22 - a12 * a21) -
    a01 * (a10 * a22 - a12 * a20) +
    a02 * (a10 * a21 - a11 * a20);
  if (Math.abs(det) <= 1e-10) {
    outElements[0] = 1; outElements[1] = 0; outElements[2] = 0; outElements[3] = 0;
    outElements[4] = 0; outElements[5] = 1; outElements[6] = 0; outElements[7] = 0;
    outElements[8] = 0; outElements[9] = 0; outElements[10] = 1; outElements[11] = 0;
    outElements[12] = -m[12]; outElements[13] = -m[13]; outElements[14] = -m[14]; outElements[15] = 1;
    return false;
  }
  const invDet = 1 / det;
  const r00 = (a11 * a22 - a12 * a21) * invDet;
  const r01 = (a02 * a21 - a01 * a22) * invDet;
  const r02 = (a01 * a12 - a02 * a11) * invDet;
  const r10 = (a12 * a20 - a10 * a22) * invDet;
  const r11 = (a00 * a22 - a02 * a20) * invDet;
  const r12 = (a02 * a10 - a00 * a12) * invDet;
  const r20 = (a10 * a21 - a11 * a20) * invDet;
  const r21 = (a01 * a20 - a00 * a21) * invDet;
  const r22 = (a00 * a11 - a01 * a10) * invDet;
  const tx = m[12], ty = m[13], tz = m[14];

  outElements[0] = r00; outElements[1] = r10; outElements[2] = r20; outElements[3] = 0;
  outElements[4] = r01; outElements[5] = r11; outElements[6] = r21; outElements[7] = 0;
  outElements[8] = r02; outElements[9] = r12; outElements[10] = r22; outElements[11] = 0;
  outElements[12] = -(r00 * tx + r01 * ty + r02 * tz);
  outElements[13] = -(r10 * tx + r11 * ty + r12 * tz);
  outElements[14] = -(r20 * tx + r21 * ty + r22 * tz);
  outElements[15] = 1;
  return true;
}

export class CigaretteScorchSystem {
  constructor({ length = 8.4, radius = 0.58 } = {}) {
    this.length = Number.isFinite(length) && length > 0 ? length : 8.4;
    this.radius = Number.isFinite(radius) && radius > 0 ? radius : 0.58;
    this.xMin = -(this.length + 0.02);
    this.xSpan = this.length + 0.10;
    this.invXSpan = 1 / this.xSpan;
    this.tipExtent = this.radius * (0.62 / 0.58);

    this.barrelWidth = BARREL_W;
    this.barrelHeight = BARREL_H;
    this.tipSize = TIP_SIZE;

    const barrelCount = BARREL_W * BARREL_H;
    const tipCount = TIP_SIZE * TIP_SIZE;

    this.barrelData = new Uint8Array(barrelCount * 4);
    this.barrelScorchF = new Float32Array(barrelCount);
    this.barrelHeatF = new Float32Array(barrelCount);

    this.tipData = new Uint8Array(tipCount * 4);
    this.tipScorchF = new Float32Array(tipCount);
    this.tipHeatF = new Float32Array(tipCount);

    this.barrelTex = createScorchTexture(
      this.barrelData,
      BARREL_W,
      BARREL_H,
      THREE.ClampToEdgeWrapping,
      THREE.RepeatWrapping,
    );
    this.tipTex = createScorchTexture(
      this.tipData,
      TIP_SIZE,
      TIP_SIZE,
      THREE.ClampToEdgeWrapping,
      THREE.ClampToEdgeWrapping,
    );

    this._placeholderAlbedo = createPlaceholderTexture([255, 255, 255, 255], true);
    this._placeholderNormal = createPlaceholderTexture([128, 128, 255, 255], false);
    this._placeholderRoughness = createPlaceholderTexture([255, 255, 255, 255], false);

    this.uniforms = {
      uScorchMap: { value: this.barrelTex },
      uTipScorchMap: { value: this.tipTex },
      uScorchActive: makeUniform(0.0),
      uScorchXMin: makeUniform(this.xMin),
      uScorchInvXSpan: makeUniform(this.invXSpan),
      uTipInvHalfExtent: makeUniform(0.5 / this.tipExtent),
      uBurnX: makeUniform(-0.22),
      uAshTipX: makeUniform(0.12),
      uGlowIntensity: makeUniform(1.0),
      uTime: makeUniform(0.0),
      uIgnition: makeUniform(0.0),
      uFlameHeat: makeUniform(0.0),
      uFlameDir: makeUniform(new THREE.Vector3(0, -1, 0)),
      uGroupMatrix: makeUniform(new THREE.Matrix4()),
      uInvGroupMatrix: makeUniform(new THREE.Matrix4()),
    };

    // Original TV1 material references (kept so async GLB maps can be mirrored cleanly)
    this._origBodyMat = null;
    this._origTobaccoMat = null;
    this._origCapMat = null;

    // Unified TSL MeshStandardNodeMaterials (created lazily on attachToCigarette)
    this._nodeBodyMat = null;
    this._nodeTobaccoMat = null;
    this._nodeCapMat = null;
    this._bodyMapNode = null;
    this._bodyNormalTexNode = null;
    this._bodyRoughTexNode = null;
    this._syncedBodyMaps = { map: null, normalMap: null, roughnessMap: null };

    // Precompute local cylinder & tobacco-face coordinates (zero trig or allocations per frame)
    this._barrelX = new Float32Array(BARREL_W);
    for (let ix = 0; ix < BARREL_W; ix++) {
      this._barrelX[ix] = this.xMin + ((ix + 0.5) / BARREL_W) * this.xSpan;
    }
    this._barrelCos = new Float32Array(BARREL_H);
    this._barrelSin = new Float32Array(BARREL_H);
    this._barrelY = new Float32Array(BARREL_H);
    this._barrelZ = new Float32Array(BARREL_H);
    for (let iy = 0; iy < BARREL_H; iy++) {
      const theta = ((iy + 0.5) / BARREL_H - 0.5) * TWO_PI;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      this._barrelCos[iy] = c;
      this._barrelSin[iy] = s;
      this._barrelY[iy] = this.radius * c;
      this._barrelZ[iy] = this.radius * s;
    }
    this._tipCoord = new Float32Array(TIP_SIZE);
    for (let i = 0; i < TIP_SIZE; i++) {
      this._tipCoord[i] = ((i + 0.5) / TIP_SIZE - 0.5) * 2 * this.tipExtent;
    }

    this.hasAnyScorch = false;
    this.hasLiveHeat = false;
    this.hasTipLiveHeat = false;
    this._liveMinIx = BARREL_W;
    this._liveMaxIx = -1;

    // Pre-allocated inverse-transform scratch (zero per-frame allocations)
    this._invRows = new Float64Array(9);
    this._invOrigin = new Float64Array(3);
  }

  _ensureNodeMaterials() {
    if (this._nodeBodyMat || typeof THREE.MeshStandardNodeMaterial !== 'function' || !isTslAvailable()) {
      return Boolean(this._nodeBodyMat);
    }

    const { hash31, noise3D, fbm, calcAshColor } = buildNoiseHelpers();
    const u = this.uniforms;
    const barrelTex = this.barrelTex;
    const tipTex = this.tipTex;

    const buildPositionNode = () => TSL.Fn(() => {
      const outPos = TSL.positionGeometry.toVar();
      const wPos = TSL.modelWorldMatrix.mul(TSL.vec4(outPos, 1.0));
      const cPos = u.uInvGroupMatrix.mul(wPos).xyz.toVar();

      const inShrinkBand = u.uIgnition.greaterThan(0.015)
        .and(cPos.x.greaterThan(u.uBurnX.sub(0.10)))
        .and(cPos.x.greaterThan(-5.58))
        .and(cPos.x.lessThan(0.25));

      TSL.If(inShrinkBand, () => {
        const shrinkMask = TSL.smoothstep(u.uBurnX.sub(0.03), u.uBurnX.add(0.12), cPos.x)
          .mul(TSL.smoothstep(0.35, 0.95, u.uIgnition));
        const ashDist = TSL.max(0.0, cPos.x.sub(u.uBurnX));
        const wobble = hash31(TSL.floor(cPos.mul(22.0))).sub(0.5).mul(0.035).mul(shrinkMask);
        const yzScale = TSL.float(1.0).sub(shrinkMask.mul(0.10)).add(wobble);
        const nextY = cPos.y.mul(yzScale).sub(ashDist.mul(ashDist).mul(0.055).mul(shrinkMask));
        const nextZ = cPos.z.mul(yzScale);
        const newWorld = u.uGroupMatrix.mul(TSL.vec4(cPos.x, nextY, nextZ, 1.0));
        outPos.assign(TSL.modelWorldMatrixInverse.mul(newWorld).xyz);
      });

      return outPos;
    })();

    const calcBarrelUv = (cigPos) => {
      const scU = TSL.clamp(cigPos.x.sub(u.uScorchXMin).mul(u.uScorchInvXSpan), 0.0, 1.0);
      const hasRad = TSL.abs(cigPos.y).add(TSL.abs(cigPos.z)).greaterThan(1e-5);
      const scAng = TSL.select(hasRad, TSL.atan(cigPos.z, cigPos.y), TSL.float(0.0));
      const scV = scAng.mul(0.15915494309).add(0.5);
      return TSL.vec2(scU, scV);
    };

    const calcTipUv = (cigPos) => TSL.vec2(
      TSL.clamp(cigPos.y.mul(u.uTipInvHalfExtent).add(0.5), 0.0, 1.0),
      TSL.clamp(cigPos.z.mul(u.uTipInvHalfExtent).add(0.5), 0.0, 1.0),
    );

    // 1. BODY MATERIAL (CigaretteBarrel, FilterButtCap, FrontPaperRim)
    this._bodyMapNode = TSL.texture(this._placeholderAlbedo, TSL.uv());
    this._bodyNormalTexNode = TSL.texture(this._placeholderNormal, TSL.uv());
    this._bodyRoughTexNode = TSL.texture(this._placeholderRoughness, TSL.uv());

    const bodyMat = new THREE.MeshStandardNodeMaterial({
      color: 0xffffff,
      roughness: 0.90,
      metalness: 0.0,
    });
    const vCigPosBody = TSL.varying(u.uInvGroupMatrix.mul(TSL.vec4(TSL.positionWorld, 1.0)).xyz, 'vCigPos');
    bodyMat.positionNode = buildPositionNode();
    bodyMat.normalNode = TSL.normalMap(this._bodyNormalTexNode);

    bodyMat.colorNode = TSL.Fn(() => {
      const baseRgb = this._bodyMapNode.rgb;
      const outRgb = baseRgb.toVar();
      const cigPos = vCigPosBody;

      const inActiveZone = cigPos.x.greaterThan(u.uBurnX.sub(0.34)).and(u.uIgnition.greaterThan(0.01))
        .or(cigPos.x.greaterThan(u.uAshTipX.sub(0.12)));

      const nCoord = cigPos.mul(16.0).toVar();
      const nBase = TSL.float(0.5).toVar();
      const nDetail = TSL.float(0.5).toVar();
      TSL.If(inActiveZone, () => {
        nBase.assign(fbm(nCoord));
        nDetail.assign(noise3D(nCoord.mul(3.8)));
      });

      // Jagged ash tip discard
      TSL.If(cigPos.x.greaterThan(u.uAshTipX.sub(0.12)), () => {
        const jaggedTipX = u.uAshTipX.add(nBase.sub(0.5).mul(0.12)).add(nDetail.sub(0.5).mul(0.04));
        TSL.If(cigPos.x.greaterThan(jaggedTipX), () => {
          TSL.Discard();
        });
      });

      // Active burn line + ash column albedo
      TSL.If(cigPos.x.greaterThan(-5.58).and(u.uIgnition.greaterThan(0.02)), () => {
        const jaggedBurnX = u.uBurnX.add(nBase.sub(0.5).mul(0.15)).add(nDetail.sub(0.5).mul(0.05));
        const d = cigPos.x.sub(jaggedBurnX);
        const litBlend = TSL.smoothstep(0.38, 0.96, u.uIgnition);

        TSL.If(d.greaterThan(0.025), () => {
          const ashCol = calcAshColor(nCoord, nBase, nDetail, d);
          outRgb.assign(TSL.mix(outRgb, ashCol, litBlend));
        }).ElseIf(d.greaterThan(-0.04), () => {
          const charBlack = TSL.vec3(0.008, 0.006, 0.006);
          outRgb.assign(TSL.mix(outRgb, charBlack, litBlend));
        }).ElseIf(d.greaterThan(-0.17), () => {
          const scorchEdge = TSL.smoothstep(-0.17, -0.04, d);
          const brownPaper = outRgb.mul(TSL.vec3(0.42, 0.20, 0.06));
          const sootBlack = TSL.vec3(0.008, 0.006, 0.006);
          const edgeCol = TSL.mix(brownPaper, sootBlack, TSL.pow(TSL.max(scorchEdge, 1e-5), 1.5));
          outRgb.assign(TSL.mix(outRgb, edgeCol, litBlend));
        });
      });

      // Persistent full-body scorch (barrelTex 256x96, explicit level(0) for WGSL uniform control flow)
      TSL.If(u.uScorchActive.greaterThan(0.5), () => {
        const sc = TSL.texture(barrelTex, calcBarrelUv(cigPos)).level(0);
        TSL.If(sc.r.greaterThanEqual(0.004), () => {
          const scAshKeep = TSL.float(1.0).sub(
            TSL.smoothstep(0.35, 0.72, u.uIgnition)
              .mul(TSL.smoothstep(u.uBurnX.sub(0.03), u.uBurnX.add(0.02), cigPos.x)),
          );
          TSL.If(scAshKeep.greaterThan(0.001), () => {
            const scPos = cigPos.mul(15.0);
            const scFbm = fbm(scPos);
            const scFine = noise3D(scPos.mul(3.6));
            const scEdgeNoise = scFbm.sub(0.48).mul(0.28).add(scFine.sub(0.5).mul(0.11));
            const edgeGate = TSL.smoothstep(0.015, 0.22, sc.r)
              .mul(TSL.float(1.0).sub(TSL.smoothstep(0.75, 1.0, sc.r).mul(0.55)));
            const scAmt = TSL.clamp(sc.r.add(scEdgeNoise.mul(edgeGate)), 0.0, 1.0);

            const scOrig = outRgb;
            const scToast = scOrig.mul(TSL.vec3(0.38, 0.15, 0.035));
            const scUmber = TSL.mix(
              TSL.vec3(0.036, 0.011, 0.003),
              TSL.vec3(0.007, 0.005, 0.0045),
              TSL.smoothstep(0.38, 0.72, scAmt),
            );
            const scChar = TSL.vec3(0.0035, 0.003, 0.003).mul(TSL.float(0.84).add(scFine.mul(0.32)));

            const colA = TSL.mix(scOrig, scToast, TSL.smoothstep(0.06, 0.38, scAmt));
            const colB = TSL.mix(colA, scUmber, TSL.smoothstep(0.38, 0.72, scAmt));
            const scCol = TSL.mix(colB, scChar, TSL.smoothstep(0.72, 0.96, scAmt));
            outRgb.assign(TSL.mix(scOrig, scCol, scAshKeep));
          });
        });
      });

      return outRgb;
    })();

    bodyMat.emissiveNode = TSL.Fn(() => {
      const outEmissive = TSL.vec3(0.0, 0.0, 0.0).toVar();
      const cigPos = vCigPosBody;

      // Active ember band & inner ash heat glow
      TSL.If(
        cigPos.x.greaterThan(-5.58)
          .and(u.uIgnition.greaterThan(0.02))
          .and(cigPos.x.greaterThan(u.uBurnX.sub(0.18))),
        () => {
          const nCoord = cigPos.mul(16.0);
          const nBase = fbm(nCoord);
          const nDetail = noise3D(nCoord.mul(3.8));
          const emberPulse = fbm(nCoord.mul(1.6).add(TSL.vec3(u.uTime.mul(0.22))));
          const jaggedBurnX = u.uBurnX.add(nBase.sub(0.5).mul(0.15)).add(nDetail.sub(0.5).mul(0.05));
          const d = cigPos.x.sub(jaggedBurnX);
          const litBlend = TSL.smoothstep(0.38, 0.96, u.uIgnition);

          TSL.If(d.greaterThan(0.025), () => {
            const dFade = TSL.float(1.0).sub(TSL.smoothstep(0.025, 0.26, d));
            const innerHeat = dFade.mul(TSL.smoothstep(0.52, 0.85, emberPulse))
              .mul(u.uGlowIntensity).mul(u.uIgnition);
            outEmissive.assign(outEmissive.add(TSL.vec3(1.55, 0.10, 0.004).mul(innerHeat).mul(litBlend)));
          }).ElseIf(d.greaterThan(-0.04), () => {
            const band = TSL.smoothstep(-0.04, -0.004, d)
              .mul(TSL.float(1.0).sub(TSL.smoothstep(0.004, 0.045, d)));
            const hotVein = TSL.smoothstep(0.30, 0.80, emberPulse.mul(0.6).add(nDetail.mul(0.4)));
            const fireCol = TSL.mix(TSL.vec3(0.85, 0.035, 0.002), TSL.vec3(2.40, 0.48, 0.025), hotVein);
            const drive = u.uIgnition.mul(0.95).add(u.uGlowIntensity.mul(1.15));
            outEmissive.assign(outEmissive.add(fireCol.mul(drive).mul(hotVein).mul(band).mul(litBlend)));
          });
        },
      );

      // Live incandescent scorch veins from persistent barrelTex G channel
      TSL.If(u.uScorchActive.greaterThan(0.5), () => {
        const sc = TSL.texture(barrelTex, calcBarrelUv(cigPos)).level(0);
        TSL.If(sc.g.greaterThan(0.004), () => {
          const scAshKeep = TSL.float(1.0).sub(
            TSL.smoothstep(0.35, 0.72, u.uIgnition)
              .mul(TSL.smoothstep(u.uBurnX.sub(0.03), u.uBurnX.add(0.02), cigPos.x)),
          );
          TSL.If(scAshKeep.greaterThan(0.001), () => {
            const scPos = cigPos.mul(15.0);
            const scFine = noise3D(scPos.mul(3.6));
            const scPulse = fbm(scPos.mul(1.45).add(TSL.vec3(u.uTime.mul(0.38), u.uTime.mul(-0.24), u.uTime.mul(0.19))));
            const scVein = TSL.smoothstep(0.24, 0.80, scPulse.mul(0.58).add(scFine.mul(0.42)));
            const scEmberGate = TSL.smoothstep(0.18, 0.72, sc.r);
            const scRimGlow = TSL.smoothstep(0.06, 0.42, sc.r)
              .mul(TSL.float(1.0).sub(TSL.smoothstep(0.55, 0.95, sc.r)))
              .mul(0.30);
            const scGlowDrive = sc.g.mul(scEmberGate.mul(TSL.float(0.38).add(scVein.mul(0.92))).add(scRimGlow));
            const scGlowCol = TSL.mix(
              TSL.vec3(1.15, 0.065, 0.003),
              TSL.vec3(2.85, 0.62, 0.035),
              TSL.smoothstep(0.28, 0.86, scVein.mul(sc.g)),
            );
            outEmissive.assign(outEmissive.add(scGlowCol.mul(scGlowDrive).mul(scAshKeep)));
          });
        });
      });

      return outEmissive;
    })();

    bodyMat.roughnessNode = TSL.Fn(() => {
      const baseRough = TSL.float(0.90).mul(this._bodyRoughTexNode.g);
      const outRough = baseRough.toVar();
      const cigPos = vCigPosBody;

      const ashRoughMask = TSL.smoothstep(u.uBurnX.sub(0.05), u.uBurnX.add(0.04), cigPos.x)
        .mul(TSL.smoothstep(0.38, 0.96, u.uIgnition));
      outRough.assign(TSL.mix(outRough, 0.97, ashRoughMask));

      TSL.If(u.uScorchActive.greaterThan(0.5), () => {
        const sc = TSL.texture(barrelTex, calcBarrelUv(cigPos)).level(0);
        outRough.assign(TSL.mix(outRough, 0.98, TSL.smoothstep(0.15, 0.72, sc.r)));
      });

      return outRough;
    })();

    bodyMat.uniforms = u;
    bodyMat.userData = { _scorchNodeMat: true, _scorchPatched: true, _scorchMode: 'body' };

    // 2. TOBACCO FACE MATERIAL (FrontTobaccoCap)
    const tobaccoMat = new THREE.MeshStandardNodeMaterial({
      color: 0xffffff,
      roughness: 0.96,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    const vCigPosTob = TSL.varying(u.uInvGroupMatrix.mul(TSL.vec4(TSL.positionWorld, 1.0)).xyz, 'vCigPos');
    tobaccoMat.positionNode = buildPositionNode();

    tobaccoMat.colorNode = TSL.Fn(() => {
      const cigPos = vCigPosTob;
      const tc = cigPos.mul(22.0).toVar();
      const strand1 = fbm(TSL.vec3(tc.y.mul(1.9).add(tc.z.mul(0.8)), tc.z.mul(0.55).sub(tc.y.mul(0.4)), 2.3));
      const strand2 = fbm(TSL.vec3(tc.z.mul(2.1).sub(tc.y.mul(0.9)), tc.y.mul(0.65).add(tc.z.mul(0.5)), 9.7));
      const shred = TSL.clamp(strand1.mul(0.58).add(strand2.mul(0.42)), 0.0, 1.0);
      const pore = TSL.smoothstep(0.18, 0.62, noise3D(tc.mul(2.4)));

      const darkLeaf = TSL.vec3(0.018, 0.006, 0.002);
      const midBurley = TSL.vec3(0.11, 0.036, 0.008);
      const goldVirginia = TSL.vec3(0.28, 0.11, 0.022);
      const tob0 = TSL.mix(darkLeaf, midBurley, TSL.smoothstep(0.22, 0.58, shred));
      const outRgb = TSL.mix(tob0, goldVirginia, TSL.smoothstep(0.56, 0.86, shred))
        .mul(TSL.float(0.62).add(pore.mul(0.52)))
        .toVar();

      // Persistent tobacco-face scorch (tipTex 48x48, never rotates!)
      TSL.If(u.uScorchActive.greaterThan(0.5), () => {
        const sc = TSL.texture(tipTex, calcTipUv(cigPos)).level(0);
        TSL.If(sc.r.greaterThanEqual(0.004), () => {
          const scPos = cigPos.mul(20.0).toVar();
          const scFbm = fbm(scPos);
          const scFine = noise3D(scPos.mul(3.4));
          const scAmt = TSL.clamp(
            sc.r.add(scFbm.sub(0.5).mul(0.24).mul(TSL.smoothstep(0.02, 0.25, sc.r))),
            0.0,
            1.0,
          );
          const scDark = outRgb.mul(TSL.vec3(0.20, 0.08, 0.025));
          const scChar = TSL.vec3(0.004, 0.003, 0.0025).mul(TSL.float(0.80).add(scFine.mul(0.40)));
          const darkened = TSL.mix(outRgb, scDark, TSL.smoothstep(0.05, 0.42, scAmt));
          outRgb.assign(TSL.mix(darkened, scChar, TSL.smoothstep(0.40, 0.85, scAmt)));
        });
      });

      // Only evaluate jagged ash-tip discard & ash face conversion once cigarette is actively igniting
      TSL.If(u.uIgnition.greaterThan(0.55), () => {
        const nCoord = cigPos.mul(16.0).toVar();
        const nBase = fbm(nCoord).toVar();
        const nDetail = noise3D(nCoord.mul(3.8)).toVar();

        TSL.If(cigPos.x.greaterThan(u.uAshTipX.sub(0.12)), () => {
          const jaggedTipX = u.uAshTipX.add(nBase.sub(0.5).mul(0.12)).add(nDetail.sub(0.5).mul(0.04));
          TSL.If(cigPos.x.greaterThan(jaggedTipX), () => {
            TSL.Discard();
          });
        });

        const ashFace = calcAshColor(nCoord, nBase, nDetail, TSL.float(0.20));
        outRgb.assign(TSL.mix(outRgb, ashFace, TSL.smoothstep(0.60, 0.96, u.uIgnition)));
      });

      return outRgb;
    })();

    tobaccoMat.emissiveNode = TSL.Fn(() => {
      const outEmissive = TSL.vec3(0.0, 0.0, 0.0).toVar();
      const cigPos = vCigPosTob;
      const tobKeep = TSL.float(1.0).sub(TSL.smoothstep(0.58, 0.94, u.uIgnition));

      TSL.If(u.uIgnition.greaterThan(0.25), () => {
        const nCoord = cigPos.mul(16.0);
        const tc = cigPos.mul(22.0);
        const strand1 = fbm(TSL.vec3(tc.y.mul(1.9).add(tc.z.mul(0.8)), tc.z.mul(0.55).sub(tc.y.mul(0.4)), 2.3));
        const distAhead = TSL.max(0.0, cigPos.x.sub(u.uBurnX));
        const capCool = TSL.float(1.0).sub(TSL.smoothstep(0.14, 0.46, distAhead));
        const pulse = fbm(nCoord.mul(1.5).add(TSL.vec3(u.uTime.mul(0.35))));
        const emberDrive = TSL.smoothstep(0.28, 0.92, u.uIgnition).mul(capCool);
        const emberMask = TSL.smoothstep(0.32, 0.84, pulse.mul(0.60).add(strand1.mul(0.40))).mul(emberDrive);
        const litGlow = TSL.smoothstep(0.55, 0.98, u.uIgnition)
          .mul(capCool)
          .mul(TSL.smoothstep(0.46, 0.86, pulse))
          .mul(TSL.float(0.28).add(u.uGlowIntensity.mul(0.68)));
        const emberCol = TSL.mix(
          TSL.vec3(1.10, 0.05, 0.002),
          TSL.vec3(2.55, 0.56, 0.03),
          TSL.smoothstep(0.35, 0.85, emberMask),
        );
        outEmissive.assign(outEmissive.add(emberCol.mul(TSL.max(emberMask.mul(1.05), litGlow))));
      });

      TSL.If(u.uScorchActive.greaterThan(0.5), () => {
        const sc = TSL.texture(tipTex, calcTipUv(cigPos)).level(0);
        TSL.If(sc.g.greaterThan(0.004), () => {
          const scPos = cigPos.mul(20.0);
          const scFine = noise3D(scPos.mul(3.4));
          const scPulse = fbm(scPos.mul(1.35).add(TSL.vec3(u.uTime.mul(0.36))));
          const scVein = TSL.smoothstep(0.26, 0.82, scPulse.mul(0.58).add(scFine.mul(0.42)));
          const scEmberGate = TSL.smoothstep(0.12, 0.68, sc.r);
          const scGlowCol = TSL.mix(
            TSL.vec3(1.15, 0.065, 0.003),
            TSL.vec3(2.85, 0.62, 0.035),
            TSL.smoothstep(0.25, 0.85, scVein.mul(sc.g)),
          );
          const gain = sc.g
            .mul(TSL.float(0.28).add(scEmberGate.mul(0.85)))
            .mul(TSL.float(0.42).add(scVein.mul(0.78)))
            .mul(TSL.float(0.35).add(tobKeep.mul(0.65)));
          outEmissive.assign(outEmissive.add(scGlowCol.mul(gain)));
        });
      });

      return outEmissive;
    })();

    tobaccoMat.roughnessNode = TSL.float(0.96);
    tobaccoMat.uniforms = u;
    tobaccoMat.userData = { _scorchNodeMat: true, _scorchPatched: true, _scorchMode: 'tobacco' };

    // 3. ASH PLUG CAP MATERIAL (AshPlugMesh)
    const capMat = new THREE.MeshStandardNodeMaterial({
      color: 0xffffff,
      roughness: 0.96,
      metalness: 0.0,
    });
    const vCigPosCap = TSL.varying(u.uInvGroupMatrix.mul(TSL.vec4(TSL.positionWorld, 1.0)).xyz, 'vCigPos');
    capMat.positionNode = buildPositionNode();

    capMat.colorNode = TSL.Fn(() => {
      const cigPos = vCigPosCap;
      const nCoord = cigPos.mul(16.0);
      const nBase = fbm(nCoord);
      const nDetail = noise3D(nCoord.mul(3.8));
      const jaggedBurnX = u.uBurnX.add(nBase.sub(0.5).mul(0.15)).add(nDetail.sub(0.5).mul(0.05));
      const d = TSL.max(0.04, cigPos.x.sub(jaggedBurnX));
      return calcAshColor(nCoord, nBase, nDetail, d);
    })();

    capMat.emissiveNode = TSL.Fn(() => {
      const outEmissive = TSL.vec3(0.0, 0.0, 0.0).toVar();
      const cigPos = vCigPosCap;
      TSL.If(u.uIgnition.greaterThan(0.02), () => {
        const nCoord = cigPos.mul(16.0);
        const nBase = fbm(nCoord);
        const nDetail = noise3D(nCoord.mul(3.8));
        const emberPulse = fbm(nCoord.mul(1.6).add(TSL.vec3(u.uTime.mul(0.22))));
        const jaggedBurnX = u.uBurnX.add(nBase.sub(0.5).mul(0.15)).add(nDetail.sub(0.5).mul(0.05));
        const d = TSL.max(0.04, cigPos.x.sub(jaggedBurnX));
        const litBlend = TSL.smoothstep(0.38, 0.96, u.uIgnition);
        const dFade = TSL.float(1.0).sub(TSL.smoothstep(0.025, 0.26, d));
        const innerHeat = dFade.mul(TSL.smoothstep(0.52, 0.85, emberPulse))
          .mul(u.uGlowIntensity).mul(u.uIgnition);
        outEmissive.assign(TSL.vec3(1.55, 0.10, 0.004).mul(innerHeat).mul(litBlend));
      });
      return outEmissive;
    })();

    capMat.roughnessNode = TSL.float(0.97);
    capMat.uniforms = u;
    capMat.userData = { _scorchNodeMat: true, _scorchPatched: true, _scorchMode: 'cap' };

    this._nodeBodyMat = bodyMat;
    this._nodeTobaccoMat = tobaccoMat;
    this._nodeCapMat = capMat;
    return true;
  }

  attachToCigarette(cigaretteGroup) {
    if (!cigaretteGroup) return 0;
    const hasNodes = this._ensureNodeMaterials();
    let patched = 0;

    const handleObj = (obj) => {
      if (!obj || !obj.material) return;
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (!mat || typeof mat !== 'object') return;
      if (mat.userData?._scorchNodeMat) return;

      const matName = typeof mat.name === 'string' ? mat.name.toLowerCase() : '';
      const isCap = obj.name === 'AshPlugMesh' || matName.includes('ash-cap');
      const isTobacco =
        obj.name === 'FrontTobaccoCap' ||
        obj.name === 'TobaccoFaceMesh' ||
        matName.includes('tobacco');

      if (isCap) {
        if (!this._origCapMat) this._origCapMat = mat;
        if (hasNodes && this._nodeCapMat) {
          obj.material = this._nodeCapMat;
          patched++;
        }
        return;
      }

      if (isTobacco) {
        if (!this._origTobaccoMat) this._origTobaccoMat = mat;
        if (hasNodes && this._nodeTobaccoMat) {
          obj.material = this._nodeTobaccoMat;
          patched++;
        } else {
          if (!mat.userData) mat.userData = {};
          if (!mat.userData._scorchPatched) {
            mat.userData._scorchPatched = true;
            mat.userData._scorchMode = 'tobacco';
            patched++;
          }
        }
        return;
      }

      if (!this._origBodyMat) this._origBodyMat = mat;
      if (hasNodes && this._nodeBodyMat) {
        obj.material = this._nodeBodyMat;
        patched++;
      } else {
        if (!mat.userData) mat.userData = {};
        if (!mat.userData._scorchPatched) {
          mat.userData._scorchPatched = true;
          mat.userData._scorchMode = 'body';
          patched++;
        }
      }
    };

    if (typeof cigaretteGroup.traverse === 'function') {
      cigaretteGroup.traverse(handleObj);
    } else {
      const visit = (node) => {
        if (!node) return;
        handleObj(node);
        if (Array.isArray(node.children)) {
          for (let i = 0; i < node.children.length; i++) visit(node.children[i]);
        }
      };
      visit(cigaretteGroup);
    }

    this.syncCigaretteTextures(cigaretteGroup);
    return patched;
  }

  syncCigaretteTextures(cigaretteGroup) {
    if (!this._origBodyMat && cigaretteGroup) {
      this.attachToCigarette(cigaretteGroup);
    }
    const orig = this._origBodyMat;
    const nodeMat = this._nodeBodyMat;
    if (!orig || !nodeMat) return false;

    let changed = false;
    if (orig.map && this._syncedBodyMaps.map !== orig.map) {
      this._syncedBodyMaps.map = orig.map;
      if (this._bodyMapNode) this._bodyMapNode.value = orig.map;
      nodeMat.map = orig.map;
      changed = true;
    }
    if (orig.normalMap && this._syncedBodyMaps.normalMap !== orig.normalMap) {
      this._syncedBodyMaps.normalMap = orig.normalMap;
      if (this._bodyNormalTexNode) this._bodyNormalTexNode.value = orig.normalMap;
      nodeMat.normalMap = orig.normalMap;
      changed = true;
    }
    if (orig.roughnessMap && this._syncedBodyMaps.roughnessMap !== orig.roughnessMap) {
      this._syncedBodyMaps.roughnessMap = orig.roughnessMap;
      if (this._bodyRoughTexNode) this._bodyRoughTexNode.value = orig.roughnessMap;
      nodeMat.roughnessMap = orig.roughnessMap;
      changed = true;
    }
    if (changed) {
      nodeMat.needsUpdate = true;
    }
    return changed;
  }

  syncBurnUniforms(state) {
    if (!state || typeof state !== 'object') return;
    const u = this.uniforms;
    if (Number.isFinite(state.burnX)) u.uBurnX.value = state.burnX;
    if (Number.isFinite(state.ashTipX)) u.uAshTipX.value = state.ashTipX;
    if (Number.isFinite(state.glowIntensity)) u.uGlowIntensity.value = state.glowIntensity;
    if (Number.isFinite(state.time)) u.uTime.value = state.time;
    if (Number.isFinite(state.ignition)) u.uIgnition.value = clamp01(state.ignition);
    if (Number.isFinite(state.flameHeat)) u.uFlameHeat.value = clamp01(state.flameHeat);

    const dir = state.flameDirLocal || state.flameDir;
    if (dir && Number.isFinite(dir.x) && Number.isFinite(dir.y) && Number.isFinite(dir.z)) {
      u.uFlameDir.value.set(dir.x, dir.y, dir.z);
    }

    if (state.groupMatrix?.elements) {
      u.uGroupMatrix.value.copy(state.groupMatrix);
      if (!state.invGroupMatrix?.elements && u.uInvGroupMatrix.value?.elements) {
        invertAffineElements(state.groupMatrix.elements, u.uInvGroupMatrix.value.elements);
      }
    }
    if (state.invGroupMatrix?.elements) {
      u.uInvGroupMatrix.value.copy(state.invGroupMatrix);
    }
  }

  _prepareInverseTransform(cigaretteGroup) {
    const e = cigaretteGroup?.matrixWorld?.elements;
    if (e && e.length >= 16) {
      const isIdentity =
        e[0] === 1 && e[1] === 0 && e[2] === 0 &&
        e[4] === 0 && e[5] === 1 && e[6] === 0 &&
        e[8] === 0 && e[9] === 0 && e[10] === 1 &&
        e[12] === 0 && e[13] === 0 && e[14] === 0;
      const pos = cigaretteGroup.position;
      if (isIdentity && pos && (pos.x !== 0 || pos.y !== 0 || pos.z !== 0) && typeof cigaretteGroup.updateMatrixWorld === 'function') {
        cigaretteGroup.updateMatrixWorld();
      }
      const m = cigaretteGroup.matrixWorld.elements;
      const a00 = m[0], a10 = m[1], a20 = m[2];
      const a01 = m[4], a11 = m[5], a21 = m[6];
      const a02 = m[8], a12 = m[9], a22 = m[10];
      const det =
        a00 * (a11 * a22 - a12 * a21) -
        a01 * (a10 * a22 - a12 * a20) +
        a02 * (a10 * a21 - a11 * a20);
      if (Math.abs(det) > 1e-10) {
        const invDet = 1 / det;
        const r = this._invRows;
        r[0] = (a11 * a22 - a12 * a21) * invDet;
        r[1] = (a02 * a21 - a01 * a22) * invDet;
        r[2] = (a01 * a12 - a02 * a11) * invDet;
        r[3] = (a12 * a20 - a10 * a22) * invDet;
        r[4] = (a00 * a22 - a02 * a20) * invDet;
        r[5] = (a02 * a10 - a00 * a12) * invDet;
        r[6] = (a10 * a21 - a11 * a20) * invDet;
        r[7] = (a01 * a20 - a00 * a21) * invDet;
        r[8] = (a00 * a11 - a01 * a10) * invDet;
        this._invOrigin[0] = m[12];
        this._invOrigin[1] = m[13];
        this._invOrigin[2] = m[14];
        return true;
      }
    }
    const r = this._invRows;
    r[0] = 1; r[1] = 0; r[2] = 0;
    r[3] = 0; r[4] = 1; r[5] = 0;
    r[6] = 0; r[7] = 0; r[8] = 1;
    this._invOrigin[0] = cigaretteGroup?.position?.x || 0;
    this._invOrigin[1] = cigaretteGroup?.position?.y || 0;
    this._invOrigin[2] = cigaretteGroup?.position?.z || 0;
    return true;
  }

  update(dt, ctx) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const stepDt = Math.min(dt, 0.25);
    const coolFactor = Math.exp(-stepDt / HEAT_COOL_TAU);

    let barrelDirty = false;
    let tipDirty = false;

    // 1. Cool existing live barrel heat smoothly (skipped completely when hasLiveHeat === false)
    if (this.hasLiveHeat) {
      const heatF = this.barrelHeatF;
      const data = this.barrelData;
      const minIx = Math.max(0, this._liveMinIx);
      const maxIx = Math.min(BARREL_W - 1, this._liveMaxIx);
      let anyWarm = false;
      let nextMinIx = BARREL_W;
      let nextMaxIx = -1;

      for (let iy = 0; iy < BARREL_H; iy++) {
        const rowOff = iy * BARREL_W;
        for (let ix = minIx; ix <= maxIx; ix++) {
          const idx = rowOff + ix;
          let h = heatF[idx];
          if (h <= 0) continue;
          h *= coolFactor;
          if (h < 0.002) {
            h = 0;
          } else {
            anyWarm = true;
            if (ix < nextMinIx) nextMinIx = ix;
            if (ix > nextMaxIx) nextMaxIx = ix;
          }
          heatF[idx] = h;
          const byte = h > 0 ? Math.min(255, Math.round(h * 255)) : 0;
          const o = idx * 4 + 1;
          if (data[o] !== byte) {
            data[o] = byte;
            barrelDirty = true;
          }
        }
      }
      this.hasLiveHeat = anyWarm;
      this._liveMinIx = nextMinIx;
      this._liveMaxIx = nextMaxIx;
    }

    // 2. Cool existing live tobacco-face heat smoothly
    if (this.hasTipLiveHeat) {
      const heatF = this.tipHeatF;
      const data = this.tipData;
      let anyTipWarm = false;
      for (let i = 0; i < heatF.length; i++) {
        let h = heatF[i];
        if (h <= 0) continue;
        h *= coolFactor;
        if (h < 0.002) h = 0;
        else anyTipWarm = true;
        heatF[i] = h;
        const byte = h > 0 ? Math.min(255, Math.round(h * 255)) : 0;
        const o = i * 4 + 1;
        if (data[o] !== byte) {
          data[o] = byte;
          tipDirty = true;
        }
      }
      this.hasTipLiveHeat = anyTipWarm;
    }

    // 3. Accumulate permanent scorch (R) & live heat (G) when flame is burning near cigarette
    const flameIntensity = ctx && Number.isFinite(ctx.flameIntensity) ? clamp01(ctx.flameIntensity) : 0;
    const baseW = ctx?.flameBasePos;
    const topW = ctx?.flameTopPos || baseW;
    const cigGroup = ctx?.cigaretteGroup;

    if (
      flameIntensity > 0.02 &&
      cigGroup &&
      baseW && topW &&
      Number.isFinite(baseW.x) && Number.isFinite(baseW.y) && Number.isFinite(baseW.z) &&
      Number.isFinite(topW.x) && Number.isFinite(topW.y) && Number.isFinite(topW.z)
    ) {
      this._prepareInverseTransform(cigGroup);
      const r = this._invRows;
      const ox = this._invOrigin[0];
      const oy = this._invOrigin[1];
      const oz = this._invOrigin[2];

      const bdx = baseW.x - ox, bdy = baseW.y - oy, bdz = baseW.z - oz;
      const bx = r[0] * bdx + r[1] * bdy + r[2] * bdz;
      const by = r[3] * bdx + r[4] * bdy + r[5] * bdz;
      const bz = r[6] * bdx + r[7] * bdy + r[8] * bdz;

      const tdx = topW.x - ox, tdy = topW.y - oy, tdz = topW.z - oz;
      const txRaw = r[0] * tdx + r[1] * tdy + r[2] * tdz;
      const tyRaw = r[3] * tdx + r[4] * tdy + r[5] * tdz;
      const tzRaw = r[6] * tdx + r[7] * tdy + r[8] * tdz;

      // Slight thermal plume extension past visible flame apex for rising hot convective gas
      let svx = txRaw - bx;
      let svy = tyRaw - by;
      let svz = tzRaw - bz;
      const segLen = Math.hypot(svx, svy, svz);
      let tx = txRaw, ty = tyRaw, tz = tzRaw;
      if (segLen > 1e-4) {
        const plumeExt = 0.14 / segLen;
        tx += svx * plumeExt;
        ty += svy * plumeExt;
        tz += svz * plumeExt;
        svx = tx - bx;
        svy = ty - by;
        svz = tz - bz;
      }
      const segLenSq = svx * svx + svy * svy + svz * svz;
      const invSegLenSq = segLenSq > 1e-8 ? 1 / segLenSq : 0;

      const minFlameX = Math.min(bx, tx);
      const maxFlameX = Math.max(bx, tx);
      const heatRise = 1 - Math.exp(-stepDt / HEAT_RISE_TAU);

      // 3a. Tight local-X bounding slice on barrelTex (256 x 96)
      const sliceMinX = minFlameX - X_SLICE_PAD;
      const sliceMaxX = maxFlameX + X_SLICE_PAD;
      const xMax = this.xMin + this.xSpan;

      if (sliceMaxX >= this.xMin && sliceMinX <= xMax) {
        const minRadBase = Math.hypot(by, bz);
        const minRadTop = Math.hypot(ty, tz);
        const closestAxisT = invSegLenSq > 0 ? clamp01(-(by * svy + bz * svz) / Math.max(1e-8, svy * svy + svz * svz)) : 0;
        const axisY = by + svy * closestAxisT;
        const axisZ = bz + svz * closestAxisT;
        const minAxisDist = Math.min(minRadBase, minRadTop, Math.hypot(axisY, axisZ));

        if (minAxisDist < this.radius + MAX_SCORCH_DIST + 0.1) {
          const ixStart = Math.max(0, Math.floor((sliceMinX - this.xMin) * this.invXSpan * BARREL_W));
          const ixEnd = Math.min(BARREL_W - 1, Math.ceil((sliceMaxX - this.xMin) * this.invXSpan * BARREL_W));

          const bX = this._barrelX;
          const bY = this._barrelY;
          const bZ = this._barrelZ;
          const bCos = this._barrelCos;
          const bSin = this._barrelSin;
          const scorchF = this.barrelScorchF;
          const heatF = this.barrelHeatF;
          const data = this.barrelData;

          const baseRad = minRadBase;
          const invBaseRad = baseRad > 1e-4 ? 1 / baseRad : 0;
          const endExpose =
            smoothstep(-0.35, 0.25, bx) +
            (1 - smoothstep(-this.length - 0.25, -this.length + 0.35, bx));

          for (let iy = 0; iy < BARREL_H; iy++) {
            const py = bY[iy];
            const pz = bZ[iy];
            const ny = bCos[iy];
            const nz = bSin[iy];

            const sideFacing = invBaseRad > 0 ? (ny * by + nz * bz) * invBaseRad : 1.0;
            const barrelShield = clamp01(endExpose + smoothstep(-0.38, 0.32, sideFacing));
            if (barrelShield <= 0.001) continue;

            const rowOff = iy * BARREL_W;
            const dyBase = py - by;
            const dzBase = pz - bz;
            const dotYZ = dyBase * svy + dzBase * svz;

            for (let ix = ixStart; ix <= ixEnd; ix++) {
              const px = bX[ix];
              const dxBase = px - bx;
              const t = invSegLenSq > 0 ? clamp01((dxBase * svx + dotYZ) * invSegLenSq) : 0.5;
              const cx = bx + svx * t;
              const cy = by + svy * t;
              const cz = bz + svz * t;
              const ddx = px - cx;
              const ddy = py - cy;
              const ddz = pz - cz;
              const distSq = ddx * ddx + ddy * ddy + ddz * ddz;
              if (distSq >= MAX_SCORCH_DIST_SQ) continue;

              const dist = Math.sqrt(distSq);
              const coreProx = 1 - smoothstep(0, CORE_SCORCH_DIST, dist);
              const haloProx = 1 - smoothstep(0.25, MAX_SCORCH_DIST, dist);
              const plumeWeight = 0.55 + 0.45 * smoothstep(0.08, 0.42, t);
              const flux = (coreProx * 0.72 + haloProx * 0.28) * plumeWeight * barrelShield * flameIntensity;
              if (flux <= 0.001) continue;

              const idx = rowOff + ix;
              const o = idx * 4;

              const maxScorch = clamp01(1.35 - dist * 0.95);
              const prevS = scorchF[idx];
              if (prevS < maxScorch) {
                const nextS = Math.min(maxScorch, prevS + flux * BARREL_SCORCH_RATE * stepDt);
                if (nextS > prevS) {
                  scorchF[idx] = nextS;
                  this.hasAnyScorch = true;
                  const sByte = Math.min(255, Math.round(nextS * 255));
                  if (data[o] !== sByte) {
                    data[o] = sByte;
                    barrelDirty = true;
                  }
                }
              }

              const targetH = clamp01(flux * 1.35);
              const prevH = heatF[idx];
              if (targetH > prevH) {
                const nextH = prevH + (targetH - prevH) * heatRise;
                heatF[idx] = nextH;
                this.hasLiveHeat = true;
                if (ix < this._liveMinIx) this._liveMinIx = ix;
                if (ix > this._liveMaxIx) this._liveMaxIx = ix;
                const hByte = Math.min(255, Math.round(nextH * 255));
                if (data[o + 1] !== hByte) {
                  data[o + 1] = hByte;
                  barrelDirty = true;
                }
              }
            }
          }
        }
      }

      // 3b. Front tobacco cut face (tipTex 48 x 48) when flame is near x ∈ [-0.85, +1.35]
      if (maxFlameX >= -0.85 && minFlameX <= 1.35) {
        const tCoord = this._tipCoord;
        const scorchF = this.tipScorchF;
        const heatF = this.tipHeatF;
        const data = this.tipData;
        const px = TOBACCO_FACE_X;
        const dxBase = px - bx;
        const dotX = dxBase * svx;

        for (let iy = 0; iy < TIP_SIZE; iy++) {
          const pz = tCoord[iy];
          const dzBase = pz - bz;
          const dotXZ = dotX + dzBase * svz;
          const rowOff = iy * TIP_SIZE;

          for (let ix = 0; ix < TIP_SIZE; ix++) {
            const py = tCoord[ix];
            const dyBase = py - by;
            const t = invSegLenSq > 0 ? clamp01((dotXZ + dyBase * svy) * invSegLenSq) : 0.5;
            const cx = bx + svx * t;
            const cy = by + svy * t;
            const cz = bz + svz * t;
            const ddx = px - cx;
            const ddy = py - cy;
            const ddz = pz - cz;
            const distSq = ddx * ddx + ddy * ddy + ddz * ddz;
            if (distSq >= MAX_SCORCH_DIST_SQ) continue;

            const tipShield = smoothstep(-0.75, -0.10, Math.max(bx, cx));
            if (tipShield <= 0.001) continue;

            const dist = Math.sqrt(distSq);
            const coreProx = 1 - smoothstep(0, CORE_SCORCH_DIST, dist);
            const haloProx = 1 - smoothstep(0.25, MAX_SCORCH_DIST, dist);
            const plumeWeight = 0.55 + 0.45 * smoothstep(0.08, 0.42, t);
            const flux = (coreProx * 0.72 + haloProx * 0.28) * plumeWeight * tipShield * flameIntensity;
            if (flux <= 0.001) continue;

            const idx = rowOff + ix;
            const o = idx * 4;

            const maxScorch = clamp01(1.35 - dist * 0.95);
            const prevS = scorchF[idx];
            if (prevS < maxScorch) {
              const nextS = Math.min(maxScorch, prevS + flux * TIP_SCORCH_RATE * stepDt);
              if (nextS > prevS) {
                scorchF[idx] = nextS;
                this.hasAnyScorch = true;
                const sByte = Math.min(255, Math.round(nextS * 255));
                if (data[o] !== sByte) {
                  data[o] = sByte;
                  tipDirty = true;
                }
              }
            }

            const targetH = clamp01(flux * 1.35);
            const prevH = heatF[idx];
            if (targetH > prevH) {
              const nextH = prevH + (targetH - prevH) * heatRise;
              heatF[idx] = nextH;
              this.hasTipLiveHeat = true;
              const hByte = Math.min(255, Math.round(nextH * 255));
              if (data[o + 1] !== hByte) {
                data[o + 1] = hByte;
                tipDirty = true;
              }
            }
          }
        }
      }
    }

    this.uniforms.uScorchActive.value = (this.hasAnyScorch || this.hasLiveHeat || this.hasTipLiveHeat) ? 1.0 : 0.0;
    if (barrelDirty) this.barrelTex.needsUpdate = true;
    if (tipDirty) this.tipTex.needsUpdate = true;
  }

  sampleBarrelScorch(localX, theta) {
    if (!Number.isFinite(localX) || !Number.isFinite(theta)) return { scorch: 0, heat: 0 };
    const u = clamp01((localX - this.xMin) * this.invXSpan);
    const vRaw = theta * INV_TWO_PI + 0.5;
    const v = ((vRaw % 1) + 1) % 1;

    const fx = Math.max(0, Math.min(BARREL_W - 1, u * BARREL_W - 0.5));
    const ix0 = Math.floor(fx);
    const ix1 = Math.min(BARREL_W - 1, ix0 + 1);
    const tx = fx - ix0;

    const fy = v * BARREL_H - 0.5;
    const iyFloor = Math.floor(fy);
    const iy0 = ((iyFloor % BARREL_H) + BARREL_H) % BARREL_H;
    const iy1 = (iy0 + 1) % BARREL_H;
    const ty = fy - iyFloor;

    const data = this.barrelData;
    const i00 = (iy0 * BARREL_W + ix0) * 4;
    const i10 = (iy0 * BARREL_W + ix1) * 4;
    const i01 = (iy1 * BARREL_W + ix0) * 4;
    const i11 = (iy1 * BARREL_W + ix1) * 4;

    const r0 = data[i00] + (data[i10] - data[i00]) * tx;
    const r1 = data[i01] + (data[i11] - data[i01]) * tx;
    const g0 = data[i00 + 1] + (data[i10 + 1] - data[i00 + 1]) * tx;
    const g1 = data[i01 + 1] + (data[i11 + 1] - data[i01 + 1]) * tx;

    return {
      scorch: (r0 + (r1 - r0) * ty) / 255,
      heat: (g0 + (g1 - g0) * ty) / 255,
    };
  }

  sampleTipScorch(localY, localZ) {
    if (!Number.isFinite(localY) || !Number.isFinite(localZ)) return { scorch: 0, heat: 0 };
    const u = clamp01((localY / this.tipExtent) * 0.5 + 0.5);
    const v = clamp01((localZ / this.tipExtent) * 0.5 + 0.5);

    const fx = Math.max(0, Math.min(TIP_SIZE - 1, u * TIP_SIZE - 0.5));
    const ix0 = Math.floor(fx);
    const ix1 = Math.min(TIP_SIZE - 1, ix0 + 1);
    const tx = fx - ix0;

    const fy = Math.max(0, Math.min(TIP_SIZE - 1, v * TIP_SIZE - 0.5));
    const iy0 = Math.floor(fy);
    const iy1 = Math.min(TIP_SIZE - 1, iy0 + 1);
    const ty = fy - iy0;

    const data = this.tipData;
    const i00 = (iy0 * TIP_SIZE + ix0) * 4;
    const i10 = (iy0 * TIP_SIZE + ix1) * 4;
    const i01 = (iy1 * TIP_SIZE + ix0) * 4;
    const i11 = (iy1 * TIP_SIZE + ix1) * 4;

    const r0 = data[i00] + (data[i10] - data[i00]) * tx;
    const r1 = data[i01] + (data[i11] - data[i01]) * tx;
    const g0 = data[i00 + 1] + (data[i10 + 1] - data[i00 + 1]) * tx;
    const g1 = data[i01 + 1] + (data[i11 + 1] - data[i01 + 1]) * tx;

    return {
      scorch: (r0 + (r1 - r0) * ty) / 255,
      heat: (g0 + (g1 - g0) * ty) / 255,
    };
  }

  reset() {
    this.barrelData.fill(0);
    this.barrelScorchF.fill(0);
    this.barrelHeatF.fill(0);
    this.tipData.fill(0);
    this.tipScorchF.fill(0);
    this.tipHeatF.fill(0);
    this.hasAnyScorch = false;
    this.hasLiveHeat = false;
    this.hasTipLiveHeat = false;
    this._liveMinIx = BARREL_W;
    this._liveMaxIx = -1;
    this.uniforms.uScorchActive.value = 0.0;
    this.barrelTex.needsUpdate = true;
    this.tipTex.needsUpdate = true;
  }

  dispose() {
    this.barrelTex.dispose();
    this.tipTex.dispose();
    this._placeholderAlbedo.dispose();
    this._placeholderNormal.dispose();
    this._placeholderRoughness.dispose();
    this._nodeBodyMat?.dispose?.();
    this._nodeTobaccoMat?.dispose?.();
    this._nodeCapMat?.dispose?.();
  }
}
