export function startCanvas2DFallback({
  container,
  params = {},
  burnState = { burnSpeed: 0.5 },
  onReset = null,
  onFlick = null,
} = {}) {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;';
  container.appendChild(canvas);
  const ctx = canvas.getContext('2d');

  const badge = document.createElement('div');
  badge.textContent = 'Canvas 2D Fallback';
  badge.style.cssText = [
    'position:fixed', 'left:16px', 'bottom:16px', 'z-index:25',
    'padding:5px 10px', 'border-radius:999px',
    'background:rgba(16,14,18,0.82)', 'border:1px solid rgba(255,190,120,0.28)',
    'color:rgba(245,238,228,0.88)', 'font:600 11px/1.2 system-ui,sans-serif',
    'letter-spacing:0.03em', 'pointer-events:none', 'user-select:none',
  ].join(';');
  document.body.appendChild(badge);

  let width = 1280;
  let height = 800;
  let dpr = 1;
  let disposed = false;
  let rafId = 0;
  let lastTs = 0;
  let elapsed = 0;

  let isLit = false;
  let burnProgress = 0;
  let ashLength = 0;
  let igniteProgress = 0;
  let isHoldingSpace = false;
  let isDraggingMatch = false;
  let matchX = 0.72;
  let matchY = 0.62;
  const restMatchX = 0.72;
  const restMatchY = 0.62;

  const smokePuffs = [];
  const ashChunks = [];
  const settledAsh = [];
  let smokeTimer = 0;

  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(320, container.clientWidth || window.innerWidth || 1280);
    height = Math.max(240, container.clientHeight || window.innerHeight || 800);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();

  const getCigLayout = () => {
    const cx = width * 0.45;
    const cy = height * 0.50;
    const totalW = Math.min(width * 0.42, 420);
    const cigH = Math.max(18, totalW * 0.088);
    const filterW = totalW * 0.32;
    const leftX = cx - totalW * 0.55;
    const maxRightX = leftX + totalW;
    const tipX = maxRightX - burnProgress * (totalW - filterW - 14);
    return { cx, cy, totalW, cigH, filterW, leftX, tipX, ashW: Math.min(ashLength, 44) };
  };

  const flickAsh = () => {
    if (!isLit || ashLength < 6) return;
    const cig = getCigLayout();
    ashChunks.push({
      x: cig.tipX + cig.ashW * 0.5,
      y: cig.cy,
      vx: (Math.random() - 0.5) * 30,
      vy: 25,
      r: Math.max(4, Math.min(10, cig.ashW * 0.3)),
    });
    ashLength = 4;
    onFlick?.();
  };

  const resetAll = () => {
    isLit = false;
    burnProgress = 0;
    ashLength = 0;
    igniteProgress = 0;
    smokePuffs.length = 0;
    ashChunks.length = 0;
    matchX = restMatchX;
    matchY = restMatchY;
    onReset?.();
  };

  const pointerPos = (e) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / Math.max(1, rect.width),
      y: (e.clientY - rect.top) / Math.max(1, rect.height),
      px: e.clientX - rect.left,
      py: e.clientY - rect.top,
    };
  };

  const onPointerDown = (e) => {
    const p = pointerPos(e);
    const mx = matchX * width;
    const my = matchY * height;
    if (Math.hypot(p.px - mx, p.py - my) < 76) {
      isDraggingMatch = true;
      canvas.setPointerCapture?.(e.pointerId);
      return;
    }
    const cig = getCigLayout();
    if (p.px >= cig.leftX && p.px <= cig.tipX + cig.ashW + 10 && Math.abs(p.py - cig.cy) <= cig.cigH * 1.4) {
      flickAsh();
    }
  };

  const onPointerMove = (e) => {
    if (!isDraggingMatch) return;
    const p = pointerPos(e);
    matchX = Math.max(0.08, Math.min(0.92, p.x));
    matchY = Math.max(0.16, Math.min(0.84, p.y));
  };

  const onPointerUp = () => {
    isDraggingMatch = false;
  };

  const onKeyDown = (e) => {
    if (e.code === 'Space' && !e.repeat) {
      e.preventDefault();
      isHoldingSpace = true;
    } else if (e.code === 'KeyR' && !e.repeat) {
      resetAll();
    }
  };

  const onKeyUp = (e) => {
    if (e.code === 'Space') isHoldingSpace = false;
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('resize', resize);

  const step = (ts) => {
    if (disposed || !ctx) return;
    const dt = lastTs ? Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000)) : 0.016;
    lastTs = ts;
    elapsed += dt;

    const cig = getCigLayout();
    const oxygen = Number.isFinite(params.oxygenLevel) ? Math.max(0, Math.min(2, params.oxygenLevel)) : 1;
    const windStr = Number.isFinite(params.windStrength) ? Math.max(0, Math.min(2, params.windStrength)) : 0.4;
    const windAngle = ((Number.isFinite(params.windDirectionDeg) ? params.windDirectionDeg : 20) * Math.PI) / 180;
    const windVx = Math.cos(windAngle) * windStr * 48;

    // Match choreography (Space hold glides flame under tip; stays lit beside ashtray after LIT)
    if (isHoldingSpace && !isLit && !isDraggingMatch) {
      const targetX = (cig.tipX + 6) / width;
      const targetY = (cig.cy + cig.cigH * 1.9) / height;
      matchX += (targetX - matchX) * Math.min(1, dt * 8);
      matchY += (targetY - matchY) * Math.min(1, dt * 8);
    }

    const mx = matchX * width;
    const my = matchY * height;
    const flameTipY = my - 46;
    const distToTip = Math.hypot(mx - cig.tipX, flameTipY - cig.cy);

    if (!isLit) {
      if (distToTip < 64) {
        igniteProgress = Math.min(1, igniteProgress + dt * 0.72);
        if (igniteProgress >= 1) {
          isLit = true;
          isHoldingSpace = false;
          isDraggingMatch = false;
          ashLength = 8;
        }
      } else {
        igniteProgress = Math.max(0, igniteProgress - dt * 0.45);
      }
    } else {
      if (!isDraggingMatch) {
        matchX += (restMatchX - matchX) * Math.min(1, dt * 2.5);
        matchY += (restMatchY - matchY) * Math.min(1, dt * 2.5);
      }
      const speed = Number.isFinite(burnState.burnSpeed) ? Math.max(0, burnState.burnSpeed) : 0.5;
      if (oxygen > 0.02 && burnProgress < 1) {
        burnProgress = Math.min(1, burnProgress + speed * 0.01 * dt * (0.5 + 0.5 * oxygen));
        ashLength = Math.min(44, ashLength + speed * 2.8 * dt);
        if (ashLength >= 36) flickAsh();
      }
    }

    // Smoke puffs
    smokeTimer -= dt;
    if (isLit && oxygen > 0.05 && burnProgress < 0.99 && smokeTimer <= 0) {
      smokeTimer = 0.07;
      smokePuffs.push({
        x: cig.tipX + 4 + (Math.random() - 0.5) * 6,
        y: cig.cy - cig.cigH * 0.4,
        vx: windVx * 0.45 + (Math.random() - 0.5) * 14,
        vy: -(34 + Math.random() * 26) * (0.7 + 0.3 * oxygen),
        r: 7 + Math.random() * 7,
        age: 0,
        life: 2.6 + Math.random() * 1.8,
      });
      if (smokePuffs.length > 90) smokePuffs.shift();
    }

    for (let i = smokePuffs.length - 1; i >= 0; i--) {
      const s = smokePuffs[i];
      s.age += dt;
      if (s.age >= s.life) {
        smokePuffs.splice(i, 1);
        continue;
      }
      s.vx += (windVx * 0.8 + Math.sin(elapsed * 2 + s.y * 0.04) * 18 - s.vx) * dt * 1.2;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.r += dt * 14;
    }

    // Falling & settled ash inside ashtray bowl
    const trayX = width * 0.43;
    const trayY = height * 0.72;
    for (let i = ashChunks.length - 1; i >= 0; i--) {
      const a = ashChunks[i];
      a.vy += 320 * dt;
      a.x += (a.vx + windVx * 0.15) * dt;
      a.y += a.vy * dt;
      if (a.y >= trayY - 6) {
        ashChunks.splice(i, 1);
        settledAsh.push({
          x: Math.max(trayX - 110, Math.min(trayX + 110, a.x)),
          y: trayY - 4 + (Math.random() - 0.5) * 8,
          r: a.r,
        });
        if (settledAsh.length > 48) settledAsh.shift();
      }
    }

    // Render room backdrop & smoked walnut desk
    const bgGrad = ctx.createRadialGradient(width * 0.48, height * 0.32, 40, width * 0.5, height * 0.5, Math.max(width, height) * 0.75);
    bgGrad.addColorStop(0, '#2a221b');
    bgGrad.addColorStop(0.55, '#171412');
    bgGrad.addColorStop(1, '#0b0a0c');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    const deskY = height * 0.66;
    const deskGrad = ctx.createLinearGradient(0, deskY, 0, height);
    deskGrad.addColorStop(0, '#3a2719');
    deskGrad.addColorStop(0.5, '#291b11');
    deskGrad.addColorStop(1, '#1a110a');
    ctx.fillStyle = deskGrad;
    ctx.fillRect(0, deskY, width, height - deskY);

    // Stoneware ashtray
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.ellipse(trayX, trayY + 18, 168, 34, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#383635';
    ctx.beginPath();
    ctx.ellipse(trayX, trayY + 4, 156, 36, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#232120';
    ctx.beginPath();
    ctx.ellipse(trayX, trayY - 2, 132, 24, 0, 0, Math.PI * 2);
    ctx.fill();

    for (const s of settledAsh) {
      ctx.fillStyle = '#8b8882';
      ctx.beginPath();
      ctx.ellipse(s.x, s.y, s.r * 1.25, s.r * 0.65, 0.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Smoke wisps
    for (const s of smokePuffs) {
      const t = s.age / s.life;
      const alpha = Math.sin(Math.min(1, t * 4) * Math.PI * 0.5) * (1 - t) * 0.26;
      const g = ctx.createRadialGradient(s.x, s.y, 1, s.x, s.y, s.r);
      g.addColorStop(0, `rgba(222,226,232,${alpha.toFixed(3)})`);
      g.addColorStop(1, 'rgba(222,226,232,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Cigarette (cork filter + ribbed paper + glowing ember + ash head)
    const cigTop = cig.cy - cig.cigH * 0.5;
    const filterGrad = ctx.createLinearGradient(0, cigTop, 0, cigTop + cig.cigH);
    filterGrad.addColorStop(0, '#d89b56');
    filterGrad.addColorStop(0.5, '#c27f3b');
    filterGrad.addColorStop(1, '#8c5522');
    ctx.fillStyle = filterGrad;
    ctx.fillRect(cig.leftX, cigTop, cig.filterW, cig.cigH);

    const paperW = Math.max(4, cig.tipX - (cig.leftX + cig.filterW));
    const paperGrad = ctx.createLinearGradient(0, cigTop, 0, cigTop + cig.cigH);
    paperGrad.addColorStop(0, '#f3efe8');
    paperGrad.addColorStop(0.55, '#dcd6cb');
    paperGrad.addColorStop(1, '#a9a296');
    ctx.fillStyle = paperGrad;
    ctx.fillRect(cig.leftX + cig.filterW, cigTop, paperW, cig.cigH);

    if (isLit || igniteProgress > 0.05) {
      const heat = isLit ? Math.min(1.4, oxygen * (0.85 + 0.15 * Math.sin(elapsed * 7))) : igniteProgress;
      const emberGrad = ctx.createRadialGradient(cig.tipX, cig.cy, 2, cig.tipX, cig.cy, cig.cigH * 1.4);
      emberGrad.addColorStop(0, `rgba(255,155,40,${(0.95 * Math.min(1, heat)).toFixed(3)})`);
      emberGrad.addColorStop(0.5, `rgba(220,52,12,${(0.65 * Math.min(1, heat)).toFixed(3)})`);
      emberGrad.addColorStop(1, 'rgba(220,52,12,0)');
      ctx.fillStyle = emberGrad;
      ctx.beginPath();
      ctx.arc(cig.tipX, cig.cy, cig.cigH * 1.4, 0, Math.PI * 2);
      ctx.fill();
    }

    if (isLit && cig.ashW > 2) {
      ctx.fillStyle = '#a8a49d';
      ctx.fillRect(cig.tipX + 2, cigTop + 2, cig.ashW, cig.cigH - 4);
    }

    for (const a of ashChunks) {
      ctx.fillStyle = '#9f9b94';
      ctx.beginPath();
      ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draggable lit wooden matchstick + teardrop flame (blue base + golden core)
    ctx.save();
    ctx.translate(mx, my);
    ctx.strokeStyle = '#c89e6b';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(95, 28);
    ctx.stroke();

    ctx.fillStyle = '#251a18';
    ctx.beginPath();
    ctx.ellipse(0, 0, 7, 10, 0.25, 0, Math.PI * 2);
    ctx.fill();

    const sway = Math.sin(elapsed * 11) * 4 + windVx * 0.14;
    const fH = 62 + Math.sin(elapsed * 17) * 5;
    const glow = ctx.createRadialGradient(sway * 0.4, -fH * 0.45, 4, sway * 0.4, -fH * 0.45, fH * 0.95);
    glow.addColorStop(0, 'rgba(255,170,60,0.45)');
    glow.addColorStop(1, 'rgba(255,110,20,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(sway * 0.4, -fH * 0.45, fH * 0.95, 0, Math.PI * 2);
    ctx.fill();

    const flameGrad = ctx.createLinearGradient(0, 6, sway, -fH);
    flameGrad.addColorStop(0, 'rgba(20,95,255,0.92)');
    flameGrad.addColorStop(0.24, 'rgba(255,130,24,0.95)');
    flameGrad.addColorStop(0.62, 'rgba(255,222,125,0.96)');
    flameGrad.addColorStop(1, 'rgba(255,120,20,0.15)');
    ctx.fillStyle = flameGrad;
    ctx.beginPath();
    ctx.moveTo(0, 6);
    ctx.bezierCurveTo(-18, -10, -14 + sway * 0.4, -fH * 0.65, sway, -fH);
    ctx.bezierCurveTo(14 + sway * 0.4, -fH * 0.65, 18, -10, 0, 6);
    ctx.fill();
    ctx.restore();

    // Subtle hint bar when unlit
    ctx.fillStyle = 'rgba(242,238,232,0.72)';
    ctx.font = '500 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(
      isLit
        ? 'Đang cháy (Canvas 2D) — Nhấn điếu thuốc để gạt tàn, nhấn R để châm điếu mới'
        : 'Kéo que diêm vào đầu thuốc hoặc giữ Space để châm (Canvas 2D)',
      width * 0.5,
      height - 26,
    );

    rafId = requestAnimationFrame(step);
  };

  rafId = requestAnimationFrame(step);

  return {
    dispose() {
      disposed = true;
      cancelAnimationFrame(rafId);
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('resize', resize);
      canvas.remove();
      badge.remove();
    },
  };
}
