import * as THREE from 'three';
import { BatchedRenderer, ParticleSystem, RenderMode } from 'three.quarks';
import {
  ApplyForce,
  Bezier,
  CircleEmitter,
  ColorOverLife,
  ConstantColor,
  ConstantValue,
  EmitterMode,
  Gradient,
  IntervalValue,
  Noise,
  PiecewiseBezier,
  SizeOverLife,
  Vector3 as QVec3,
  Vector4 as QVec4,
} from 'quarks.core';

const ASSETS = new URL('./assets/ember-spark/', import.meta.url);
const DISK_TRANSFORM = new THREE.Matrix4()
  .makeTranslation(0, 0.03, 0)
  .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));

class EmberSparkBehavior {
  constructor(
    frameRanges,
    random = Math.random,
    wind = new THREE.Vector3(),
    tipNormal = new THREE.Vector3(1, 0, 0),
  ) {
    this.type = 'EmberSpark';
    this.frameRanges = frameRanges;
    this.random = random;
    this.wind = wind;
    this.tipNormal = tipNormal;
    this.time = 0;
    this.ashBurstActive = false;
    this.ashBurstVelHint = null;
  }

  initialize(particle) {
    const variantIdx = Math.floor(this.random() * this.frameRanges.length);
    const range = this.frameRanges[variantIdx];
    particle._emberRange = range;
    particle.uvTile = range[0];
    particle._emberSeed = this.random();
    particle._emberSpin = (this.random() - 0.5) * 2.0;

    if (this.ashBurstActive) {
      // High-energy fracture burst when ash breaks/falls: brighter, larger, wider & much farther ejection!
      particle._isAshBurst = true;
      particle._emberExtraGravity = 0.55 + this.random() * 0.45;
      particle.life = Math.min(0.80, Math.max(0.50, particle.life * 1.35));
      if (typeof particle.size === 'number') {
        particle.size *= 1.24 + this.random() * 0.34;
      }
      const theta = this.random() * Math.PI * 2;
      const radialSpd = 1.65 + this.random() * 2.35;
      const upBurst = this.random() < 0.65
        ? 0.55 + this.random() * 1.45
        : -0.20 - this.random() * 0.95;
      particle.velocity.x = Math.cos(theta) * radialSpd + (this.ashBurstVelHint?.x ?? 0) * 0.35;
      particle.velocity.y = upBurst + (this.ashBurstVelHint?.y ?? 0) * 0.25;
      particle.velocity.z = Math.sin(theta) * radialSpd + (this.ashBurstVelHint?.z ?? 0) * 0.35;
      particle.velocity.addScaledVector(this.tipNormal, 0.55 + this.random() * 0.95);
      return;
    }

    particle._isAshBurst = false;
    const falling = this.random() < 0.35;
    particle._emberExtraGravity = falling ? 1.25 + this.random() * 0.45 : 0.45 + this.random() * 0.25;

    if (falling) {
      particle.velocity.addScaledVector(this.tipNormal, 0.35 + this.random() * 0.65);
      particle.velocity.y = -0.25 - this.random() * 0.55;
    } else {
      particle.velocity.addScaledVector(this.tipNormal, 0.75 + this.random() * 1.15);
      particle.velocity.y = Math.max(0.20, particle.velocity.y * 0.45 + 0.35 + this.random() * 0.65);
    }
  }

  frameUpdate(delta) {
    this.time += delta;
  }

