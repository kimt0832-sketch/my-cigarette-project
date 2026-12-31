import * as THREE from 'three';
import { SCENE_LAYOUT } from './ashtray.js?v=gh-pages20';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function hash2(ix, iy, seed = 0) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise2(x, y, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const n00 = hash2(ix, iy, seed);
  const n10 = hash2(ix + 1, iy, seed);
  const n01 = hash2(ix, iy + 1, seed);
  const n11 = hash2(ix + 1, iy + 1, seed);
  return (n00 * (1 - sx) + n10 * sx) * (1 - sy) + (n01 * (1 - sx) + n11 * sx) * sy;
}

function fbm2(x, y, octaves, seed = 0) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise2(x * freq, y * freq, seed + o * 71);
    norm += amp;
    amp *= 0.5;
    freq *= 2.02;
  }
  return sum / Math.max(1e-5, norm);
}

/**
 * Procedural Dark Smoked Walnut Multi-Plank Tabletop PBR Maps (Albedo, Roughness, Bump).
 * Rich espresso-walnut grain with subtle bevel seams & warm satin-oil sheen — preserves high contrast for ash & smoke.
 */
function createWalnutWoodTextures(size = 1024, maxAniso = 4) {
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

  const plankCount = 6;
  const plankOffsets = [0.0, 17.3, 41.8, 63.1, 89.4, 112.7];
  const plankTones = [0.96, 1.04, 0.92, 1.07, 0.95, 1.01];
  const knotCenters = [
    { u: 0.24, v: 0.22, r: 0.045 },
    { u: 0.72, v: 0.64, r: 0.052 },
    { u: 0.42, v: 0.85, r: 0.038 },
  ];

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const pFloat = v * plankCount;
    const pIdx = Math.min(plankCount - 1, Math.floor(pFloat));
    const pLocal = pFloat - pIdx;
    // Crisp dark micro-bevel seam between planks
    const seamDist = Math.min(pLocal, 1 - pLocal);
    const seam = seamDist < 0.012 ? seamDist / 0.012 : 1.0;
    const off = plankOffsets[pIdx];
    const tone = plankTones[pIdx];

    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Domain-warped organic wood growth rings stretched horizontally along tabletop X
      let wx = u * 5.2 + off;
      let wy = v * 28.0 + off * 0.45;

      // Subtle knot swirl deflection
      for (let k = 0; k < knotCenters.length; k++) {
        const kn = knotCenters[k];
        const du = (u - kn.u) * 2.2;
        const dv = v - kn.v;
        const d = Math.hypot(du, dv);
        if (d < kn.r * 3.5) {
          const pull = Math.exp(-(d * d) / (kn.r * kn.r * 1.4));
          wy += pull * 2.2;
        }
      }

      const warp = fbm2(wx * 0.75, wy * 0.22, 4, 13);
      const fineFiber = valueNoise2(u * 140 + off, v * 360, 47);
      const ringVal = Math.sin((wy + warp * 5.6) * 3.1);
      const ring = 0.5 + 0.5 * ringVal;
      const sharpGrain = Math.pow(ring, 1.45);
      const macroVar = fbm2(u * 2.8 + off * 0.3, v * 3.4, 3, 89);

      // Gentle radial desk vignette baked toward outer far edges so outer table blends into moody room
      const dx = (u - 0.5) * 1.55;
      const dz = (v - 0.48) * 1.65;
      const vig = clamp(1.0 - (dx * dx + dz * dz) * 0.38, 0.42, 1.0);

      // Dark smoked walnut palette (#24160e -> #543722)
      const baseR = (38 + sharpGrain * 44 + (macroVar - 0.5) * 18 + (fineFiber - 0.5) * 10) * tone * vig;
      const baseG = (24 + sharpGrain * 29 + (macroVar - 0.5) * 12 + (fineFiber - 0.5) * 7) * tone * vig;
      const baseB = (15 + sharpGrain * 18 + (macroVar - 0.5) * 8 + (fineFiber - 0.5) * 5) * tone * vig;

      const seamMul = 0.26 + 0.74 * seam;
      const r = clamp(Math.round(baseR * seamMul), 6, 135);
      const g = clamp(Math.round(baseG * seamMul), 4, 96);
      const b = clamp(Math.round(baseB * seamMul), 3, 64);

      // Hand-rubbed matte-oiled walnut finish (natural warm sheen, never glossy plastic waves!)
      const rgh = clamp(0.62 + (1 - sharpGrain) * 0.18 + (1 - seam) * 0.20 + (fineFiber - 0.5) * 0.10, 0.54, 0.95);
      const rghByte = Math.round(rgh * 255);

      const bmp = clamp(Math.round((0.52 + (sharpGrain - 0.5) * 0.22 + (fineFiber - 0.5) * 0.28 - (1 - seam) * 0.42) * 255), 0, 255);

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

  const configure = (tex, isSrgb) => {
    if (isSrgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3.4, 1.0);
    tex.anisotropy = Math.min(8, maxAniso || 4);
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: configure(new THREE.CanvasTexture(cAlb), true),
    roughnessMap: configure(new THREE.CanvasTexture(cRgh), false),
    bumpMap: configure(new THREE.CanvasTexture(cBmp), false),
  };
}

