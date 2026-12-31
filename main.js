import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import { DragControls } from 'three/addons/controls/DragControls.js';
import { GUI } from 'lil-gui';

import { CIGARETTE, createCigarette, setGlowIntensity } from './cigarette.js?v=gh-pages20';
import { SmokeSystem } from './smoke.js?v=gh-pages20';
import { SparkSystem } from './sparks.js?v=gh-pages20';
import { AshSystem } from './ash.js?v=gh-pages20';
import { IGNITION_STATE, MatchLighterSystem } from './match.js?v=gh-pages21';
import { CigaretteScorchSystem } from './scorch.js?v=gh-pages23';
import { createAshtray, SCENE_LAYOUT } from './ashtray.js?v=gh-pages20';
import { createRoomEnvironment } from './environment.js?v=gh-pages20';
import { createBestRenderer } from './renderer-factory.js?v=gh-pages21';
import { startCanvas2DFallback } from './fallback2d.js?v=gh-pages20';
import { CONFIG } from './config.js';

const STORAGE_KEY = 'smoke-settings-v1';
const DEFAULT_BURN_SPEED = 0.50;

function clampBurnSpeed(val) {
    return typeof val === 'number' && Number.isFinite(val)
        ? Math.round(THREE.MathUtils.clamp(val, 0, 1.5) * 100) / 100
        : DEFAULT_BURN_SPEED;
}

