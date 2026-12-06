import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DragControls } from 'three/addons/controls/DragControls.js';
import { GUI } from 'lil-gui';

import { createCigarette, setGlowIntensity } from './cigarette.js';
import { SmokeSystem } from './smoke.js';
import { SparkSystem } from './sparks.js';
import { AshSystem } from './ash.js';
import { CONFIG } from './config.js';

// KHỞI TẠO SCENE, CAMERA, RENDERER
const container = document.getElementById('canvas-container');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0a0a0a);

const camera = new THREE.PerspectiveCamera(
    60, 
    window.innerWidth / window.innerHeight, 
    0.1, 
    1000
);
camera.position.set(5, 3, 8);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
container.appendChild(renderer.domElement);

// ÁNH SÁNG MÔI TRƯỜNG & ORBIT CONTROLS
const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
scene.add(ambientLight);

const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
dirLight.position.set(5, 10, 7);
scene.add(dirLight);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.05;

// KHỞI TẠO ĐIẾU THUỐC, KHÓI, TIA LỬA VÀ TÀN THUỐC
const cig = createCigarette();
scene.add(cig);

const smokeSystem = new SmokeSystem(scene);
const sparkSystem = new SparkSystem(scene, cig);
const ashSystem = new AshSystem(scene, cig);

// Gắn ashSystem vào smokeSystem để đồng bộ nút Gạt tàn (Flick Ash)
smokeSystem.attachAshSystem(ashSystem);

// CẤU HÌNH KÉO THẢ CHUỘT (DRAG CONTROLS)
let isDragging = false;

const dragControls = new DragControls([cig], camera, renderer.domElement);
dragControls.transformGroup = true;

dragControls.addEventListener('dragstart', () => {
    isDragging = true;
    controls.enabled = false;
    document.body.style.cursor = 'grabbing';
});

dragControls.addEventListener('dragend', () => {
    isDragging = false;
    controls.enabled = true;
    document.body.style.cursor = 'auto';
});

dragControls.addEventListener('hoveron', () => {
    if (!isDragging) document.body.style.cursor = 'grab';
});
dragControls.addEventListener('hoveroff', () => {
    if (!isDragging) document.body.style.cursor = 'auto';
});

// THIẾT LẬP BẢNG ĐIỀU KHIỂN UI (LIL-GUI)
const gui = new GUI({ title: 'ĐIỀU KHIỂN MÔ PHỎNG' });

const params = {
    glowIntensity: CONFIG.glowIntensity,
    smokeDensity: CONFIG.smokeDensity,
    windStrength: CONFIG.windStrength,
    burnSpeed: 0.50,
    enableMovement: true,
    resetCigarette: () => {
        if (typeof cig.resetCigarette === 'function') {
            cig.resetCigarette();
        }
        smokeSystem.reset();
        sparkSystem.reset();
        ashSystem.reset();
    },
    flickAsh: () => {
        const ashCount = smokeSystem.triggerAshFall();
        if (!ashCount || typeof sparkSystem.spawnBurst === 'function') {
            sparkSystem.spawnBurst();
        }
    }
};

if (typeof cig.setBurnSpeed === 'function') {
    cig.setBurnSpeed(params.burnSpeed);
}

gui.add(params, 'glowIntensity', 0, 5, 0.1)
   .name('Độ sáng Than')
   .onChange(val => setGlowIntensity(cig, val));

gui.add(params, 'smokeDensity', 50, 2000, 10)
   .name('Mật độ Khói')
   .onChange(val => smokeSystem.setSmokeDensity(val));

gui.add(params, 'windStrength', 0, 2, 0.05)
   .name('Sức gió')
   .onChange(val => smokeSystem.setWindStrength(val));

gui.add(params, 'burnSpeed', 0.01, 1.50, 0.01)
   .name('Burn Speed (Tốc độ cháy)')
   .onChange(val => {
       if (typeof cig.setBurnSpeed === 'function') {
           cig.setBurnSpeed(val);
       }
   });

gui.add(params, 'enableMovement').name('Thuốc đung đưa');
gui.add(params, 'resetCigarette').name('Reset / Châm điếu mới');
gui.add(params, 'flickAsh').name('Gạt tàn (Flick Ash)');

// ANIMATION LOOP
const clock = new THREE.Clock();
const fallbackTipPos = new THREE.Vector3();
const currentWind = new THREE.Vector3();

function animate() {
    requestAnimationFrame(animate);

    const deltaTime = clock.getDelta();
    const elapsedTime = clock.getElapsedTime();

    if (params.enableMovement && !isDragging) {
        cig.position.x = Math.sin(elapsedTime * 0.8) * 0.5;
        cig.position.y = Math.cos(elapsedTime * 0.6) * 0.3;
        cig.position.z = Math.sin(elapsedTime * 0.5) * 0.2;
    }

    if (cig.update) {
        cig.update(deltaTime);
    }

    // 1. Lấy vị trí đầu điếu thuốc trong không gian World
    const tipPos = typeof cig.getTipWorldPosition === 'function'
        ? cig.getTipWorldPosition()
        : cig.getWorldPosition(fallbackTipPos);

    // 2. Đồng bộ khói theo đầu điếu & tiến độ cháy
    smokeSystem.updateEmitterPosition(tipPos);
    if (Number.isFinite(cig.burnProgress)) {
        smokeSystem.setBurnProgress(cig.burnProgress);
        sparkSystem.setBurnProgress(cig.burnProgress);
        ashSystem.setBurnProgress(cig.burnProgress);
    }
    smokeSystem.update(deltaTime);

    // 3. Lấy vector gió & nhiệt độ từ smokeSystem để đồng bộ tia lửa và tàn thuốc
    smokeSystem.getWindVector(currentWind);
    const currentHeat = smokeSystem.getHeatFactor();

    sparkSystem.updateEmitterPosition(tipPos);
    sparkSystem.setHeatFactor(currentHeat);
    sparkSystem.update(deltaTime, currentWind);

    ashSystem.updateEmitterPosition(tipPos);
    ashSystem.setHeatFactor(currentHeat);
    ashSystem.update(deltaTime, currentWind);

    controls.update();
    renderer.render(scene, camera);
}

animate();

// XỬ LÝ RESIZE CỬA SỔ
window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});