/**
 * Procedural Cozy Dim Interior Room Equirectangular Backdrop (1024x512 optical bokeh CanvasTexture).
 * Carefully composes a dark charcoal-warm wall behind the rising smoke plume (-Z / upper center),
 * a soft cool twilight window glow on the far-left rear, and warm amber desk-lamp / bookshelf bokeh off-axis!
 */
function createBlurredRoomBackground() {
  if (typeof document === 'undefined' || !THREE.CanvasTexture) return null;
  const W = 1024;
  const H = 512;
  const src = document.createElement('canvas');
  src.width = W;
  src.height = H;
  const ctx = src.getContext('2d');

  // 1. Base cozy dim room wall & ceiling gradient (equirectangular: y=0 zenith, y=256 horizon, y=512 nadir)
  // Visible room backdrop above table sits in y ∈ [175..295]; default camera looks toward u = 0.152 (x ≈ 156, span x ∈ [30..280]).
  const wallGrad = ctx.createLinearGradient(0, 0, 0, H);
  wallGrad.addColorStop(0.0, '#0d0e13');  // shadowed plaster ceiling
  wallGrad.addColorStop(0.28, '#17161c'); // upper dim wall
  wallGrad.addColorStop(0.46, '#231f22'); // eye-level cozy warm-taupe shadow wall
  wallGrad.addColorStop(0.62, '#1d1612'); // wooden wainscot / lower room bounce
  wallGrad.addColorStop(1.0, '#0c0907');  // dark floor under table
  ctx.fillStyle = wallGrad;
  ctx.fillRect(0, 0, W, H);

  // Helper to paint wrapped across equirectangular seam (x=0 / x=W)
  const drawWrapped = (fn) => {
    for (const shift of [-W, 0, W]) {
      ctx.save();
      ctx.translate(shift, 0);
      fn(ctx);
      ctx.restore();
    }
  };

  drawWrapped((c) => {
    // Subtle vertical room corners & warm wood wainscoting molding around entire 360° room
    c.fillStyle = 'rgba(12, 10, 9, 0.48)';
    c.fillRect(0, 268, W, 10); // horizon chair-rail molding
    c.fillStyle = 'rgba(42, 30, 21, 0.36)';
    c.fillRect(0, 278, W, 80); // warm wood lower wall paneling

    // Distant bookshelf & cabinet silhouettes placed around the 360° room perimeter
    c.fillStyle = 'rgba(34, 24, 18, 0.72)';
    c.fillRect(282, 175, 118, 128); // right-rear wooden bookcase (partially visible right edge of default view!)
    c.fillRect(465, 170, 140, 136); // side wall credenza & shelves
    c.fillRect(835, 176, 130, 126); // rear-left cabinet
    // Subtle shelf horizontals & book spines on the right bookcase
    c.fillStyle = 'rgba(72, 50, 34, 0.42)';
    c.fillRect(288, 206, 106, 6);
    c.fillRect(288, 236, 106, 6);
    c.fillRect(288, 266, 106, 6);

    // Subtle framed wall art slightly off-axis left of smoke plume
    c.fillStyle = 'rgba(38, 33, 31, 0.65)';
    c.fillRect(118, 188, 42, 54);
    c.strokeStyle = 'rgba(84, 70, 56, 0.48)';
    c.lineWidth = 3;
    c.strokeRect(118, 188, 42, 54);

    // 1) Cool twilight multi-pane window on SCREEN-LEFT of default view (u ≈ 0.04..0.10 -> x ≈ 42..105)
    const winGrad = c.createRadialGradient(74, 218, 8, 74, 218, 96);
    winGrad.addColorStop(0.0, 'rgba(110, 152, 204, 0.72)');
    winGrad.addColorStop(0.42, 'rgba(66, 98, 144, 0.42)');
    winGrad.addColorStop(1.0, 'rgba(20, 24, 34, 0.0)');
    c.fillStyle = winGrad;
    c.fillRect(-30, 110, 210, 215);
    // Crisp window muntin panes + drapery edges (softened cleanly by defocus blur!)
    c.fillStyle = 'rgba(138, 178, 224, 0.48)';
    c.fillRect(50, 184, 21, 34);
    c.fillRect(77, 184, 21, 34);
    c.fillRect(50, 224, 21, 36);
    c.fillRect(77, 224, 21, 36);
    // Soft curtain shadows framing the window
    c.fillStyle = 'rgba(14, 15, 20, 0.58)';
    c.fillRect(34, 168, 15, 112);
    c.fillRect(100, 168, 14, 112);

    // 2) Warm amber practical floor/table lamp on SCREEN-RIGHT of default view (u ≈ 0.24..0.31 -> x ≈ 245..315)
    const lampGrad = c.createRadialGradient(268, 216, 6, 268, 216, 108);
    lampGrad.addColorStop(0.0, 'rgba(255, 192, 112, 0.84)');
    lampGrad.addColorStop(0.32, 'rgba(218, 136, 62, 0.48)');
    lampGrad.addColorStop(0.68, 'rgba(108, 60, 28, 0.20)');
    lampGrad.addColorStop(1.0, 'rgba(24, 16, 12, 0.0)');
    c.fillStyle = lampGrad;
    c.fillRect(160, 108, 220, 220);
    // Recognizable blurred lampshade silhouette
    c.fillStyle = 'rgba(255, 224, 166, 0.72)';
    c.beginPath();
    c.moveTo(254, 198);
    c.lineTo(282, 198);
    c.lineTo(288, 224);
    c.lineTo(248, 224);
    c.closePath();
    c.fill();

    // 3) Side-wall warm picture light / sconce (u ≈ 0.48 -> x ≈ 495)
    const sideLamp = c.createRadialGradient(495, 214, 8, 495, 214, 118);
    sideLamp.addColorStop(0.0, 'rgba(242, 168, 92, 0.68)');
    sideLamp.addColorStop(0.42, 'rgba(156, 92, 44, 0.30)');
    sideLamp.addColorStop(1.0, 'rgba(24, 18, 15, 0.0)');
    c.fillStyle = sideLamp;
    c.fillRect(370, 96, 250, 236);

    // 4) Rear-room warm open doorway & hallway glow (u ≈ 0.68..0.76 -> x ≈ 695..780, visible in rear orbit!)
    const hallGrad = c.createRadialGradient(730, 222, 10, 730, 222, 130);
    hallGrad.addColorStop(0.0, 'rgba(228, 156, 86, 0.68)');
    hallGrad.addColorStop(0.45, 'rgba(138, 82, 42, 0.32)');
    hallGrad.addColorStop(1.0, 'rgba(22, 16, 14, 0.0)');
    c.fillStyle = hallGrad;
    c.fillRect(590, 92, 280, 260);
    // Warm vertical doorway spill rectangle + dark door frame
    c.fillStyle = 'rgba(248, 186, 112, 0.36)';
    c.fillRect(706, 174, 48, 118);
    c.fillStyle = 'rgba(18, 13, 10, 0.52)';
    c.fillRect(694, 168, 12, 130);
    c.fillRect(754, 168, 12, 130);

    // 5) Secondary cool-warm balance lamp on far-rear left (u ≈ 0.90 -> x ≈ 920)
    const rearLeft = c.createRadialGradient(925, 216, 8, 925, 216, 115);
    rearLeft.addColorStop(0.0, 'rgba(218, 146, 82, 0.54)');
    rearLeft.addColorStop(0.48, 'rgba(116, 72, 44, 0.22)');
    rearLeft.addColorStop(1.0, 'rgba(18, 16, 18, 0.0)');
    c.fillStyle = rearLeft;
    c.fillRect(805, 100, 240, 230);

    // 6) Optical circular bokeh orbs scattered around room lights (off-axis from center smoke corridor!)
    const bokeh = [
      { x: 242, y: 204, r: 12, col: 'rgba(255, 214, 148, 0.42)' },
      { x: 292, y: 232, r: 9, col: 'rgba(255, 186, 108, 0.36)' },
      { x: 324, y: 214, r: 15, col: 'rgba(232, 152, 78, 0.24)' },
      { x: 56, y: 238, r: 11, col: 'rgba(148, 192, 238, 0.30)' },
      { x: 98, y: 196, r: 8, col: 'rgba(130, 176, 224, 0.28)' },
      { x: 472, y: 200, r: 13, col: 'rgba(255, 202, 130, 0.30)' },
      { x: 526, y: 228, r: 10, col: 'rgba(235, 162, 88, 0.26)' },
      { x: 718, y: 202, r: 14, col: 'rgba(255, 212, 146, 0.34)' },
      { x: 748, y: 236, r: 11, col: 'rgba(244, 172, 96, 0.28)' },
      { x: 912, y: 210, r: 12, col: 'rgba(238, 166, 94, 0.26)' },
    ];
    for (const b of bokeh) {
      const bg = c.createRadialGradient(b.x, b.y, b.r * 0.25, b.x, b.y, b.r);
      bg.addColorStop(0, b.col);
      bg.addColorStop(0.78, b.col);
      bg.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = bg;
      c.beginPath();
      c.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      c.fill();
    }
  });

  // 2. Seamless optical defocus blur onto final canvas (wrap-padded so x=0/W seam stays 100% invisible!)
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const octx = out.getContext('2d');
  octx.filter = 'blur(11px)';
  octx.drawImage(src, -W, 0);
  octx.drawImage(src, 0, 0);
  octx.drawImage(src, W, 0);
  octx.filter = 'none';

  // Calm dark-charcoal contrast corridor directly behind the pale smoke plume (u ≈ 0.15..0.20 -> x ≈ 155..205)
  const guardGrad = octx.createRadialGradient(178, 212, 16, 178, 212, 74);
  guardGrad.addColorStop(0.0, 'rgba(13, 13, 17, 0.56)');
  guardGrad.addColorStop(1.0, 'rgba(13, 13, 17, 0.0)');
  octx.fillStyle = guardGrad;
  octx.fillRect(96, 128, 164, 168);

  const tex = new THREE.CanvasTexture(out);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function supportsHalfFloatLinear(renderer, isSoftwareRenderer = false) {
  if (!THREE.HalfFloatType || !THREE.DataUtils?.toHalfFloat) return false;
  if (renderer?.backend?.isWebGPUBackend) return true;
  const gl = renderer?.backend?.gl ?? renderer?.getContext?.() ?? null;
  if (gl?.getExtension?.('OES_texture_half_float_linear')) return true;
  if (renderer?.capabilities?.isWebGL2) return true;
  if (renderer?.backend?.isWebGLBackend && !isSoftwareRenderer && gl?.getExtension?.('EXT_color_buffer_float')) {
    return true;
  }
  return false;
}

function linearToSrgbByte(linear) {
  const c = clamp(linear, 0, 1);
  const srgb = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return clamp(Math.round(srgb * 255), 0, 255);
}

/**
 * Aligned Procedural HDR Equirectangular Environment Map (256x128) for physical PBR reflections
 * on the satin stoneware ashtray rim and oiled walnut wood grain!
 * Uses HalfFloatType when supported (WebGPU or WebGL2 with half-float linear filtering);
 * falls back cleanly to tone-compressed UnsignedByteType RGBA8 on restricted/software drivers.
 */
function createHdrRoomEnvironment(renderer = null, isSoftwareRenderer = false) {
  if (!THREE.DataTexture) return null;
  const W = 256;
  const H = 128;
  const useHalfFloat = supportsHalfFloatLinear(renderer, isSoftwareRenderer);
  const data = useHalfFloat ? new Uint16Array(W * H * 4) : new Uint8Array(W * H * 4);
  const hf = useHalfFloat ? THREE.DataUtils.toHalfFloat : null;

  for (let y = 0; y < H; y++) {
    const v = y / (H - 1);
    const phi = v * Math.PI;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const theta = (u - 0.5) * Math.PI * 2;
      const dx = sinPhi * Math.cos(theta);
      const dy = cosPhi;
      const dz = sinPhi * Math.sin(theta);

      // Subtle dim cozy interior ambient (warm wood bounce below, cool dark plaster above)
      let r = dy > 0 ? 0.055 + 0.04 * (1 - dy) : 0.045;
      let g = dy > 0 ? 0.052 + 0.03 * (1 - dy) : 0.032;
      let b = dy > 0 ? 0.068 + 0.03 * (1 - dy) : 0.024;

      // Overhead warm desk lamp specular lobe (aligned with SpotLight direction ~(0.45, 0.78, 0.44))
      const dotLamp = Math.max(0, dx * 0.43 + dy * 0.76 + dz * 0.49);
      const lampCore = Math.pow(dotLamp, 18) * 4.4 + Math.pow(dotLamp, 4) * 0.32;
      r += lampCore * 1.00;
      g += lampCore * 0.78;
      b += lampCore * 0.50;

      // Cool twilight window specular lobe on left-rear (~(-0.68, 0.44, -0.58))
      const dotWin = Math.max(0, dx * -0.68 + dy * 0.44 + dz * -0.58);
      const winCore = Math.pow(dotWin, 10) * 1.65 + Math.pow(dotWin, 3) * 0.16;
      r += winCore * 0.45;
      g += winCore * 0.68;
      b += winCore * 1.00;

      // Soft warm secondary right-rear room lamp bounce (~(0.75, 0.25, -0.60))
      const dotBack = Math.max(0, dx * 0.75 + dy * 0.25 + dz * -0.60);
      const backCore = Math.pow(dotBack, 12) * 1.45;
      r += backCore * 1.0;
      g += backCore * 0.64;
      b += backCore * 0.32;

      const idx = (y * W + x) * 4;
      if (useHalfFloat) {
        data[idx] = hf(r);
        data[idx + 1] = hf(g);
        data[idx + 2] = hf(b);
        data[idx + 3] = hf(1.0);
      } else {
        // Reinhard highlight compression preserving ambient accuracy & specular highlights in 8-bit sRGB
        data[idx] = linearToSrgbByte(r / (1 + r * 0.55));
        data[idx + 1] = linearToSrgbByte(g / (1 + g * 0.55));
        data[idx + 2] = linearToSrgbByte(b / (1 + b * 0.55));
        data[idx + 3] = 255;
      }
    }
  }

  const tex = new THREE.DataTexture(
    data,
    W,
    H,
    THREE.RGBAFormat,
    useHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
  );
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = useHalfFloat ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Create the complete cozy dim interior room environment:
 * - Procedural dark walnut beveled wooden tabletop (receiveShadow)
 * - Blurred equirectangular interior room backdrop + aligned HDR IBL reflections
 * - Simulated indoor lighting rig (Hemisphere + sole PCFShadowMap warm desk-lamp SpotLight + cool window rim + gentle paper fill)
 */
export function createRoomEnvironment(scene, renderer, layoutOverrides = {}, options = {}) {
  const isSoftwareRenderer = Boolean(
    options?.isSoftwareRenderer ?? layoutOverrides?.isSoftwareRenderer ?? false,
  );
  const layout = { ...SCENE_LAYOUT, ...layoutOverrides };
  const group = new THREE.Group();
  group.name = 'RoomEnvironmentGroup';

  // 1. Blurred Cozy Dim Room Backdrop + HDR IBL Reflections
  const bgTex = createBlurredRoomBackground();
  const envTex = createHdrRoomEnvironment(renderer, isSoftwareRenderer);
  if (bgTex) {
    scene.background = bgTex;
    scene.backgroundBlurriness = 0.025;
    scene.backgroundIntensity = 1.06;
  } else {
    scene.background = new THREE.Color(0x0d0d10);
  }
  if (envTex) {
    scene.environment = envTex;
    scene.environmentIntensity = 0.56;
  }

  // 2. Dark Smoked Walnut Wooden Tabletop Slab (wide desk horizon stretching cleanly edge-to-edge!)
  const maxAniso =
    renderer?.getMaxAnisotropy?.()
    ?? renderer?.capabilities?.getMaxAnisotropy?.()
    ?? renderer?.backend?.getMaxAnisotropy?.()
    ?? 4;
  const woodSize = isSoftwareRenderer ? 512 : 1024;
  const wood = createWalnutWoodTextures(woodSize, maxAniso);
  const tableW = 92;
  const tableD = 26;
  const tableH = 1.30;

  const tableGeo = new THREE.BoxGeometry(tableW, tableH, tableD, 1, 1, 1);
  const tableMat = new THREE.MeshStandardMaterial({
    color: wood.map ? 0xffffff : 0x382418,
    map: wood.map,
    roughnessMap: wood.roughnessMap,
    bumpMap: wood.bumpMap,
    bumpScale: 0.016,
    roughness: 1.0,
    metalness: 0.01,
  });
  const tabletopMesh = new THREE.Mesh(tableGeo, tableMat);
  tabletopMesh.name = 'WalnutTabletop';
  // Top surface sits at exact layout.tableY (-2.65); back edge at z = -10.5 keeps upper half clear dark room behind smoke!
  tabletopMesh.position.set(0, layout.tableY - tableH * 0.5, 1.5);
  tabletopMesh.receiveShadow = true;
  tabletopMesh.castShadow = false;
  group.add(tabletopMesh);

  // Subtle chamfered darker wood trim lip along front/back edges
  const trimGeo = new THREE.BoxGeometry(tableW + 0.04, 0.14, tableD + 0.04);
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x1b110b,
    roughness: 0.62,
    metalness: 0.04,
  });
  const trimMesh = new THREE.Mesh(trimGeo, trimMat);
  trimMesh.name = 'TableEdgeTrim';
  trimMesh.position.set(0, layout.tableY - 0.10, 1.5);
  trimMesh.receiveShadow = true;
  group.add(trimMesh);

  // 3. Simulated Cozy Room Lighting Rig (1 shadow-casting warm desk-lamp SpotLight + cool window rim + gentle front fill)
  const hemiLight = new THREE.HemisphereLight(0x90a9cc, 0x2a1b12, 0.38);
  hemiLight.name = 'RoomHemisphereLight';
  group.add(hemiLight);

  const deskLamp = new THREE.SpotLight(0xffd7a6, 155, 42, 0.66, 0.72, 1.42);
  deskLamp.name = 'WarmDeskLampSpot';
  deskLamp.position.set(6.5, 11.5, 7.5);
  deskLamp.target.position.set(-1.8, -1.9, 0.0);
  deskLamp.castShadow = true;
  const shadowSize = isSoftwareRenderer ? 512 : 1024;
  deskLamp.shadow.mapSize.set(shadowSize, shadowSize);
  deskLamp.shadow.focus = 0.62;
  deskLamp.shadow.bias = -0.00028;
  deskLamp.shadow.normalBias = 0.024;
  deskLamp.shadow.radius = 3.5;
  deskLamp.shadow.intensity = 0.84;
  group.add(deskLamp);
  group.add(deskLamp.target);

  const windowRim = new THREE.DirectionalLight(0x9cbef0, 0.62);
  windowRim.name = 'CoolWindowRimLight';
  windowRim.position.set(-9, 6.2, -6);
  group.add(windowRim);

  const frontFill = new THREE.DirectionalLight(0xffe8d2, 0.56);
  frontFill.name = 'SoftFrontPaperFill';
  frontFill.position.set(4.5, 3.6, 10.5);
  group.add(frontFill);

  scene.add(group);

  return {
    group,
    tabletopMesh,
    lights: { hemiLight, deskLamp, windowRim, frontFill },
    dispose() {
      group.removeFromParent();
      tableGeo.dispose();
      tableMat.dispose();
      trimGeo.dispose();
      trimMat.dispose();
      wood.map?.dispose?.();
      wood.roughnessMap?.dispose?.();
      wood.bumpMap?.dispose?.();
      bgTex?.dispose?.();
      envTex?.dispose?.();
      scene.background = null;
      scene.environment = null;
    },
  };
}