function readHashPreset() {
    try {
        const hash = window.location.hash || '';
        const match = hash.match(/(?:^|[#&])s=([A-Za-z0-9_-]+)/);
        if (!match) return null;
        const b64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
        const json = decodeURIComponent(escape(atob(b64)));
        const parsed = JSON.parse(json);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function encodeHashPreset(obj) {
    const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(obj))))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    return `#s=${b64}`;
}

const SETTINGS_SCHEMA = {
    glowIntensity: { min: 0, max: 5, integer: false },
    oxygenLevel: { min: 0, max: 2, integer: false },
    smokeDensityMin: { min: 0, max: 2000, integer: true },
    smokeDensityMax: { min: 0, max: 2000, integer: true },
    smokeRadiusMin: { min: 0.05, max: 2.00, integer: false },
    smokeRadiusMax: { min: 0.05, max: 2.00, integer: false },
    smokeOpacityMin: { min: 0.05, max: 2.00, integer: false },
    smokeOpacityMax: { min: 0.05, max: 2.00, integer: false },
    smokeSpacingMin: { min: 0, max: 0.60, integer: false },
    smokeSpacingMax: { min: 0, max: 0.60, integer: false },
    windStrength: { min: 0, max: 2, integer: false },
    windChangeMin: { min: 1, max: 30, integer: false },
    windChangeMax: { min: 1, max: 30, integer: false },
    windDirectionDeg: { min: 0, max: 360, integer: false },
    windSpreadDeg: { min: 0, max: 180, integer: false },
};

const RANGE_PAIRS = [
    ['smokeDensityMin', 'smokeDensityMax'],
    ['smokeRadiusMin', 'smokeRadiusMax'],
    ['smokeOpacityMin', 'smokeOpacityMax'],
    ['smokeSpacingMin', 'smokeSpacingMax'],
    ['windChangeMin', 'windChangeMax'],
];

function normalizeSettings(raw, fallback) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const out = {
        enableMovement: typeof src.enableMovement === 'boolean'
            ? src.enableMovement
            : Boolean(fallback.enableMovement),
    };
    for (const [key, spec] of Object.entries(SETTINGS_SCHEMA)) {
        const candidate = typeof src[key] === 'number' && Number.isFinite(src[key])
            ? src[key]
            : fallback[key];
        const clamped = THREE.MathUtils.clamp(Number(candidate) || 0, spec.min, spec.max);
        out[key] = spec.integer ? Math.round(clamped) : Math.round(clamped * 10000) / 10000;
    }
    for (const [minKey, maxKey] of RANGE_PAIRS) {
        if (out[minKey] > out[maxKey]) {
            const tmp = out[minKey];
            out[minKey] = out[maxKey];
            out[maxKey] = tmp;
        }
    }
    if (out.windDirectionDeg >= 360) out.windDirectionDeg = 0;
    return out;
}

let repoDefaultSettings = normalizeSettings(CONFIG, CONFIG);
let initialBurnSpeed = DEFAULT_BURN_SPEED;

async function loadSavedSettings() {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    let loaded = null;
    try {
        const response = await fetch('./smoke-settings.json', {
            cache: 'no-store',
            signal: controller.signal,
        });
        if (response.ok) {
            const data = await response.json();
            loaded = normalizeSettings(data, CONFIG);
            repoDefaultSettings = { ...loaded };
            Object.assign(CONFIG, loaded, { smokeDensity: loaded.smokeDensityMax });
        }
    } catch (error) {
        console.warn('Không tải được smoke-settings.json, dùng CONFIG mặc định:', error);
    } finally {
        clearTimeout(timeoutId);
    }
    try {
        const localRaw = window.localStorage?.getItem(STORAGE_KEY);
        if (localRaw) {
            const parsed = JSON.parse(localRaw);
            const localNorm = normalizeSettings(parsed, CONFIG);
            Object.assign(CONFIG, localNorm, { smokeDensity: localNorm.smokeDensityMax });
            if (typeof parsed?.burnSpeed === 'number') {
                initialBurnSpeed = clampBurnSpeed(parsed.burnSpeed);
            }
            loaded = localNorm;
        }
    } catch (error) {
        console.warn('Không đọc được cài đặt từ localStorage:', error);
    }
    // URL hash preset (#s=...) overrides localStorage so shared preset links open with exact settings!
    const hashPreset = readHashPreset();
    if (hashPreset) {
        const hashNorm = normalizeSettings(hashPreset, CONFIG);
        Object.assign(CONFIG, hashNorm, { smokeDensity: hashNorm.smokeDensityMax });
        if (typeof hashPreset.burnSpeed === 'number') {
            initialBurnSpeed = clampBurnSpeed(hashPreset.burnSpeed);
        }
        loaded = hashNorm;
    }
    return loaded;
}

await loadSavedSettings();

const API_LABELS = { webgpu: 'WebGPU', webgl2: 'WebGL2', canvas2d: 'Canvas 2D' };
const API_CHOICES = { Auto: 'auto', WebGPU: 'webgpu', WebGL2: 'webgl2', 'Canvas 2D': '2d' };

function reloadWithApi(apiKey) {
    const url = new URL(window.location.href);
    if (apiKey === 'auto') url.searchParams.delete('api');
    else url.searchParams.set('api', apiKey);
    window.location.href = url.toString();
}

function addGraphicsFolder(guiInstance, info) {
    const gfxFolder = guiInstance.addFolder('Đồ hoạ');
    const gfxState = {
        api: API_LABELS[info.api] || info.api,
        gpu: info.adapterName || 'Không xác định',
        selectApi: info.requestedApi || 'auto',
    };
    gfxFolder.add(gfxState, 'api').name('API').disable();
    gfxFolder.add(gfxState, 'gpu').name('GPU').disable();
    gfxFolder.add(gfxState, 'selectApi', API_CHOICES)
        .name('Chọn API')
        .onChange(val => reloadWithApi(val));
    gfxFolder.close();
    return gfxFolder;
}

// KHỞI TẠO SCENE, CAMERA, RENDERER (WebGPU -> WebGL2 -> Canvas 2D Fallback)
const container = document.getElementById('canvas-container');

const gpuStatusBanner = document.createElement('div');
gpuStatusBanner.id = 'gpu-status-banner';
gpuStatusBanner.setAttribute('role', 'status');
gpuStatusBanner.hidden = true;
const gpuStatusText = document.createElement('span');
gpuStatusText.textContent = 'Đang khôi phục GPU...';
const gpuFallbackWebGlBtn = document.createElement('button');
gpuFallbackWebGlBtn.type = 'button';
gpuFallbackWebGlBtn.className = 'gpu-recovery-btn';
gpuFallbackWebGlBtn.textContent = 'Dùng WebGL2';
gpuFallbackWebGlBtn.hidden = true;
gpuFallbackWebGlBtn.addEventListener('click', () => reloadWithApi('webgl2'));
const gpuFallback2dBtn = document.createElement('button');
gpuFallback2dBtn.type = 'button';
gpuFallback2dBtn.className = 'gpu-recovery-btn';
gpuFallback2dBtn.textContent = 'Dùng Canvas 2D';
gpuFallback2dBtn.hidden = true;
gpuFallback2dBtn.addEventListener('click', () => reloadWithApi('2d'));
gpuStatusBanner.append(gpuStatusText, gpuFallbackWebGlBtn, gpuFallback2dBtn);
document.body.appendChild(gpuStatusBanner);

let isContextLost = false;
let renderInfo = null;
const onContextLost = () => {
    isContextLost = true;
    const isWebGpu = renderInfo?.api === 'webgpu';
    gpuStatusText.textContent = isWebGpu
        ? 'Mất kết nối thiết bị WebGPU — chọn chế độ dự phòng:'
        : 'Đang khôi phục GPU...';
    gpuFallbackWebGlBtn.hidden = !isWebGpu;
    gpuFallback2dBtn.hidden = false;
    gpuStatusBanner.hidden = false;
};
const onContextRestored = () => {
    isContextLost = false;
    gpuStatusBanner.hidden = true;
};

renderInfo = await createBestRenderer({
    container,
    onContextLost,
    onContextRestored,
});

if (renderInfo.api === 'canvas2d') {
    const params2d = normalizeSettings(CONFIG, CONFIG);
    const burnState2d = { burnSpeed: initialBurnSpeed };
    const fallbackSession = startCanvas2DFallback({
        container,
        params: params2d,
        burnState: burnState2d,
    });
    const gui2d = new GUI({ title: 'ĐIỀU KHIỂN MÔ PHỎNG' });
    const cig2d = gui2d.addFolder('Điếu thuốc');
    cig2d.add(burnState2d, 'burnSpeed', 0, 1.5, 0.01).name('Tốc độ cháy');
    cig2d.add(params2d, 'oxygenLevel', 0, 2, 0.05).name('Mức Oxy (O₂)');
    cig2d.add({
        reset: () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR' })),
    }, 'reset').name('Châm điếu mới');
    const wind2d = gui2d.addFolder('Gió');
    wind2d.add(params2d, 'windStrength', 0, 2, 0.05).name('Sức gió');
    wind2d.add(params2d, 'windDirectionDeg', 0, 360, 5).name('Hướng thổi (°)');
    addGraphicsFolder(gui2d, renderInfo);

    window.addEventListener('pagehide', event => {
        if (event.persisted) return;
        fallbackSession.dispose();
        renderInfo.cleanup?.();
        gpuStatusBanner.remove();
        gui2d.destroy();
    });
} else {
const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(
    60,
    window.innerWidth / window.innerHeight,
    0.04,
    1000
);
camera.position.set(8.2, 4.6, 13.8);

const renderer = renderInfo.renderer;
const maxPixelRatio = renderInfo.isSoftware ? 1.0 : Math.min(window.devicePixelRatio || 1, 1.5);
let currentPixelRatio = maxPixelRatio;
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(currentPixelRatio);
if (renderer.shadowMap) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
}
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
container.appendChild(renderer.domElement);

// MÔI TRƯỜNG GIAN PHÒNG BLUR, MẶT BÀN GỖ ÓC CHÓ, ÁNH SÁNG ĐÈN BÀN & GẠT TÀN GỐM ĐÁ
const roomEnv = createRoomEnvironment(scene, renderer, SCENE_LAYOUT, {
    isSoftwareRenderer: renderInfo.isSoftware,
});
const ashtray = createAshtray(scene, SCENE_LAYOUT);

const ashSparkLight = new THREE.PointLight(0xff7220, 0, 6.2, 1.8);
scene.add(ashSparkLight);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.05;
controls.enablePan = true;
controls.target.set(-1.5, -0.35, 0);
controls.maxPolarAngle = Math.PI * 0.485;
controls.minDistance = 1.15;
controls.maxDistance = 30.0;
controls.update();

// THÊM ĐỐI TƯỢNG TỪ TV1 VÀ TV2
const cigaretteGroup = createCigarette();
scene.add(cigaretteGroup);
const scorchSystem = new CigaretteScorchSystem({ length: CIGARETTE.totalLength, radius: 0.58 });
scorchSystem.attachToCigarette(cigaretteGroup);
scorchSystem.syncCigaretteTextures(cigaretteGroup);

let cigShadowsApplied = false;
function syncCigaretteShadowsAndEmber() {
    let foundGlbMesh = false;
    scorchSystem.attachToCigarette(cigaretteGroup);
    scorchSystem.syncCigaretteTextures(cigaretteGroup);
    cigaretteGroup.traverse(obj => {
        if (obj.isMesh) {
            obj.castShadow = true;
            obj.receiveShadow = false;
            if (obj.parent !== cigaretteGroup) foundGlbMesh = true;
        } else if (obj.isPointLight) {
            obj.distance = 6.8;
            obj.decay = 1.6;
        }
    });
    if (foundGlbMesh) cigShadowsApplied = true;
}
syncCigaretteShadowsAndEmber();

// Giữ nguyên cigarette.js của TV1: AshSystem làm nguồn rụng tàn duy nhất tránh rụng trùng.
cigaretteGroup.onAshFall = null;
const tipGroup = cigaretteGroup.getObjectByName('TipGroup');
let emberEmitter = cigaretteGroup.getObjectByName('EmberCap');
if (!emberEmitter) {
    // Align local +Y outward normal with cigarette +X axis on TV1's TipGroup for SparkSystem's CircleEmitter.
    emberEmitter = new THREE.Object3D();
    emberEmitter.name = 'EmberTipAnchor';
    emberEmitter.rotation.z = -Math.PI / 2;
    (tipGroup ?? cigaretteGroup).add(emberEmitter);
}
const smokeSystem = new SmokeSystem(scene);
const sparkSystem = new SparkSystem(scene, emberEmitter, {
    radius: 0.44,
    ashSpan: true,
});
const matchSystem = new MatchLighterSystem(scene);
if (renderInfo.isSoftware) {
    matchSystem.setQualityTier?.('software');
}
// Smoothly ease ash-tip trimming over ~150ms in main.js so the tip peels back cleanly instead of popping in 1 frame.
let trimAnim = null;
const ashSystem = new AshSystem(scene, tipGroup ?? cigaretteGroup, {
    ashRadius: CIGARETTE.radius * 0.9 * 0.96,
    onAshSpark: (pos, count, vel) => {
        sparkSystem.spawnFromAsh(pos, count, vel);
    },
    onAshDrop: ({ stub }) => {
        if (typeof cigaretteGroup.trimAsh !== 'function') return;
        // Clean 1:1 fracture handoff: immediately cleave cigarette ash at the exact seam where AshSystem's hinging tip begins!
        trimAnim = null;
        cigaretteGroup.trimAsh(stub);
    },
});
smokeSystem.attachAshSystem(ashSystem);
ashSystem.setAshtrayCollider(ashtray.collider);
const emitterPos = new THREE.Vector3();
const physTipPos = new THREE.Vector3();
const smokeEmitterPos = new THREE.Vector3();
const windVector = new THREE.Vector3();
const colliderA = new THREE.Vector3();
const colliderB = new THREE.Vector3();
const sparkLightPos = new THREE.Vector3();
const flameDirLocal = new THREE.Vector3();
const invCigQuat = new THREE.Quaternion();
const cigFullA = new THREE.Vector3();
const cigFullB = new THREE.Vector3();
const cigFullCapsule = { a: cigFullA, b: cigFullB, radius: 0.585 };
const ashPlugMesh = cigaretteGroup.children.find(c => c?.isMesh) ?? null;

function syncCigFullCapsule() {
    const frontX = matchSystem.getSnapshot().isLit
        ? Math.min(0, tipGroup ? tipGroup.position.x : -0.22)
        : 0.0;
    cigFullA.set(Math.max(-CIGARETTE.totalLength + 0.58, frontX), 0, 0).applyMatrix4(cigaretteGroup.matrixWorld);
    cigFullB.set(-CIGARETTE.totalLength, 0, 0).applyMatrix4(cigaretteGroup.matrixWorld);
}

// 2. KÉO DI CHUYỂN QUE DIÊM CHÁY SẴN TRONG KHÔNG GIAN 3D (ƯU TIÊN TRƯỚC DRAG/ORBIT)
let isDragging = false;
let isDraggingMatch = false;
let isHoveringMatch = false;
let matchDragPointerId = null;
let hoverDirty = false;
let pendingHoverClientX = 0;
let pendingHoverClientY = 0;
const matchRaycaster = new THREE.Raycaster();
const matchPointerNdc = new THREE.Vector2();
const matchDragPlane = new THREE.Plane();
const matchDragHit = new THREE.Vector3();
const matchDragProjected = new THREE.Vector3();
const matchDragOffset = new THREE.Vector3();
const matchCamNormal = new THREE.Vector3();
const cigAxisWorld = new THREE.Vector3();

function updateMatchDragPlane() {
    camera.getWorldDirection(matchCamNormal);
    cigAxisWorld.set(1, 0, 0).transformDirection(cigaretteGroup.matrixWorld);
    const axisDot = matchCamNormal.dot(cigAxisWorld);
    if (Math.abs(axisDot) < 0.92) {
        matchCamNormal.addScaledVector(cigAxisWorld, -axisDot).normalize();
    }
    matchDragPlane.setFromNormalAndCoplanarPoint(matchCamNormal, physTipPos);
}

function updateMatchPointerNdc(event) {
    const rect = renderer.domElement.getBoundingClientRect();
    matchPointerNdc.x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    matchPointerNdc.y = -((event.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
}

function endMatchDrag() {
    if (!isDraggingMatch) return;
    isDraggingMatch = false;
    matchDragPointerId = null;
    matchSystem.setDragging(false);
    controls.enabled = true;
    dragControls.enabled = true;
    document.body.style.cursor = isHoveringMatch ? 'grab' : 'auto';
}

const onMatchPointerDown = (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    if (!matchSystem.group.visible) return;
    updateMatchPointerNdc(event);
    matchRaycaster.setFromCamera(matchPointerNdc, camera);
    const hits = matchRaycaster.intersectObjects(matchSystem.dragTargets, false);
    if (hits.length === 0) return;

    event.stopImmediatePropagation();
    event.preventDefault();
    isDraggingMatch = true;
    matchDragPointerId = event.pointerId;

    // Drag along plane containing cigarette world X-axis so 3/4 default view glides along entire barrel (tip -> paper -> filter)!
    cigaretteGroup.updateMatrixWorld();
    cigaretteGroup.getPhysicalTipWorldPosition?.(physTipPos);
    syncCigFullCapsule();
    updateMatchDragPlane();
    if (matchRaycaster.ray.intersectPlane(matchDragPlane, matchDragHit)) {
        matchDragPlane.projectPoint(matchSystem.group.position, matchDragProjected);
        matchDragOffset.copy(matchDragProjected).sub(matchDragHit);
    } else {
        matchDragOffset.set(0, 0, 0);
    }

    matchSystem.setDragging(true);
    controls.enabled = false;
    dragControls.enabled = false;
    document.body.style.cursor = 'grabbing';
};

const onMatchPointerMove = (event) => {
    if (isDraggingMatch) {
        if (matchDragPointerId !== null && event.pointerId !== matchDragPointerId) return;
        updateMatchPointerNdc(event);
        matchRaycaster.setFromCamera(matchPointerNdc, camera);
        updateMatchDragPlane();
        if (matchRaycaster.ray.intersectPlane(matchDragPlane, matchDragHit)) {
            matchDragHit.add(matchDragOffset);
            matchDragHit.y = Math.max(SCENE_LAYOUT.rimY + 0.05, matchDragHit.y);
            matchSystem.setWorldPosition(matchDragHit, cigFullCapsule);
        }
        return;
    }
    if (isDragging || !matchSystem.group.visible) {
        if (isHoveringMatch) {
            isHoveringMatch = false;
            if (!isDragging) document.body.style.cursor = 'auto';
        }
        hoverDirty = false;
        return;
    }
    // Defer hover raycast to once per rAF frame instead of running at raw 120-240Hz mouse polling!
    pendingHoverClientX = event.clientX;
    pendingHoverClientY = event.clientY;
    hoverDirty = true;
};

function flushMatchHoverRaycast() {
    if (!hoverDirty || isDraggingMatch || isDragging) return;
    hoverDirty = false;
    if (!matchSystem.group.visible) {
        if (isHoveringMatch) {
            isHoveringMatch = false;
            document.body.style.cursor = 'auto';
        }
        return;
    }
    const rect = renderer.domElement.getBoundingClientRect();
    matchPointerNdc.x = ((pendingHoverClientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    matchPointerNdc.y = -((pendingHoverClientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    matchRaycaster.setFromCamera(matchPointerNdc, camera);
    const hit = matchRaycaster.intersectObjects(matchSystem.dragTargets, false).length > 0;
    if (hit !== isHoveringMatch) {
        isHoveringMatch = hit;
        document.body.style.cursor = hit ? 'grab' : 'auto';
    }
}

const onMatchPointerUp = (event) => {
    if (!isDraggingMatch) return;
    if (matchDragPointerId !== null && event.pointerId !== matchDragPointerId) return;
    endMatchDrag();
};

renderer.domElement.addEventListener('pointerdown', onMatchPointerDown, { capture: true });
window.addEventListener('pointermove', onMatchPointerMove);
window.addEventListener('pointerup', onMatchPointerUp);
window.addEventListener('pointercancel', onMatchPointerUp);

// 3. CẤU HÌNH KÉO THẢ CHUỘT (DRAG CONTROLS) CHO ĐIẾU THUỐC
const dragControls = new DragControls([cigaretteGroup], camera, renderer.domElement);
dragControls.transformGroup = true;

dragControls.addEventListener('dragstart', () => {
    isDragging = true;
    controls.enabled = false;
    document.body.style.cursor = 'grabbing';
});

dragControls.addEventListener('drag', () => {
    cigaretteGroup.position.y = Math.max(-0.02, cigaretteGroup.position.y);
});

dragControls.addEventListener('dragend', () => {
    isDragging = false;
    controls.enabled = true;
    document.body.style.cursor = 'auto';
});

dragControls.addEventListener('hoveron', () => {
    if (!isDragging && !isDraggingMatch) document.body.style.cursor = 'grab';
});
dragControls.addEventListener('hoveroff', () => {
    if (!isDragging && !isDraggingMatch && !isHoveringMatch) document.body.style.cursor = 'auto';
});

// THIẾT LẬP BẢNG ĐIỀU KHIỂN UI (LIL-GUI)
const gui = new GUI({ title: 'ĐIỀU KHIỂN MÔ PHỎNG' });

const params = normalizeSettings(CONFIG, CONFIG);

function syncGlow(ignitionScale = matchSystem.getSnapshot().ignitionProgress) {
    const effectiveGlow = THREE.MathUtils.clamp(
        params.glowIntensity * smokeSystem.getHeatFactor() * ignitionScale,
        0,
        3,
    );
    setGlowIntensity(cigaretteGroup, effectiveGlow);
}

syncGlow();

function refreshGui() {
    gui.controllersRecursive().forEach(c => c.updateDisplay());
}

function applySettings(values) {
    const canonical = normalizeSettings(values, CONFIG);
    Object.assign(CONFIG, canonical, { smokeDensity: canonical.smokeDensityMax });
    Object.assign(params, canonical);
    smokeSystem.setOxygenLevel(canonical.oxygenLevel);
    smokeSystem.setWindDirectionRange(canonical.windDirectionDeg, canonical.windSpreadDeg);
    smokeSystem.setWindChangeTiming(canonical.windChangeMin, canonical.windChangeMax);
    smokeSystem.setWindStrength(canonical.windStrength);
    smokeSystem.setSmokeRadiusRange(canonical.smokeRadiusMin, canonical.smokeRadiusMax);
    smokeSystem.setSmokeOpacityRange(canonical.smokeOpacityMin, canonical.smokeOpacityMax);
    smokeSystem.setSmokeSpacingRange(canonical.smokeSpacingMin, canonical.smokeSpacingMax);
    smokeSystem.setSmokeDensityRange(canonical.smokeDensityMin, canonical.smokeDensityMax);
    syncGlow();
    refreshGui();
    return canonical;
}

function addRangeRow(folder, label, obj, minKey, maxKey, lo, hi, step, onChange) {
    const row = document.createElement('div');
    row.className = 'range-row';
    const nameEl = document.createElement('div');
    nameEl.className = 'name';
    nameEl.textContent = label;
    nameEl.title = label;
    const pair = document.createElement('div');
    pair.className = 'range-pair';
    row.append(nameEl, pair);
    folder.$children.appendChild(row);

    const minCtrl = folder.add(obj, minKey, lo, hi, step).name('Min').onChange(onChange);
    const maxCtrl = folder.add(obj, maxKey, lo, hi, step).name('Max').onChange(onChange);
    pair.append(minCtrl.domElement, maxCtrl.domElement);
    return [minCtrl, maxCtrl];
}

const burnState = { burnSpeed: initialBurnSpeed };
let wasLit = false;

const cigFolder = gui.addFolder('Điếu thuốc');
cigFolder.add(params, 'glowIntensity', 0, 5, 0.1)
   .name('Độ sáng Than')
   .onChange(() => syncGlow());
cigFolder.add(burnState, 'burnSpeed', 0, 1.5, 0.01)
   .name('Tốc độ cháy')
   .onChange(val => {
       if (!matchSystem.getSnapshot().isLit) return;
       cigaretteGroup.setBurnSpeed?.(val);
       ashSystem.setBurnSpeed(val);
   });
cigFolder.add(params, 'oxygenLevel', 0, 2, 0.05)
   .name('Mức Oxy (O₂)')
   .onChange(val => {
       smokeSystem.setOxygenLevel(val);
       syncGlow();
   });
cigFolder.add(params, 'enableMovement').name('Thuốc đung đưa');
let flickCtrl = null;
const cigActions = {
    flickAsh: () => {
        if (!matchSystem.getSnapshot().isLit) return;
        smokeSystem.triggerAshFall({ source: 'manual' });
    },
    resetCigarette: () => {
        endMatchDrag();
        trimAnim = null;
        wasLit = false;
        matchSystem.reset();
        cigaretteGroup.resetCigarette?.();
        cigaretteGroup.setLiveBurn?.(false);
        cigaretteGroup.setBurnSpeed?.(0);
        cigaretteGroup.setIgnitionState?.(0, 0, 0);
        scorchSystem.reset();
        smokeSystem.setIgnitionLevel(0);
        smokeSystem.reset();
        smokeSystem.clearActiveParticles();
        sparkSystem.reset(0);
        ashSystem.reset({ keepSettled: true });
        ashSystem.setBurnSpeed(0);
        flickCtrl?.disable();
        syncGlow(0);
        updateIgniteHud(matchSystem.getSnapshot());
    },
    emptyAshtray: () => {
        ashSystem.clearSettledAsh();
    },
};
flickCtrl = cigFolder.add(cigActions, 'flickAsh').name('Gạt tàn');
flickCtrl.disable();
cigFolder.add(cigActions, 'resetCigarette').name('Châm điếu mới');
cigFolder.add(cigActions, 'emptyAshtray').name('Dọn gạt tàn');

// DRAG-MATCH / HOLD-SPACE FLOATING HUD
const igniteHud = document.createElement('div');
igniteHud.className = 'ignite-hud';
igniteHud.innerHTML = `
    <div class="ignite-status-row">
        <span class="ignite-dot" aria-hidden="true"></span>
        <span class="ignite-status">Chưa châm — Kéo que diêm vào đầu thuốc</span>
    </div>
    <button type="button" class="ignite-btn" aria-label="Giữ để tự đưa que diêm châm thuốc">
        <span class="ignite-scorch-bar" aria-hidden="true"></span>
        <span class="ignite-fill" aria-hidden="true"></span>
        <span class="ignite-btn-label">Kéo diêm hoặc giữ <kbd>Space</kbd></span>
    </button>
`;
document.body.appendChild(igniteHud);

const igniteBtn = igniteHud.querySelector('.ignite-btn');
const igniteStatusEl = igniteHud.querySelector('.ignite-status');
const igniteFillEl = igniteHud.querySelector('.ignite-fill');
const igniteScorchEl = igniteHud.querySelector('.ignite-scorch-bar');
let lastHudStateKey = '';
let lastFillPct = -1;
let lastScorchPct = -1;

function setHoldLighting(active) {
    matchSystem.setHolding(active);
    const holding = matchSystem.isHolding;
    igniteBtn.classList.toggle('is-holding', holding);
}

function updateIgniteHud(snap) {
    const stateKey = `${snap.state}:${snap.isHolding ? 1 : 0}:${snap.isDragging ? 1 : 0}:${snap.isContacting ? 1 : 0}`;
    if (stateKey !== lastHudStateKey) {
        lastHudStateKey = stateKey;
        igniteHud.dataset.state = snap.state;
        igniteBtn.classList.toggle('is-holding', snap.isHolding || snap.isContacting);
        igniteBtn.disabled = snap.isLit;
        if (snap.state === IGNITION_STATE.LIT) {
            igniteStatusEl.textContent = 'Đang cháy';
        } else if (snap.state === IGNITION_STATE.IGNITING) {
            igniteStatusEl.textContent = 'Đang bén lửa...';
        } else if (snap.state === IGNITION_STATE.SCORCHING) {
            igniteStatusEl.textContent = snap.isContacting ? 'Đang làm xém...' : 'Đã xém đầu';
        } else {
            igniteStatusEl.textContent = snap.isDragging
                ? 'Đưa ngọn lửa sát đầu thuốc...'
                : 'Chưa châm — Kéo que diêm vào đầu thuốc';
        }
    }
    const fillPct = Math.round(snap.ignitionProgress * 100);
    if (fillPct !== lastFillPct) {
        lastFillPct = fillPct;
        igniteFillEl.style.width = `${fillPct}%`;
    }
    const scorchPct = Math.round(snap.scorchProgress * 100);
    if (scorchPct !== lastScorchPct) {
        lastScorchPct = scorchPct;
        igniteScorchEl.style.width = `${scorchPct}%`;
    }
}

const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    igniteBtn.setPointerCapture?.(e.pointerId);
    setHoldLighting(true);
};
const onPointerRelease = () => setHoldLighting(false);
const onKeyDown = (e) => {
    if (e.code !== 'Space' || e.repeat) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    e.preventDefault();
    setHoldLighting(true);
};
const onKeyUp = (e) => {
    if (e.code !== 'Space') return;
    setHoldLighting(false);
};
const onWindowBlur = () => {
    setHoldLighting(false);
    endMatchDrag();
};
const onVisibilityChange = () => {
    if (document.hidden) {
        setHoldLighting(false);
        endMatchDrag();
    }
};

igniteBtn.addEventListener('pointerdown', onPointerDown);
igniteBtn.addEventListener('pointerup', onPointerRelease);
igniteBtn.addEventListener('pointercancel', onPointerRelease);
igniteBtn.addEventListener('lostpointercapture', onPointerRelease);
window.addEventListener('keydown', onKeyDown);
window.addEventListener('keyup', onKeyUp);
window.addEventListener('blur', onWindowBlur);
document.addEventListener('visibilitychange', onVisibilityChange);

const smokeFolder = gui.addFolder('Hệ thống Khói');
const updateDensityRange = () => smokeSystem.setSmokeDensityRange(params.smokeDensityMin, params.smokeDensityMax);
addRangeRow(smokeFolder, 'Mật độ', params, 'smokeDensityMin', 'smokeDensityMax', 0, 2000, 10, updateDensityRange);

const updateRadiusRange = () => smokeSystem.setSmokeRadiusRange(params.smokeRadiusMin, params.smokeRadiusMax);
addRangeRow(smokeFolder, 'Bán kính', params, 'smokeRadiusMin', 'smokeRadiusMax', 0.05, 2.00, 0.01, updateRadiusRange);

const updateOpacityRange = () => smokeSystem.setSmokeOpacityRange(params.smokeOpacityMin, params.smokeOpacityMax);
addRangeRow(smokeFolder, 'Độ mờ', params, 'smokeOpacityMin', 'smokeOpacityMax', 0.05, 2.00, 0.05, updateOpacityRange);

const updateSpacingRange = () => smokeSystem.setSmokeSpacingRange(params.smokeSpacingMin, params.smokeSpacingMax);
addRangeRow(smokeFolder, 'Khoảng cách', params, 'smokeSpacingMin', 'smokeSpacingMax', 0, 0.60, 0.01, updateSpacingRange);

const windFolder = gui.addFolder('Gió');
windFolder.add(params, 'windStrength', 0, 2, 0.05)
   .name('Sức gió')
   .onChange(val => smokeSystem.setWindStrength(val));
const updateWindDir = () => {
    if (params.windDirectionDeg >= 360) params.windDirectionDeg = 0;
    smokeSystem.setWindDirectionRange(params.windDirectionDeg, params.windSpreadDeg);
};
const windDirCtrl = windFolder.add(params, 'windDirectionDeg', 0, 360, 5)
   .name('Hướng thổi (°)')
   .onChange(updateWindDir);
windDirCtrl.domElement.title = 'Hướng gió thổi TỚI (world XZ): 0°=+X (ra xa than), 90°=+Z, 180°=-X (vào mặt than), 270°=-Z';
const windSpreadCtrl = windFolder.add(params, 'windSpreadDeg', 0, 180, 5)
   .name('Độ lệch (°)')
   .onChange(updateWindDir);
windSpreadCtrl.domElement.title = '0° = hướng cố định, 15-45° = hướng chủ đạo, 180° = ngẫu nhiên toàn vòng 360°';
const updateWindTiming = () => smokeSystem.setWindChangeTiming(params.windChangeMin, params.windChangeMax);
addRangeRow(windFolder, 'Đổi hướng (s)', params, 'windChangeMin', 'windChangeMax', 1, 30, 0.5, updateWindTiming);

function downloadSettingsJson(snapshot) {
    const blob = new Blob([JSON.stringify(snapshot, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'smoke-settings.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let isSaving = false;
let resetLabelTimer = null;
let copyLabelTimer = null;
let autoSaveTimer = null;
let saveController = null;
let copyLinkController = null;

function persistLocalSettings(immediate = false) {
    const writeNow = () => {
        autoSaveTimer = null;
        try {
            const payload = {
                ...normalizeSettings(params, repoDefaultSettings),
                burnSpeed: clampBurnSpeed(burnState.burnSpeed),
            };
            window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(payload));
        } catch {
            // Ignore private-mode storage restrictions.
        }
    };
    if (immediate) {
        clearTimeout(autoSaveTimer);
        writeNow();
        return;
    }
    clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(writeNow, 120);
}

const presetActions = {
    async saveJson() {
        if (isSaving || !saveController) return;
        isSaving = true;
        clearTimeout(resetLabelTimer);
        saveController.disable(true);
        saveController.name('Đang lưu...');
        const canonical = applySettings(params);
        persistLocalSettings(true);
        const isStaticPages = /(^|\.)github\.io$/i.test(window.location.hostname);
        if (isStaticPages) {
            downloadSettingsJson(canonical);
            saveController.name('Đã lưu trình duyệt + tải JSON ↓');
            resetLabelTimer = setTimeout(() => saveController.name('Lưu JSON'), 2500);
            isSaving = false;
            saveController.disable(false);
            return;
        }
        try {
            const res = await fetch('./api/save-settings', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(canonical, null, 2),
            });
            if (res.ok) {
                saveController.name('Đã lưu smoke-settings.json ✓');
                resetLabelTimer = setTimeout(() => saveController.name('Lưu JSON'), 2000);
                return;
            }
            if (res.status === 404 || res.status === 405 || res.status === 501) {
                downloadSettingsJson(canonical);
                saveController.name('Đã lưu trình duyệt + tải JSON ↓');
                resetLabelTimer = setTimeout(() => saveController.name('Lưu JSON'), 2500);
                return;
            }
            const detail = await res.text().catch(() => '');
            console.error('Lỗi lưu smoke-settings.json:', res.status, detail);
            saveController.name('Lỗi lưu JSON!');
            resetLabelTimer = setTimeout(() => saveController.name('Lưu JSON'), 2500);
        } catch (error) {
            console.warn('Static host (không có backend), lưu localStorage & tải file JSON:', error);
            downloadSettingsJson(canonical);
            saveController.name('Đã lưu trình duyệt + tải JSON ↓');
            resetLabelTimer = setTimeout(() => saveController.name('Lưu JSON'), 2500);
        } finally {
            isSaving = false;
            saveController.disable(false);
        }
    },
    async copyPresetLink() {
        if (!copyLinkController) return;
        clearTimeout(copyLabelTimer);
        const payload = {
            ...applySettings(params),
            burnSpeed: clampBurnSpeed(burnState.burnSpeed),
        };
        persistLocalSettings(true);
        const hash = encodeHashPreset(payload);
        const baseUrl = window.location.href.split('#')[0];
        const shareUrl = `${baseUrl}${hash}`;
        try {
            window.history?.replaceState(null, '', shareUrl);
        } catch {
            // Ignore history restrictions.
        }
        try {
            await navigator.clipboard?.writeText(shareUrl);
            copyLinkController.name('Đã copy link cấu hình ✓');
        } catch {
            copyLinkController.name('Đã gắn cấu hình vào URL ✓');
        }
        copyLabelTimer = setTimeout(() => copyLinkController.name('Copy link cấu hình'), 2400);
    },
    resetDefaults() {
        clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
        try {
            window.localStorage?.removeItem(STORAGE_KEY);
        } catch {
            // Ignore private-mode storage restrictions.
        }
        if (window.location.hash.includes('s=')) {
            try {
                window.history?.replaceState(null, '', window.location.href.split('#')[0]);
            } catch {
                // Ignore history restrictions.
            }
        }
        burnState.burnSpeed = DEFAULT_BURN_SPEED;
        if (matchSystem.getSnapshot().isLit) {
            cigaretteGroup.setBurnSpeed?.(burnState.burnSpeed);
            ashSystem.setBurnSpeed(burnState.burnSpeed);
        }
        applySettings(repoDefaultSettings);
    },
};
saveController = gui.add(presetActions, 'saveJson').name('Lưu JSON');
copyLinkController = gui.add(presetActions, 'copyPresetLink').name('Copy link cấu hình');
gui.add(presetActions, 'resetDefaults').name('Khôi phục mặc định');
addGraphicsFolder(gui, renderInfo);

// Tự động lưu mọi thay đổi thanh trượt/checkbox vào localStorage (bỏ qua các nút hành động).
gui.onChange((ev) => {
    if (ev.object === params || ev.object === burnState) {
        persistLocalSettings(false);
    }
});
applySettings(params);

// Khởi động ở trạng thái CHƯA CHÂM (UNLIT): điếu thuốc nguyên vẹn, không khói/tia lửa/tro cháy
cigaretteGroup.setLiveBurn?.(false);
cigaretteGroup.setBurnSpeed?.(0);
cigaretteGroup.setIgnitionState?.(0, 0, 0);
smokeSystem.setIgnitionLevel(0);
smokeSystem.clearActiveParticles();
sparkSystem.setHeatFactor(0);
ashSystem.setBurnSpeed(0);
syncGlow(0);
updateIgniteHud(matchSystem.getSnapshot());

// Pre-compile ALL scene shaders asynchronously (WebGPURenderer + TSL) at boot
// so first smoke emission, first spark burst, first Gạt tàn & first ashtray deposit have ZERO shader-compile freeze frames!
const prevSmokeVis = smokeSystem.points.visible;
const prevSparkVis = sparkSystem.batchRenderer.visible;
const prevPlugVis = ashPlugMesh ? ashPlugMesh.visible : false;
const prevBedVis = ashtray.collider.bedMesh.visible;
smokeSystem.points.visible = true;
sparkSystem.batchRenderer.visible = true;
if (ashPlugMesh) ashPlugMesh.visible = true;
ashtray.collider.bedMesh.visible = true;
try {
    if (typeof renderer.compileAsync === 'function') {
        await renderer.compileAsync(scene, camera);
    } else if (typeof renderer.compile === 'function') {
        renderer.compile(scene, camera);
    }
} catch (e) {
    console.warn('compileAsync skipped:', e);
}
smokeSystem.points.visible = prevSmokeVis;
sparkSystem.batchRenderer.visible = prevSparkVis;
if (ashPlugMesh) ashPlugMesh.visible = prevPlugVis;
ashtray.collider.bedMesh.visible = prevBedVis;

// Adaptive Dynamic Resolution Scaling (keeps smooth FPS on HiDPI/laptop iGPUs without visual flicker)
let emaFrameMs = 16.6;
let dprAdjustCooldown = 0;

// ANIMATION LOOP
const timer = new THREE.Timer();
timer.connect(document);

function animate(timestamp) {
    if (isContextLost) return;

    timer.update(timestamp);
    const deltaTime = timer.getDelta();
    const elapsedTime = timer.getElapsed();

    // Rolling frame-time monitor for smooth Adaptive DPR (1.0 .. maxPixelRatio)
    if (deltaTime > 0 && deltaTime < 0.25) {
        emaFrameMs += (deltaTime * 1000 - emaFrameMs) * 0.08;
        dprAdjustCooldown = Math.max(0, dprAdjustCooldown - deltaTime);
        if (dprAdjustCooldown <= 0) {
            if (emaFrameMs > 21.5 && currentPixelRatio > 1.0) {
                currentPixelRatio = Math.max(1.0, Math.round((currentPixelRatio - 0.25) * 4) / 4);
                renderer.setPixelRatio(currentPixelRatio);
                dprAdjustCooldown = 1.2;
            } else if (emaFrameMs < 13.5 && currentPixelRatio < maxPixelRatio) {
                currentPixelRatio = Math.min(maxPixelRatio, Math.round((currentPixelRatio + 0.25) * 4) / 4);
                renderer.setPixelRatio(currentPixelRatio);
                dprAdjustCooldown = 2.5;
            }
        }
    }

    if (!cigShadowsApplied) syncCigaretteShadowsAndEmber();
    else scorchSystem.syncCigaretteTextures(cigaretteGroup);
    flushMatchHoverRaycast();

    if (params.enableMovement && !isDragging) {
        cigaretteGroup.position.x = Math.sin(elapsedTime * 0.8) * 0.5;
        cigaretteGroup.position.y = 0.35 + Math.cos(elapsedTime * 0.6) * 0.30;
        cigaretteGroup.position.z = Math.sin(elapsedTime * 0.5) * 0.2;
    }

    cigaretteGroup.updateMatrixWorld();
    if (cigaretteGroup.getPhysicalTipWorldPosition) {
        cigaretteGroup.getPhysicalTipWorldPosition(physTipPos);
    } else {
        cigaretteGroup.getWorldPosition(physTipPos);
    }

    // Full-length cigarette barrel capsule for both anti-penetration collision & volumetric flame occlusion
    syncCigFullCapsule();

    smokeSystem.getWindVector(windVector);
    const matchSnap = matchSystem.update(deltaTime, {
        tipWorldPos: physTipPos,
        wind: windVector,
        camera,
        cigCapsule: cigFullCapsule,
    });

    if (matchSnap.isLit && !wasLit) {
        wasLit = true;
        endMatchDrag();
        cigaretteGroup.setLiveBurn?.(true);
        cigaretteGroup.setBurnSpeed?.(burnState.burnSpeed);
        ashSystem.setBurnSpeed(burnState.burnSpeed);
        flickCtrl?.enable();
    }

    cigaretteGroup.getWorldQuaternion(invCigQuat).invert();
    flameDirLocal.copy(matchSnap.flameDir).applyQuaternion(invCigQuat);
    cigaretteGroup.setIgnitionState?.(
        matchSnap.ignitionProgress,
        0,
        matchSnap.flameHeat,
        flameDirLocal,
    );
    scorchSystem.update(deltaTime, {
        flameBasePos: matchSnap.flameBasePos,
        flameTopPos: matchSnap.flameTopPos,
        flameIntensity: matchSnap.flameIntensity,
        cigaretteGroup,
    });

    if (cigaretteGroup.update) {
        cigaretteGroup.update(deltaTime);
    }
    cigaretteGroup.updateMatrixWorld();
    if (cigaretteGroup.getTipWorldPosition) {
        cigaretteGroup.getTipWorldPosition(emitterPos);
    } else {
        cigaretteGroup.getWorldPosition(emitterPos);
    }
    const burnProgress = Number.isFinite(cigaretteGroup.burnProgress)
        ? cigaretteGroup.burnProgress
        : tipGroup
            ? THREE.MathUtils.clamp((-0.22 - tipGroup.position.x) / 5.23, 0, 1)
            : 0;

    smokeSystem.setIgnitionLevel(matchSnap.smokeDrive);
    smokeSystem.setBurnProgress(burnProgress);
    sparkSystem.setBurnProgress(burnProgress);
    ashSystem.setHeatFactor(matchSnap.isLit ? smokeSystem.getHeatFactor() : 0);
    ashSystem.updateEmitterPosition(emitterPos);
    ashSystem.setBurnProgress(burnProgress);
    if (trimAnim && typeof cigaretteGroup.trimAsh === 'function') {
        trimAnim.elapsed += Math.min(deltaTime, 0.1);
        const t = Math.min(1, trimAnim.elapsed / trimAnim.duration);
        const eased = t * t * (3 - 2 * t);
        cigaretteGroup.trimAsh(THREE.MathUtils.lerp(trimAnim.from, trimAnim.to, eased));
        if (t >= 1) trimAnim = null;
    }
    syncGlow(matchSnap.ignitionProgress);

    // Sync TV1 cigarette burn & ember state into external TSL override (cigarette.js remains untouched!)
    const burnoutFade = burnProgress > 0.94 ? THREE.MathUtils.clamp((1.0 - burnProgress) / 0.06, 0, 1) : 1.0;
    const emberPulse = 0.5 + 0.5 * Math.sin(elapsedTime * 1.8);
    const emberFlicker = 0.72 + 0.22 * emberPulse + 0.08 * Math.sin(elapsedTime * 6.2);
    const effectiveBaseGlow = THREE.MathUtils.clamp(
        params.glowIntensity * smokeSystem.getHeatFactor() * matchSnap.ignitionProgress,
        0,
        3,
    );
    const glowK = effectiveBaseGlow * emberFlicker * burnoutFade * matchSnap.ignitionProgress;
    scorchSystem.syncBurnUniforms({
        burnX: tipGroup ? tipGroup.position.x : -0.22 * matchSnap.ignitionProgress,
        ashTipX: ashPlugMesh?.visible ? ashPlugMesh.position.x + 0.08 : 0.12,
        glowIntensity: glowK,
        time: elapsedTime,
        ignition: matchSnap.ignitionProgress,
        flameHeat: matchSnap.flameHeat,
        flameDirLocal,
        groupMatrix: cigaretteGroup.matrixWorld,
    });

    const frontX = tipGroup ? tipGroup.position.x : 0;
    const capAX = Math.max(-(CIGARETTE.totalLength - CIGARETTE.radius), frontX - CIGARETTE.radius);
    colliderA.set(capAX, 0, 0).applyMatrix4(cigaretteGroup.matrixWorld);
    colliderB.set(-(CIGARETTE.totalLength - CIGARETTE.radius), 0, 0).applyMatrix4(cigaretteGroup.matrixWorld);
    smokeSystem.setColliderCapsule(colliderA, colliderB, CIGARETTE.radius);

    if (matchSnap.isLit) {
        // Offset smoke emitter near the outer end of the attached ash (still inside the ash head, synced with trimAsh).
        const ashOuterX = ashPlugMesh?.visible ? ashPlugMesh.position.x + 0.08 : 0.0;
        const liveAshLen = Math.max(0.10, ashOuterX - frontX);
        const smokeOffsetDist = Math.max(0.02, liveAshLen * 0.78 - 0.07);
        const smokeDroopY = -smokeOffsetDist * smokeOffsetDist * 0.055;
        smokeEmitterPos.set(frontX + smokeOffsetDist, smokeDroopY, 0).applyMatrix4(cigaretteGroup.matrixWorld);
    } else {
        smokeEmitterPos.set(-0.04, 0.06, 0).applyMatrix4(cigaretteGroup.matrixWorld);
    }

    smokeSystem.updateEmitterPosition(smokeEmitterPos);
    smokeSystem.update(deltaTime);
    smokeSystem.getWindVector(windVector);
    const heatFactor = smokeSystem.getHeatFactor();
    const sparkHeat = matchSnap.isLit
        ? heatFactor
        : matchSnap.ignitionProgress > 0.55
            ? heatFactor * matchSnap.ignitionProgress
            : 0;
    sparkSystem.setHeatFactor(sparkHeat);
    sparkSystem.updateEmitterPosition(matchSnap.isLit ? emitterPos : physTipPos);
    sparkSystem.update(deltaTime, windVector);
    const sparkLight = sparkSystem.getSparkLightState(sparkLightPos);
    ashSystem.setSparkLight(sparkLight.position, sparkLight.intensity);
    ashSparkLight.position.copy(sparkLight.position);
    ashSparkLight.intensity = sparkLight.intensity * 1.85;
    ashtray.collider.syncLighting(
        emitterPos,
        sparkLight.position,
        sparkLight.intensity,
        matchSnap.isLit ? heatFactor * params.glowIntensity : 0,
    );
    ashSystem.update(deltaTime, windVector);

    updateIgniteHud(matchSnap);

    controls.update();
    matchSystem.renderFlamePass(renderer, camera);
    renderer.render(scene, camera);
    matchSystem.compositeFlame(renderer);
}

if (typeof renderer.setAnimationLoop === 'function') {
    renderer.setAnimationLoop(animate);
} else {
    const rafStep = (ts) => {
        animate(ts);
        requestAnimationFrame(rafStep);
    };
    requestAnimationFrame(rafStep);
}

window.addEventListener('pagehide', event => {
    if (autoSaveTimer) persistLocalSettings(true);
    if (event.persisted) return;
    renderer.setAnimationLoop?.(null);
    renderer.domElement.removeEventListener('pointerdown', onMatchPointerDown, { capture: true });
    window.removeEventListener('pointermove', onMatchPointerMove);
    window.removeEventListener('pointerup', onMatchPointerUp);
    window.removeEventListener('pointercancel', onMatchPointerUp);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onWindowBlur);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    renderInfo.cleanup?.();
    gpuStatusBanner.remove();
    igniteHud.remove();
    timer.dispose();
    scorchSystem.dispose();
    matchSystem.dispose();
    smokeSystem.dispose();
    sparkSystem.dispose();
    ashSystem.dispose();
    ashtray.dispose();
    roomEnv.dispose();
    dragControls.dispose();
    controls.dispose();
    gui.destroy();
    renderer.dispose();
});

// XỬ LÝ RESIZE CỬA SỔ
window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});
}
