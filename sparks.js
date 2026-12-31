import * as THREE from 'three';
import * as TSL from 'three/tsl';

export const SPARK_KINDS = Object.freeze({
  STREAK: 0,
  MOTE: 1,
});

const MAX_SPARKS = 192;
const ASHTRAY_CENTER_X = -1.75;
const ASHTRAY_CENTER_Z = 0.0;
const ASHTRAY_INNER_R = 2.82;
const ASHTRAY_FLOOR_Y = -2.32;
const ASHTRAY_CONCAVITY = 0.055;
const TABLE_Y = -2.65;

const DISK_TRANSFORM = new THREE.Matrix4()
  .makeTranslation(0, 0.03, 0)
  .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));

function detHash(seed, salt) {
  const x = Math.sin(seed * 127.1 + salt * 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

const safePow = TSL.Fn(([x, e]) => {
  return TSL.select(x.greaterThan(1e-6), TSL.pow(TSL.max(x, 1e-5), e), TSL.float(0.0));
});

const hash11 = TSL.Fn(([pIn]) => {
  const p = TSL.fract(pIn.mul(0.1031)).toVar();
  p.mulAssign(p.add(33.33));
  p.mulAssign(p.add(p));
  return TSL.fract(p);
});

const valueNoise1D = TSL.Fn(([x]) => {
  const i = TSL.floor(x);
  const f = TSL.fract(x);
  const u = f.mul(f).mul(TSL.float(3.0).sub(f.mul(2.0)));
  return TSL.mix(hash11(i), hash11(i.add(1.0)), u);
});

// Physically plausible Planckian blackbody radiance in linear RGB [650K .. 3400K]
// White-hot (3200K) -> electric gold-yellow (2200K) -> molten orange (1500K) -> deep cherry (900K) -> dark
const blackbodyRadiance = TSL.Fn(([tempK]) => {
  const t = TSL.clamp(tempK.sub(650.0).div(2650.0), 0.0, 1.08);
  const tn = TSL.clamp(t, 0.0, 1.0);
  const r = safePow(TSL.clamp(tn.div(0.22), 0.0, 1.0), 0.55);
  const g = safePow(TSL.clamp(tn.sub(0.06).div(0.94), 0.0, 1.0), 1.48).mul(0.88);
  const b = safePow(TSL.clamp(tn.sub(0.40).div(0.60), 0.0, 1.0), 2.05).mul(0.70);
  const rad = TSL.mix(0.20, 6.2, safePow(t, 2.25));
  return TSL.vec3(r, g, b).mul(rad);
});

function createSparkMaterial() {
  const uTime = TSL.uniform(0);
  const uViewportH = TSL.uniform(1);

  const vCapsulePos = TSL.varyingProperty('vec2', 'vSparkCapsulePos');
  const vStreakNorm = TSL.varyingProperty('float', 'vSparkStreakNorm');
  const vAgeNorm = TSL.varyingProperty('float', 'vSparkAgeNorm');
  const vTempK = TSL.varyingProperty('float', 'vSparkTempK');
  const vIntensity = TSL.varyingProperty('float', 'vSparkIntensity');
  const vKind = TSL.varyingProperty('float', 'vSparkKind');
  const vSeed = TSL.varyingProperty('float', 'vSparkSeed');
  const vSpin = TSL.varyingProperty('float', 'vSparkSpin');

  const sparkPositionNode = TSL.Fn(() => {
    const corner = TSL.positionGeometry.xy;
    const aPos = TSL.attribute('aPos', 'vec3');
    const aVel = TSL.attribute('aVel', 'vec3');
    const aState = TSL.attribute('aState', 'vec4');
    const aTraits = TSL.attribute('aTraits', 'vec4');

    const ageNorm = TSL.clamp(aState.x, 0.0, 1.0);
    const tempK = aState.y;
    const baseHalfW = TSL.max(aState.z, 0.002);
    const brightness = aState.w;

    const kind = aTraits.x;
    const streakScale = aTraits.y;
    const seed = aTraits.z;
    const spin = aTraits.w;

    // Quick ignition bloom at birth, gradual shrinkage as hot carbon burns down
    const birthScale = TSL.mix(0.68, 1.0, TSL.smoothstep(0.0, 0.06, ageNorm));
    const burnShrink = TSL.mix(1.0, 0.42, safePow(ageNorm, 1.35));
    const rawHalfW = baseHalfW.mul(birthScale).mul(burnShrink);

    // Distance-adaptive AA floor so thin streaks stay crisp at macro zoom AND visible at wide room distance
    const toCamVec = TSL.cameraPosition.sub(aPos);
    const camDist = TSL.max(TSL.length(toCamVec), 0.05);
    const toCam = toCamVec.div(camDist);

    const minHalfW = camDist.mul(0.0040);
    const halfW = TSL.max(rawHalfW, minHalfW);
    const aaComp = safePow(TSL.clamp(rawHalfW.div(halfW), 0.28, 1.0), 0.55);

    // World-space camera basis from cameraWorldMatrix columns (equivalent to transpose of viewMatrix rows)
    const camRight = TSL.normalize(TSL.cameraWorldMatrix.mul(TSL.vec4(1.0, 0.0, 0.0, 0.0)).xyz);
    const camUp = TSL.normalize(TSL.cameraWorldMatrix.mul(TSL.vec4(0.0, 1.0, 0.0, 0.0)).xyz);

    // True 3D velocity alignment projected onto view plane
    const speed = TSL.length(aVel);
    const velDir = TSL.select(speed.greaterThan(1e-4), aVel.div(TSL.max(speed, 1e-4)), camUp);
    const projVel = velDir.sub(toCam.mul(TSL.dot(velDir, toCam)));
    const projLen = TSL.length(projVel);

    const axisY = TSL.select(projLen.greaterThan(1e-3), projVel.div(TSL.max(projLen, 1e-3)), camUp);
    // Right-handed screen-aligned transverse axis so quad front-face points toward camera
    const rawSide = TSL.cross(axisY, toCam);
    const rawSideLenSq = TSL.dot(rawSide, rawSide);
    const axisX = TSL.select(
      rawSideLenSq.greaterThan(1e-6),
      rawSide.div(TSL.sqrt(TSL.max(rawSideLenSq, 1e-6))),
      camRight,
    );

    // Motion-blurred streak length: long razor needles for fast streaks, tight wake for tumbling motes
    const maxStreak = TSL.mix(0.58, 0.14, kind);
    const rawStreakLen = TSL.min(speed.mul(streakScale), maxStreak).mul(
      TSL.mix(1.0, 0.35, safePow(ageNorm, 1.55)),
    );
    const visibleStreakLen = rawStreakLen.mul(projLen);

    // Head edge (corner.y > 0) anchors at aPos; tail edge (corner.y < 0) trails along -velDir in true 3D
    const isTail = TSL.select(corner.y.lessThan(0.0), TSL.float(1.0), TSL.float(0.0));
    const anchor = aPos.sub(velDir.mul(rawStreakLen.mul(isTail)));
    const worldPos = anchor
      .add(axisX.mul(corner.x.mul(halfW)))
      .add(axisY.mul(corner.y.mul(halfW)));

    // Analytical capsule coordinates in units of halfW: head center at (0, 0), tail end at (0, -streakNorm)
    const streakNorm = visibleStreakLen.div(halfW);
    const capY = TSL.mix(streakNorm.add(1.0).negate(), TSL.float(1.0), corner.y.mul(0.5).add(0.5));

    vCapsulePos.assign(TSL.vec2(corner.x, capY));
    vStreakNorm.assign(streakNorm);
    vAgeNorm.assign(ageNorm);
    vTempK.assign(tempK);
    vIntensity.assign(brightness.mul(aaComp));
    vKind.assign(kind);
    vSeed.assign(seed);
    vSpin.assign(spin);

    return worldPos;
  });

  const sparkFragmentRgba = TSL.Fn(() => {
    const p = vCapsulePos;
    const L = vStreakNorm;

    // Analytical capsule distance to streak spine y in [-L, 0]
    const clampedY = TSL.clamp(p.y, L.negate(), TSL.float(0.0));
    const dist = TSL.length(TSL.vec2(p.x, p.y.sub(clampedY)));
    TSL.If(dist.greaterThanEqual(1.0), () => {
      TSL.Discard();
    });

    const hasStreak = TSL.smoothstep(0.05, 0.35, L);
    const tailT = TSL.select(
      L.greaterThan(1e-3),
      TSL.clamp(clampedY.negate().div(TSL.max(L, 1e-3)), 0.0, 1.0),
      TSL.float(0.0),
    );
    const invTail = TSL.float(1.0).sub(tailT);

    // High-frequency oxygen thermal twinkle / scintillation
    const scintFreq = TSL.mix(22.0, 36.0, vKind).add(vSeed.mul(18.0));
    const n1 = valueNoise1D(uTime.mul(scintFreq).add(vSeed.mul(137.0)));
    const n2 = valueNoise1D(uTime.mul(scintFreq.mul(2.13)).add(vSeed.mul(293.0)));
    const twinkle = n1.mul(0.65).add(n2.mul(0.35));
    const spikeBase = TSL.max(TSL.float(0.0), twinkle.sub(0.62)).div(0.38);
    const sizzleSpike = spikeBase.mul(spikeBase).mul(TSL.mix(0.35, 0.95, vKind));
    const scintGain = TSL.mix(0.76, 1.24, twinkle).add(sizzleSpike);
    const scintTempBoost = TSL.mix(-120.0, 260.0, twinkle).add(sizzleSpike.mul(320.0));

    const lifeFade = TSL.smoothstep(0.0, 0.04, vAgeNorm).mul(
      safePow(TSL.float(1.0).sub(TSL.smoothstep(0.55, 1.0, vAgeNorm)), 1.35),
    );
    // WGSL requires low < high in smoothstep: 1 - smoothstep(0.16, 1.0, dist) == smoothstep(1.0, 0.16, dist)
    const edgeMask = TSL.float(1.0).sub(TSL.smoothstep(0.16, 1.0, dist));

    const energy = TSL.float(0.0).toVar();
    const localTempK = vTempK.add(scintTempBoost).toVar();

    TSL.If(vKind.lessThan(0.5), () => {
      // Type 0: Sharp incandescent needle streak (blazing head bead + tapered core + fiery plasma sheath + bloom)
      const coreRad = TSL.mix(0.21, 0.045, safePow(tailT, 0.72));
      const sheathRad = TSL.mix(0.46, 0.15, safePow(tailT, 0.85));
      const bead = TSL.float(1.0).add(
        TSL.sin(tailT.mul(19.0).sub(uTime.mul(38.0)).add(vSeed.mul(53.0)))
          .mul(0.14)
          .mul(tailT)
          .mul(hasStreak),
      );

      const coreRatio = dist.div(TSL.max(coreRad, 0.02));
      const tailFalloff = TSL.mix(1.0, safePow(invTail, 1.45), hasStreak);
      const core = TSL.exp(coreRatio.mul(coreRatio).mul(-2.5)).mul(tailFalloff).mul(bead);

      const headD = TSL.length(p.mul(TSL.vec2(1.12, 1.0)));
      const headBead = TSL.exp(headD.mul(headD).mul(-24.0)).mul(1.45);

      const sheathRatio = dist.div(TSL.max(sheathRad, 0.04));
      const sheath = TSL.exp(sheathRatio.mul(sheathRatio).mul(-1.75)).mul(
        TSL.mix(1.0, safePow(invTail, 1.75), hasStreak),
      );
      const corona = TSL.exp(dist.mul(dist).mul(-4.4)).mul(
        TSL.mix(1.0, safePow(invTail, 2.2), hasStreak),
      );

      const tailCool = TSL.mix(1.08, 0.50, safePow(tailT, 0.75).mul(hasStreak));
      const radialCool = TSL.mix(1.06, 0.72, TSL.smoothstep(0.10, 0.72, dist));
      localTempK.assign(vTempK.add(scintTempBoost).mul(tailCool).mul(radialCool));

      energy.assign(
        headBead.add(core.mul(1.25)).add(sheath.mul(0.42)).add(corona.mul(0.16)).mul(edgeMask),
      );
    }).Else(() => {
      // Type 1: Tumbling micro-ember speck / sizzling faceted carbon mote
      const ang = uTime.mul(vSpin).add(vSeed.mul(6.2831853));
      const ca = TSL.cos(ang);
      const sa = TSL.sin(ang);
      const rp = TSL.vec2(p.x.mul(ca).sub(p.y.mul(sa)), p.x.mul(sa).add(p.y.mul(ca)));

      // 3D flake tumble foreshortening exposing glowing faces to oxygen
      const flipPhase = uTime.mul(TSL.float(4.8).add(vSeed.mul(5.2))).add(vSeed.mul(23.0));
      const flipAbs = TSL.abs(TSL.sin(flipPhase));
      const flipScale = TSL.float(0.54).add(flipAbs.mul(0.46));
      const fp = TSL.vec2(rp.x, rp.y.div(flipScale));

      const polar = TSL.atan(fp.y, fp.x);
      const facet = TSL.float(1.0)
        .add(TSL.sin(polar.mul(2.0).add(vSeed.mul(31.0))).mul(0.20))
        .add(TSL.cos(polar.mul(3.0).sub(vSeed.mul(47.0))).mul(0.13))
        .add(TSL.sin(polar.mul(5.0).add(vSeed.mul(71.0))).mul(0.07));
      const moteDist = TSL.length(fp).div(TSL.max(facet, 0.25));

      const kernel = TSL.float(1.0).sub(TSL.smoothstep(0.10, 0.38, moteDist));
      const hotCenter = TSL.exp(moteDist.mul(moteDist).mul(-14.0)).mul(1.15);
      const moteHalo = TSL.exp(moteDist.mul(moteDist).mul(-4.2)).mul(0.42);
      const wakeRatio = dist.div(0.24);
      const wake = TSL.exp(wakeRatio.mul(wakeRatio).mul(-2.2))
        .mul(invTail.mul(invTail))
        .mul(hasStreak)
        .mul(0.38);

      const faceFlash = TSL.float(0.72).add(flipAbs.mul(0.42));
      const radialCool = TSL.mix(1.04, 0.68, TSL.smoothstep(0.12, 0.65, moteDist));
      localTempK.assign(vTempK.add(scintTempBoost.mul(1.15)).mul(radialCool));

      energy.assign(
        kernel.mul(0.85).add(hotCenter).add(moteHalo).mul(faceFlash).add(wake).mul(edgeMask),
      );
    });

    const finalEnergy = energy.mul(scintGain).mul(lifeFade).mul(vIntensity);
    TSL.If(finalEnergy.lessThan(0.002), () => {
      TSL.Discard();
    });

    const radiance = blackbodyRadiance(localTempK).mul(finalEnergy);
    const alpha = TSL.clamp(
      edgeMask.mul(lifeFade).mul(TSL.smoothstep(0.002, 0.14, finalEnergy)),
      0.0,
      1.0,
    );

    return TSL.vec4(radiance, alpha);
  });

  const fragEval = sparkFragmentRgba();
  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  material.positionNode = sparkPositionNode();
  material.colorNode = fragEval;
  material.uniforms = {
    uTime,
    uViewportH,
  };
  return material;
}

function createSparkSlot() {
  return {
    active: false,
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    age: 0,
    life: 0.5,
    size: 0.05,
    kind: SPARK_KINDS.STREAK,
    kindName: 'streak',
    initialTemp: 2800,
    endTemp: 750,
    temperature: 2800,
    coolExp: 1.0,
    brightness: 1.0,
    streakScale: 0.05,
    seed: 0.5,
    spin: 0,
    gravity: 2.5,
    drag: 2.0,
    windFactor: 0.5,
    turbulence: 0.5,
    bounces: 0,
    canSplit: false,
    splitAt: 0.35,
    hasSplit: false,
    _isAshBurst: false,
    isMicroSplit: false,
  };
}

function buildInstancedQuadGeometry(maxSparks) {
  const geo = new THREE.InstancedBufferGeometry();
  const quadPositions = new Float32Array([
    -1, -1, 0,
     1, -1, 0,
     1,  1, 0,
    -1,  1, 0,
  ]);
  geo.setAttribute('position', new THREE.BufferAttribute(quadPositions, 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);

  const posArray = new Float32Array(maxSparks * 3);
  const velArray = new Float32Array(maxSparks * 3);
  const stateArray = new Float32Array(maxSparks * 4);
  const traitsArray = new Float32Array(maxSparks * 4);

  const posAttr = new THREE.InstancedBufferAttribute(posArray, 3);
  const velAttr = new THREE.InstancedBufferAttribute(velArray, 3);
  const stateAttr = new THREE.InstancedBufferAttribute(stateArray, 4);
  const traitsAttr = new THREE.InstancedBufferAttribute(traitsArray, 4);

  posAttr.setUsage?.(THREE.DynamicDrawUsage);
  velAttr.setUsage?.(THREE.DynamicDrawUsage);
  stateAttr.setUsage?.(THREE.DynamicDrawUsage);
  traitsAttr.setUsage?.(THREE.DynamicDrawUsage);

  geo.setAttribute('aPos', posAttr);
  geo.setAttribute('aVel', velAttr);
  geo.setAttribute('aState', stateAttr);
  geo.setAttribute('aTraits', traitsAttr);
  geo.instanceCount = 0;

  return {
    geometry: geo,
    posArray,
    velArray,
    stateArray,
    traitsArray,
    posAttr,
    velAttr,
    stateAttr,
    traitsAttr,
  };
}

export class SparkSystem {
  constructor(scene, emitter, { radius = 0.36, random = Math.random, ashSpan = false } = {}) {
    this.scene = scene;
    this.emitter = emitter ?? null;
    this.radius = radius;
    this.random = random;
    this.ashSpan = Boolean(ashSpan);
    this.baseRate = 0.62;
    this.heatFactor = 1;
    this.burnProgress = 0;
    this.disposed = false;
    this.loaded = true;
    this.time = 0;
    this.maxSparks = MAX_SPARKS;

    this.tipOverride = null;
    this.wind = new THREE.Vector3();
    this.tipNormal = new THREE.Vector3(1, 0, 0);
    this.spawnMatrix = new THREE.Matrix4();
    this.ashOffsetMatrix = new THREE.Matrix4();

    this.sparkFlashIntensity = 0;
    this.lastFlashPos = new THREE.Vector3();

    // Fixed object pool + compact active list for zero GC churn and crisp unit test inspection
    this._pool = Array.from({ length: MAX_SPARKS }, createSparkSlot);
    this._freeSlots = [...this._pool];
    this.particles = [];

    const gpu = buildInstancedQuadGeometry(MAX_SPARKS);
    this.geometry = gpu.geometry;
    this._posArray = gpu.posArray;
    this._velArray = gpu.velArray;
    this._stateArray = gpu.stateArray;
    this._traitsArray = gpu.traitsArray;
    this._posAttr = gpu.posAttr;
    this._velAttr = gpu.velAttr;
    this._stateAttr = gpu.stateAttr;
    this._traitsAttr = gpu.traitsAttr;

    this.material = createSparkMaterial();

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'EmberSparks';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.mesh.visible = false;

    // Public alias so main.js boot pre-compile (`sparkSystem.batchRenderer.visible`) works seamlessly
    this.batchRenderer = this.mesh;
    scene.add(this.mesh);

    this.nextPhase();
    this.wait = this.nextWait();

    // 100% procedural TSL node shaders — zero external network fetches or sprite sheets
    this.ready = Promise.resolve();
  }

  nextPhase() {
    const u = this.random();
    if (u < 0.50) {
      // Quiet sleep dwell (~70% of wall-clock time): zero idle sparks so combustion breathes naturally.
      this.phaseRate = 0;
      this.phaseTimer = 2.0 + this.random() * 2.8;
      this.phaseMaxBurst = 1;
    } else if (u < 0.84) {
      // Sparse single stray ember pop.
      this.phaseRate = 0.28 + this.random() * 0.24;
      this.phaseTimer = 1.0 + this.random() * 1.3;
      this.phaseMaxBurst = 1;
    } else {
      // Short mild crackle (still restrained vs dramatic ash fracture bursts).
      this.phaseRate = 0.62 + this.random() * 0.36;
      this.phaseTimer = 0.45 + this.random() * 0.65;
      this.phaseMaxBurst = 2;
    }
  }

  getEffectiveRate() {
    if (this.heatFactor <= 0.01 || this.burnProgress >= 0.999) return 0;
    const burnAtten = Math.max(0, 1 - this.burnProgress * 0.85);
    return this.baseRate * this.phaseRate * (0.25 + 1.45 * this.heatFactor) * burnAtten;
  }

  nextWait(rate = this.getEffectiveRate()) {
    if (!(rate > 0)) return Infinity;
    const u = Math.min(1 - 1e-7, Math.max(1e-7, this.random()));
    return Math.max(0.01, -Math.log1p(-u) / rate);
  }

  updateEmitterPosition(position) {
    if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) {
      return;
    }
    if (!this.tipOverride) this.tipOverride = new THREE.Vector3();
    this.tipOverride.copy(position);
  }

  setHeatFactor(heat) {
    if (!Number.isFinite(heat)) return;
    this.heatFactor = Math.min(2, Math.max(0, heat));
    if (this.heatFactor > 0.01) {
      const next = this.nextWait();
      this.wait = Number.isFinite(this.wait) ? Math.min(this.wait, next) : next;
    }
  }

  setBurnProgress(progress) {
    if (!Number.isFinite(progress)) return;
    this.burnProgress = Math.min(1, Math.max(0, progress));
    if (this.burnProgress < 0.999 && !Number.isFinite(this.wait)) {
      this.wait = this.nextWait();
    }
  }

  getAttachedAshLength() {
    const burnFrontX = -0.22 - this.burnProgress * 5.23;
    return Math.min(0.68, Math.max(0.18, 0.12 - burnFrontX));
  }

  syncSpawnMatrix() {
    if (this.emitter) {
      this.emitter.updateWorldMatrix(true, false);
      this.spawnMatrix.copy(this.emitter.matrixWorld);
      this.tipNormal.set(0, 1, 0).transformDirection(this.emitter.matrixWorld);
    } else {
      this.spawnMatrix.identity();
      this.tipNormal.set(1, 0, 0);
    }
    if (this.tipOverride) {
      this.spawnMatrix.elements[12] = this.tipOverride.x;
      this.spawnMatrix.elements[13] = this.tipOverride.y;
      this.spawnMatrix.elements[14] = this.tipOverride.z;
    }
    if (this.ashSpan) {
      const ashLen = this.getAttachedAshLength();
      const d = 0.05 + this.random() * ashLen * 0.82;
      const droop = -d * d * 0.055;
      this.ashOffsetMatrix.makeTranslation(-droop, d, 0);
      this.spawnMatrix.multiply(this.ashOffsetMatrix);
    }
    this.spawnMatrix.multiply(DISK_TRANSFORM);
  }

  _acquireSlot() {
    if (this._freeSlots.length > 0) {
      const slot = this._freeSlots.pop();
      slot.active = true;
      this.particles.push(slot);
      return slot;
    }
    // Recycle oldest active spark if full
    let oldestIdx = 0;
    let oldestRatio = -1;
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const ratio = p.age / Math.max(p.life, 1e-4);
      if (ratio > oldestRatio) {
        oldestRatio = ratio;
        oldestIdx = i;
      }
    }
    return this.particles[oldestIdx];
  }

  _releaseAt(index) {
    const last = this.particles.length - 1;
    const removed = this.particles[index];
    removed.active = false;
    this._freeSlots.push(removed);
    if (index !== last) {
      this.particles[index] = this.particles[last];
    }
    this.particles.pop();
  }

  _clearParticles() {
    while (this.particles.length > 0) {
      const p = this.particles.pop();
      p.active = false;
      this._freeSlots.push(p);
    }
    this.geometry.instanceCount = 0;
    this.mesh.visible = false;
  }

  _spawnIdleParticle() {
    const p = this._acquireSlot();
    const r = this.radius * Math.sqrt(this.random());
    const ang = this.random() * Math.PI * 2;
    const lx = Math.cos(ang) * r;
    const ly = Math.sin(ang) * r;

    p.position.set(lx, ly, 0).applyMatrix4(this.spawnMatrix);

    // Local outward radial velocity transformed by spawnMatrix rotation
    const e = this.spawnMatrix.elements;
    const baseSpd = 0.32 + this.random() * 0.55;
    const vx0 = Math.cos(ang) * baseSpd;
    const vy0 = Math.sin(ang) * baseSpd;
    p.velocity.set(
      e[0] * vx0 + e[4] * vy0,
      e[1] * vx0 + e[5] * vy0,
      e[2] * vx0 + e[6] * vy0,
    );

    const isStreak = this.random() < 0.46;
    const falling = this.random() < 0.38;

    p.age = 0;
    p.kind = isStreak ? SPARK_KINDS.STREAK : SPARK_KINDS.MOTE;
    p.kindName = isStreak ? 'streak' : 'mote';
    p.seed = this.random();
    p.bounces = 0;
    p.canSplit = false;
    p.hasSplit = false;
    p._isAshBurst = false;
    p.isMicroSplit = false;

    if (isStreak) {
      p.life = 0.30 + this.random() * 0.38;
      p.size = 0.040 + this.random() * 0.032;
      p.initialTemp = 2500 + this.random() * 580;
      p.endTemp = 720 + this.random() * 160;
      p.coolExp = 0.90 + this.random() * 0.25;
      p.brightness = 1.05 + this.random() * 0.35;
      p.streakScale = 0.044 + this.random() * 0.022;
      p.spin = (this.random() - 0.5) * 3.0;
      p.gravity = falling ? 3.2 + this.random() * 1.1 : 2.1 + this.random() * 0.9;
      p.drag = 1.65 + this.random() * 0.65;
      p.windFactor = 0.45;
      p.turbulence = 0.45;
    } else {
      p.life = 0.36 + this.random() * 0.44;
      p.size = 0.036 + this.random() * 0.034;
      p.initialTemp = 1850 + this.random() * 750;
      p.endTemp = 680 + this.random() * 140;
      p.coolExp = 0.85 + this.random() * 0.30;
      p.brightness = 0.88 + this.random() * 0.36;
      p.streakScale = 0.011 + this.random() * 0.010;
      p.spin = (this.random() < 0.5 ? -1 : 1) * (5.0 + this.random() * 9.0);
      p.gravity = falling ? 2.4 + this.random() * 0.9 : 1.1 + this.random() * 0.8;
      p.drag = 2.4 + this.random() * 1.1;
      p.windFactor = 0.82;
      p.turbulence = 1.15;
    }
    p.temperature = p.initialTemp;

    if (falling) {
      p.velocity.addScaledVector(this.tipNormal, 0.35 + this.random() * 0.65);
      p.velocity.y = -0.25 - this.random() * 0.65;
    } else {
      p.velocity.addScaledVector(this.tipNormal, isStreak ? 0.85 + this.random() * 1.20 : 0.45 + this.random() * 0.80);
      p.velocity.y = Math.max(0.22, p.velocity.y * 0.45 + 0.38 + this.random() * 0.72);
    }
  }

  spawnBurst() {
    if (this.disposed || !this.loaded) return 0;
    this.syncSpawnMatrix();
    const count = 1 + Math.floor(this.random() * this.phaseMaxBurst);
    for (let i = 0; i < count; i++) {
      this._spawnIdleParticle();
    }
    const e = this.spawnMatrix.elements;
    this.lastFlashPos.set(e[12], e[13], e[14]);
    this.sparkFlashIntensity = Math.min(1.8, this.sparkFlashIntensity + 0.32 + count * 0.14);
    this._syncGpuBuffers();
    return count;
  }

  // Emit dramatic, fast, wide-scattering radial fracture sparks at the exact moment hot ash snaps free.
  spawnFromAsh(worldPos, count = 7, inheritVel = null) {
    if (
      this.disposed ||
      !this.loaded ||
      this.heatFactor <= 0.05 ||
      !worldPos ||
      !Number.isFinite(worldPos.x) ||
      !Number.isFinite(worldPos.y) ||
      !Number.isFinite(worldPos.z)
    ) {
      return 0;
    }

    if (this.emitter) {
      this.emitter.updateWorldMatrix(true, false);
      this.tipNormal.set(0, 1, 0).transformDirection(this.emitter.matrixWorld);
    } else {
      this.tipNormal.set(1, 0, 0);
    }

    const n = Math.min(14, Math.max(1, Math.round(count)));
    const ivx = inheritVel && Number.isFinite(inheritVel.x) ? inheritVel.x : 0;
    const ivy = inheritVel && Number.isFinite(inheritVel.y) ? inheritVel.y : 0;
    const ivz = inheritVel && Number.isFinite(inheritVel.z) ? inheritVel.z : 0;

    for (let i = 0; i < n; i++) {
      const p = this._acquireSlot();
      const isStreak = this.random() < 0.72;

      // Distribute across the hot fracture seam
      const seamAng = this.random() * Math.PI * 2;
      const seamR = 0.05 + Math.sqrt(this.random()) * 0.30;
      const seamY = (this.random() - 0.5) * 0.22;
      p.position.set(
        worldPos.x + Math.cos(seamAng) * seamR,
        worldPos.y + seamY,
        worldPos.z + Math.sin(seamAng) * seamR,
      );

      const theta = this.random() * Math.PI * 2;
      const radialSpd = isStreak
        ? 2.25 + this.random() * 2.75
        : 1.35 + this.random() * 1.45;
      const upBurst = this.random() < 0.64
        ? (isStreak ? 0.65 + this.random() * 1.55 : 0.35 + this.random() * 1.05)
        : (isStreak ? -0.25 - this.random() * 1.25 : -0.20 - this.random() * 0.90);

      p.velocity.set(
        Math.cos(theta) * radialSpd + ivx * 0.35,
        upBurst + ivy * 0.25,
        Math.sin(theta) * radialSpd + ivz * 0.35,
      );
      p.velocity.addScaledVector(this.tipNormal, (isStreak ? 0.55 : 0.35) + this.random() * 0.85);

      p.age = 0;
      p.kind = isStreak ? SPARK_KINDS.STREAK : SPARK_KINDS.MOTE;
      p.kindName = isStreak ? 'streak' : 'mote';
      p.seed = this.random();
      p.bounces = 0;
      p.hasSplit = false;
      p._isAshBurst = true;
      p.isMicroSplit = false;

      if (isStreak) {
        p.life = 0.44 + this.random() * 0.34;
        p.size = 0.056 + this.random() * 0.044;
        p.initialTemp = 3050 + this.random() * 400;
        p.endTemp = 760 + this.random() * 160;
        p.coolExp = 0.95 + this.random() * 0.22;
        p.brightness = 1.65 + this.random() * 0.55;
        p.streakScale = 0.052 + this.random() * 0.024;
        p.spin = (this.random() - 0.5) * 4.0;
        p.gravity = 3.6 + this.random() * 1.3;
        p.drag = 1.45 + this.random() * 0.65;
        p.windFactor = 0.42;
        p.turbulence = 0.60;
        p.canSplit = this.random() < 0.34;
        p.splitAt = 0.22 + this.random() * 0.26;
      } else {
        p.life = 0.48 + this.random() * 0.32;
        p.size = 0.052 + this.random() * 0.038;
        p.initialTemp = 2300 + this.random() * 580;
        p.endTemp = 700 + this.random() * 140;
        p.coolExp = 0.88 + this.random() * 0.25;
        p.brightness = 1.35 + this.random() * 0.45;
        p.streakScale = 0.014 + this.random() * 0.010;
        p.spin = (this.random() < 0.5 ? -1 : 1) * (8.0 + this.random() * 11.0);
        p.gravity = 2.6 + this.random() * 1.0;
        p.drag = 2.25 + this.random() * 0.95;
        p.windFactor = 0.78;
        p.turbulence = 1.25;
        p.canSplit = false;
        p.splitAt = 1;
      }
      p.temperature = p.initialTemp;
    }

    this.lastFlashPos.copy(worldPos);
    this.sparkFlashIntensity = Math.min(3.4, this.sparkFlashIntensity + 1.25 + n * 0.22);
    this._syncGpuBuffers();
    return n;
  }

  _spawnMicroSplit(parent) {
    // Deterministic micro-branch pop (never touches this.random() so Poisson cadence stays 100% FPS-independent)
    if (this.particles.length + 2 > this.maxSparks) return;
    const remLife = Math.max(0.10, parent.life - parent.age);
    for (let k = 0; k < 2; k++) {
      const h1 = detHash(parent.seed, 11 + k * 7);
      const h2 = detHash(parent.seed, 23 + k * 13);
      const h3 = detHash(parent.seed, 37 + k * 19);
      const child = this._acquireSlot();
      child.position.copy(parent.position);

      const az = h1 * Math.PI * 2;
      const spread = 1.15 + h2 * 1.25;
      child.velocity.set(
        parent.velocity.x * 0.55 + Math.cos(az) * spread,
        parent.velocity.y * 0.45 + (h3 - 0.30) * 1.45,
        parent.velocity.z * 0.55 + Math.sin(az) * spread,
      );

      child.age = 0;
      child.life = Math.min(remLife * 0.92, 0.14 + h2 * 0.14);
      child.size = 0.032 + h3 * 0.020;
      child.kind = SPARK_KINDS.STREAK;
      child.kindName = 'streak';
      child.initialTemp = 2900 + h1 * 420;
      child.endTemp = 780;
      child.temperature = child.initialTemp;
      child.coolExp = 1.05;
      child.brightness = 1.45 + h2 * 0.35;
      child.streakScale = 0.048 + h3 * 0.018;
      child.seed = detHash(parent.seed, 59 + k * 29);
      child.spin = (h1 - 0.5) * 4.0;
      child.gravity = 3.4 + h2 * 1.1;
      child.drag = 2.4 + h3 * 0.9;
      child.windFactor = 0.55;
      child.turbulence = 0.8;
      child.bounces = 1;
      child.canSplit = false;
      child.hasSplit = true;
      child._isAshBurst = true;
      child.isMicroSplit = true;
    }
    this.sparkFlashIntensity = Math.min(3.4, this.sparkFlashIntensity + 0.14);
  }

  _stepParticles(dt) {
    const wx = this.wind.x;
    const wz = this.wind.z;
    const t = this.time;

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dt;
      if (p.age >= p.life) {
        this._releaseAt(i);
        continue;
      }

      const ageNorm = p.age / Math.max(p.life, 1e-4);

      // Exponential aerodynamic drag toward ambient wind + ballistic gravity
      const damp = Math.exp(-p.drag * dt);
      const windPull = (1 - damp) * p.windFactor;
      p.velocity.x = p.velocity.x * damp + wx * windPull;
      p.velocity.z = p.velocity.z * damp + wz * windPull;
      p.velocity.y = p.velocity.y * damp - p.gravity * dt;

      // Subtle analytical 3D turbulence curl / swirl for drifting ember weave
      const sx = p.position.x * 2.1 + t * 1.35 + p.seed * 17.0;
      const sy = p.position.y * 2.1 - t * 0.95 + p.seed * 31.0;
      const sz = p.position.z * 2.1 + t * 1.15 + p.seed * 43.0;
      const turb = p.turbulence * dt;
      p.velocity.x += (Math.sin(sy) * Math.cos(sz) - Math.cos(sx * 0.7) * Math.sin(sy * 1.3)) * turb;
      p.velocity.y += (Math.sin(sz) * Math.cos(sx)) * (turb * 0.5);
      p.velocity.z += (Math.sin(sx) * Math.cos(sy) - Math.cos(sz * 0.7) * Math.sin(sx * 1.3)) * turb;

      const prevY = p.position.y;
      p.position.x += p.velocity.x * dt;
      p.position.y += p.velocity.y * dt;
      p.position.z += p.velocity.z * dt;

      // Optional bounce when falling sparks hit ceramic ashtray basin (~-2.32) or wooden tabletop (-2.65)
      if (p.velocity.y < 0 && p.bounces < 2) {
        const dx = p.position.x - ASHTRAY_CENTER_X;
        const dz = p.position.z - ASHTRAY_CENTER_Z;
        const r2 = dx * dx + dz * dz;
        let floorY = TABLE_Y;
        if (r2 <= ASHTRAY_INNER_R * ASHTRAY_INNER_R) {
          const rNorm = Math.sqrt(r2) / ASHTRAY_INNER_R;
          floorY = ASHTRAY_FLOOR_Y + ASHTRAY_CONCAVITY * rNorm * rNorm;
        }
        if (prevY >= floorY && p.position.y < floorY) {
          const h1 = detHash(p.seed, 101 + p.bounces * 17);
          const h2 = detHash(p.seed, 131 + p.bounces * 23);
          const h3 = detHash(p.seed, 163 + p.bounces * 29);
          p.position.y = floorY + 0.004;
          p.velocity.y = Math.abs(p.velocity.y) * (0.28 + h1 * 0.24);
          p.velocity.x = p.velocity.x * 0.64 + (h2 - 0.5) * 0.72;
          p.velocity.z = p.velocity.z * 0.64 + (h3 - 0.5) * 0.72;
          p.bounces += 1;
          p.initialTemp = Math.max(950, p.initialTemp * 0.90);
        }
      }

      // Continuous Planckian blackbody cooling over lifetime
      const cool = Math.pow(Math.max(0, 1 - ageNorm), p.coolExp);
      p.temperature = p.endTemp + (p.initialTemp - p.endTemp) * cool;

      // Optional organic mid-flight micro-branch pop on energetic ash-fracture needle sparks
      if (p.canSplit && !p.hasSplit && ageNorm >= p.splitAt) {
        p.hasSplit = true;
        this._spawnMicroSplit(p);
      }
    }
  }

  _syncGpuBuffers() {
    const count = this.particles.length;
    const posArr = this._posArray;
    const velArr = this._velArray;
    const stateArr = this._stateArray;
    const traitsArr = this._traitsArray;

    for (let i = 0; i < count; i++) {
      const p = this.particles[i];
      const i3 = i * 3;
      const i4 = i * 4;

      posArr[i3] = p.position.x;
      posArr[i3 + 1] = p.position.y;
      posArr[i3 + 2] = p.position.z;

      velArr[i3] = p.velocity.x;
      velArr[i3 + 1] = p.velocity.y;
      velArr[i3 + 2] = p.velocity.z;

      stateArr[i4] = Math.min(1, Math.max(0, p.age / Math.max(p.life, 1e-4)));
      stateArr[i4 + 1] = p.temperature;
      stateArr[i4 + 2] = p.size;
      stateArr[i4 + 3] = p.brightness;

      traitsArr[i4] = p.kind;
      traitsArr[i4 + 1] = p.streakScale;
      traitsArr[i4 + 2] = p.seed;
      traitsArr[i4 + 3] = p.spin;
    }

    this.geometry.instanceCount = count;
    this.mesh.visible = count > 0;
    if (count > 0) {
      this._posAttr.needsUpdate = true;
      this._velAttr.needsUpdate = true;
      this._stateAttr.needsUpdate = true;
      this._traitsAttr.needsUpdate = true;
    }
  }

  // Returns live flickering spark light position + intensity so ash & ashtray catch bright spark glow.
  getSparkLightState(targetPos = new THREE.Vector3()) {
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    let weight = 0;

    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const life = Math.max(p.life || 0.5, 1e-4);
      const rem = Math.max(0, 1 - p.age / life);
      if (rem <= 0) continue;
      const tempWeight = Math.min(1.5, Math.max(0.25, (p.temperature - 700) / 2200));
      const boost = p._isAshBurst ? 1.85 : 1.0;
      const w = rem * tempWeight * boost;
      sumX += p.position.x * w;
      sumY += p.position.y * w;
      sumZ += p.position.z * w;
      weight += w;
    }

    const flash = this.sparkFlashIntensity;
    if (weight > 1e-4) {
      targetPos.set(sumX / weight, sumY / weight, sumZ / weight);
      return {
        position: targetPos,
        intensity: Math.min(3.4, weight * 0.45 + flash),
      };
    }
    targetPos.copy(this.lastFlashPos);
    return { position: targetPos, intensity: flash };
  }

  update(deltaTime, wind) {
    if (
      this.disposed ||
      !this.loaded ||
      !Number.isFinite(deltaTime) ||
      deltaTime <= 0 ||
      !wind ||
      !Number.isFinite(wind.x) ||
      !Number.isFinite(wind.z)
    ) {
      return;
    }

    const dt = Math.min(deltaTime, 0.1);
    this.sparkFlashIntensity *= Math.exp(-dt * 5.5);
    if (this.sparkFlashIntensity < 0.005) this.sparkFlashIntensity = 0;
    this.wind.set(wind.x, Number.isFinite(wind.y) ? wind.y : 0, wind.z);
    let rate = this.getEffectiveRate();

    // Split substeps at phase and Poisson event boundaries so idle emission cadence is strictly FPS-independent.
    let remaining = dt;
    while (remaining > 1e-9) {
      const step = rate > 0
        ? Math.min(remaining, this.wait, this.phaseTimer)
        : Math.min(remaining, this.phaseTimer);
      if (step > 0) {
        this.time += step;
        if (this.particles.length > 0) {
          this._stepParticles(step);
        }
        this.phaseTimer -= step;
        if (rate > 0) this.wait -= step;
        else this.wait = Infinity;
        remaining -= step;
      }
      if (this.phaseTimer <= 1e-9) {
        this.nextPhase();
        rate = this.getEffectiveRate();
        this.wait = this.nextWait(rate);
      } else if (rate > 0 && this.wait <= 1e-9) {
        this.spawnBurst();
        this.wait = this.nextWait(rate);
      }
    }

    this.material.uniforms.uTime.value = this.time;
    this._syncGpuBuffers();
  }

  reset(burnProgress = 0) {
    this.burnProgress = Number.isFinite(burnProgress) ? Math.min(1, Math.max(0, burnProgress)) : 0;
    this.tipOverride = null;
    this.sparkFlashIntensity = 0;
    this._clearParticles();
    this.nextPhase();
    this.wait = this.nextWait();
  }

  dispose() {
    this.disposed = true;
    this.loaded = false;
    this._clearParticles();
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