  update(particle, delta) {
    const range = particle._emberRange;
    if (range) {
      const life = Math.max(particle.life, 1e-4);
      const p = Math.min(1, Math.max(0, particle.age / life));
      const [from, to] = range;
      particle.uvTile = from + Math.min(to - from, Math.floor(p * (to - from + 1)));
    }

    // Couple horizontal advection to wind and give falling motes extra downward pull.
    particle.velocity.x += this.wind.x * 0.55 * delta;
    particle.velocity.z += this.wind.z * 0.55 * delta;
    particle.velocity.y -= (particle._emberExtraGravity ?? 0) * delta;
    if (typeof particle.rotation === 'number') {
      particle.rotation += (particle._emberSpin ?? 0) * delta;
    }

    // Subtle high-frequency ember pulse on top of ColorOverLife cooling curve.
    const seed = particle._emberSeed ?? 0.5;
    const tick = this.time * (12 + seed * 7) + seed * 97;
    const f = tick - Math.floor(tick);
    const smooth = f * f * (3 - 2 * f);
    const h0 = Math.sin(Math.floor(tick) * 127.1 + seed * 311.7) * 43758.5453;
    const h1 = Math.sin((Math.floor(tick) + 1) * 127.1 + seed * 311.7) * 43758.5453;
    const pulse = (h0 - Math.floor(h0)) * (1 - smooth) + (h1 - Math.floor(h1)) * smooth;
    const gain = (0.78 + 0.42 * pulse) * (particle._isAshBurst ? 1.75 : 1.0);
    particle.color.x *= gain;
    particle.color.y *= gain;
    particle.color.z *= gain;
  }

  reset() {
    this.time = 0;
  }

  clone() {
    return new EmberSparkBehavior(this.frameRanges, this.random, this.wind, this.tipNormal);
  }
}

export class SparkSystem {
  constructor(scene, emitter, { radius = 0.36, random = Math.random, ashSpan = false } = {}) {
    this.scene = scene;
    this.emitter = emitter ?? null;
    this.radius = radius;
    this.random = random;
    this.ashSpan = Boolean(ashSpan);
    this.baseRate = 0.52;
    this.heatFactor = 1;
    this.burnProgress = 0;
    this.nextPhase();
    this.wait = this.nextWait();
    this.disposed = false;
    this.loaded = false;

    this.tipOverride = null;
    this.wind = new THREE.Vector3();
    this.tipNormal = new THREE.Vector3(1, 0, 0);
    this.spawnMatrix = new THREE.Matrix4();
    this.ashOffsetMatrix = new THREE.Matrix4();
    this.ashBurstMatrix = new THREE.Matrix4();
    this.sparkFlashIntensity = 0;
    this.lastFlashPos = new THREE.Vector3();
    this.frames = [];
    this.frameRanges = [[0, 8]];
    this.textures = [];
    this.material = null;
    this.particleSystem = null;

    this.batchRenderer = new BatchedRenderer();
    this.batchRenderer.name = 'EmberSparks';
    this.batchRenderer.visible = false;
    scene.add(this.batchRenderer);

    this.ready = this.loadAssets();
  }

  async loadAssets() {
    const response = await fetch(new URL('ember-spark.json', ASSETS));
    if (!response.ok) throw new Error(`Spark metadata: HTTP ${response.status}`);
    const data = await response.json();
    const { w, h } = data.meta?.size ?? {};
    const info = data.meta?.beanfx;

    if (
      !(w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h)) ||
      !Array.isArray(data.frames) ||
      !data.frames.length ||
      data.frames.length > 64
    ) {
      throw new Error('Invalid spark atlas metadata');
    }

    this.frames = data.frames.map(({ frame: f }) => {
      if (
        !f ||
        ![f.x, f.y, f.w, f.h].every(Number.isFinite) ||
        f.x < 0 ||
        f.y < 0 ||
        f.w < 2 ||
        f.h < 2 ||
        f.x + f.w > w ||
        f.y + f.h > h
      ) {
        throw new Error('Invalid spark atlas frame');
      }
      return [(f.x + 0.5) / w, (f.y + 0.5) / h, (f.w - 1) / w, (f.h - 1) / h];
    });

    this.frameRanges = (data.meta.frameTags ?? []).map(({ from, to }) => {
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= this.frames.length) {
        throw new Error('Invalid spark variant frame range');
      }
      return [from, to];
    });
    if (!this.frameRanges.length || this.frameRanges.length > 255) {
      throw new Error('Missing spark variants');
    }

    const sheetName = info?.sheet ?? data.meta?.image;
    if (typeof sheetName !== 'string' || !/^[a-zA-Z0-9_-]+\.png$/.test(sheetName)) {
      throw new Error('Invalid spark texture filename');
    }

    const loader = new THREE.TextureLoader();
    const texture = await loader.loadAsync(new URL(sheetName, ASSETS).href);
    if (this.disposed) {
      texture.dispose();
      return;
    }

    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    this.textures = [texture];

    const firstFrame = data.frames[0].frame;
    const uTileCount = Math.max(1, Math.round(w / firstFrame.w));
    const vTileCount = Math.max(1, Math.round(h / firstFrame.h));

    this.material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.sparkBehavior = new EmberSparkBehavior(this.frameRanges, this.random, this.wind, this.tipNormal);
    this.particleSystem = new ParticleSystem({
      duration: 5,
      looping: true,
      prewarm: false,
      worldSpace: true,
      autoDestroy: false,
      startLife: new IntervalValue(0.30, 0.80),
      startSpeed: new IntervalValue(0.30, 0.75),
      startSize: new IntervalValue(0.30, 0.62),
      startRotation: new IntervalValue(0, Math.PI * 2),
      startColor: new ConstantColor(new QVec4(1, 1, 1, 1)),
      emissionOverTime: new ConstantValue(0),
      emissionOverDistance: new ConstantValue(0),
      shape: new CircleEmitter({
        radius: this.radius,
        arc: Math.PI * 2,
        thickness: 1,
        mode: EmitterMode.Random,
      }),
      behaviors: [
        new ColorOverLife(
          new Gradient(
            [
              [new QVec3(1.85, 1.50, 0.95), 0],
              [new QVec3(1.65, 0.82, 0.24), 0.55],
              [new QVec3(1.1, 0.30, 0.05), 1],
            ],
            [
              [0.4, 0],
              [1, 0.06],
              [1, 0.72],
              [0, 1],
            ],
          ),
        ),
        new SizeOverLife(new PiecewiseBezier([[new Bezier(0.95, 1.18, 0.96, 0.55), 0]])),
        new ApplyForce(new QVec3(0, -1, 0), new ConstantValue(1.45)),
        new Noise(new ConstantValue(1.5), new ConstantValue(0.22), new ConstantValue(0.10), new ConstantValue(0)),
        this.sparkBehavior,
      ],
      renderMode: RenderMode.BillBoard,
      uTileCount,
      vTileCount,
      blendTiles: false,
      material: this.material,
    });

    this.batchRenderer.add(this.particleSystem.emitter);
    this.batchRenderer.addSystem(this.particleSystem);
    this.loaded = true;
    this.batchRenderer.visible = true;
  }

  nextPhase() {
    const u = this.random();
    if (u < 0.54) {
      // True sleep / quiet dwell: zero idle sparks so combustion breathes naturally instead of sparking nonstop.
      this.phaseRate = 0;
      this.phaseTimer = 2.4 + this.random() * 3.2;
      this.phaseMaxBurst = 1;
    } else if (u < 0.86) {
      // Sparse single stray ember pop.
      this.phaseRate = 0.24 + this.random() * 0.24;
      this.phaseTimer = 1.0 + this.random() * 1.3;
      this.phaseMaxBurst = 1;
    } else {
      // Short mild crackle (still restrained vs dramatic ash-fall bursts).
      this.phaseRate = 0.58 + this.random() * 0.34;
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
      // Distribute bursts across the attached burning ash crust (+Y on EmberTipAnchor = +X along ash column).
      const ashLen = this.getAttachedAshLength();
      const d = 0.05 + this.random() * ashLen * 0.82;
      const droop = -d * d * 0.055;
      this.ashOffsetMatrix.makeTranslation(-droop, d, 0);
      this.spawnMatrix.multiply(this.ashOffsetMatrix);
    }
    // CircleEmitter emits in local XY (+Z normal); align with EmberCap local XZ (+Y normal) and offset slightly outward.
    this.spawnMatrix.multiply(DISK_TRANSFORM);
  }

  spawnBurst() {
    if (!this.particleSystem) return;
    this.syncSpawnMatrix();
    this.particleSystem.normalMatrix?.getNormalMatrix?.(this.spawnMatrix);
    const count = 1 + Math.floor(this.random() * this.phaseMaxBurst);
    this.particleSystem.spawn(count, this.particleSystem.emissionState, this.spawnMatrix);
    const e = this.spawnMatrix.elements;
    this.lastFlashPos.set(e[12], e[13], e[14]);
    this.sparkFlashIntensity = Math.min(1.8, this.sparkFlashIntensity + 0.35 + count * 0.12);
  }

  // Emit bright, wide-flying sparks directly from a breaking or falling hot ash piece in world space.
  spawnFromAsh(worldPos, count = 7, velocityHint = null) {
    if (
      this.disposed ||
      !this.loaded ||
      !this.particleSystem ||
      this.heatFactor <= 0.05 ||
      !worldPos ||
      !Number.isFinite(worldPos.x) ||
      !Number.isFinite(worldPos.y) ||
      !Number.isFinite(worldPos.z)
    ) {
      return 0;
    }
    const n = Math.min(14, Math.max(1, Math.round(count)));
    this.ashBurstMatrix.makeTranslation(worldPos.x, worldPos.y, worldPos.z);
    // Wider fracture seam radius (0.44) + high-energy radial impulse via ashBurstActive!
    const s = 0.44;
    const e = this.ashBurstMatrix.elements;
    e[0] = s; e[5] = s; e[10] = s;
    this.particleSystem.normalMatrix?.getNormalMatrix?.(this.ashBurstMatrix);
    if (this.sparkBehavior) {
      this.sparkBehavior.ashBurstActive = true;
      this.sparkBehavior.ashBurstVelHint = velocityHint;
    }
    try {
      this.particleSystem.spawn(n, this.particleSystem.emissionState, this.ashBurstMatrix);
    } finally {
      if (this.sparkBehavior) {
        this.sparkBehavior.ashBurstActive = false;
        this.sparkBehavior.ashBurstVelHint = null;
      }
    }
    this.lastFlashPos.copy(worldPos);
    this.sparkFlashIntensity = Math.min(3.4, this.sparkFlashIntensity + 1.15 + n * 0.22);
    return n;
  }

  // Returns live flickering spark light position + intensity so ash catches bright spark glow.
  getSparkLightState(targetPos = new THREE.Vector3()) {
    const particles = this.particleSystem?.particles;
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    let weight = 0;
    if (Array.isArray(particles) && particles.length > 0) {
      for (const p of particles) {
        const life = Math.max(p.life || 0.5, 1e-4);
        const rem = Math.max(0, 1 - (p.age || 0) / life);
        if (rem <= 0 || !p.position) continue;
        const boost = p._isAshBurst ? 1.8 : 1.0;
        sumX += p.position.x * rem * boost;
        sumY += p.position.y * rem * boost;
        sumZ += p.position.z * rem * boost;
        weight += rem * boost;
      }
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
      !this.particleSystem ||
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
    this.wind.set(wind.x, wind.y ?? 0, wind.z);
    let rate = this.getEffectiveRate();

    // Split substeps at phase and Poisson event times so emission stays FPS-independent.
    let remaining = dt;
    while (remaining > 1e-9) {
      const step = rate > 0
        ? Math.min(remaining, this.wait, this.phaseTimer)
        : Math.min(remaining, this.phaseTimer);
      if (step > 0) {
        this.batchRenderer.update(step);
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
  }

  reset(initialHeat = 1) {
    this.heatFactor = Number.isFinite(initialHeat) ? Math.min(2, Math.max(0, initialHeat)) : 1;
    this.burnProgress = 0;
    this.tipOverride = null;
    this.sparkFlashIntensity = 0;
    this.nextPhase();
    this.wait = this.nextWait();
    this.particleSystem?.restart();
  }

  dispose() {
    this.disposed = true;
    this.loaded = false;
    this.batchRenderer.removeFromParent();
    if (this.particleSystem) {
      this.particleSystem.emitter?.removeFromParent();
      this.batchRenderer.deleteSystem(this.particleSystem);
      this.particleSystem.dispose();
      this.particleSystem = null;
    }
    this.material?.dispose();
    this.material = null;
    for (const texture of this.textures) texture.dispose();
    this.textures = [];
  }
}
