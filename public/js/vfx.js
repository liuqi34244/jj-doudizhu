// public/js/vfx.js
// 全屏粒子与竞技特效引擎：王炸核爆冲击波、炸弹震屏火花、流光战机横穿、顺子连对金幅、春天花雨、互动道具抛物线

import { HAND_TYPES } from '/shared/doudizhu.js';

class VfxEngine {
  constructor() {
    this.canvas = null;
    this.ctx = null;
    this.overlay = null;
    this.particles = [];
    this.shockwaves = [];
    this.rafId = null;
  }

  init() {
    this.canvas = document.getElementById('vfx-canvas');
    this.overlay = document.getElementById('vfx-dom-layer');
    if (!this.canvas) return;
    this.ctx = this.canvas.getContext('2d');
    const resize = () => {
      this.canvas.width = window.innerWidth;
      this.canvas.height = window.innerHeight;
    };
    resize();
    window.addEventListener('resize', resize);
  }

  ensureLoop() {
    if (this.rafId) return;
    const tick = () => {
      this.renderFrame();
      if (this.particles.length > 0 || this.shockwaves.length > 0) {
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.rafId = null;
        if (this.ctx && this.canvas) {
          this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        }
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  renderFrame() {
    if (!this.ctx || !this.canvas) return;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    // 冲击波光环
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.radius += sw.speed;
      sw.alpha -= sw.decay;
      if (sw.alpha <= 0) {
        this.shockwaves.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.radius, 0, Math.PI * 2);
      ctx.strokeStyle = sw.color;
      ctx.globalAlpha = Math.max(0, sw.alpha);
      ctx.lineWidth = sw.lineWidth;
      ctx.shadowBlur = 24;
      ctx.shadowColor = sw.color;
      ctx.stroke();
      ctx.restore();
    }

    // 粒子更新与绘制
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vy += p.gravity;
      p.vx *= p.drag;
      p.life -= p.decay;
      p.rot += p.vRot;

      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life));
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);

      if (p.shape === 'rect') {
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      } else if (p.shape === 'petal') {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.ellipse(0, 0, p.size, p.size * 0.55, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = p.color;
        ctx.shadowBlur = p.glow || 10;
        ctx.shadowColor = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  shakeTable(intense = false) {
    const table = document.getElementById('game-view');
    if (!table) return;
    const cls = intense ? 'shake-heavy' : 'shake-normal';
    table.classList.remove('shake-heavy', 'shake-normal');
    void table.offsetWidth;
    table.classList.add(cls);
    setTimeout(() => table.classList.remove(cls), intense ? 750 : 480);
  }

  showCenterBanner(title, subtitle, themeClass = 'banner-gold', durationMs = 1550) {
    if (!this.overlay) return;
    const el = document.createElement('div');
    el.className = `vfx-center-banner ${themeClass}`;
    el.innerHTML = `
      <div class="vfx-banner-main">${title}</div>
      ${subtitle ? `<div class="vfx-banner-sub">${subtitle}</div>` : ''}
    `;
    this.overlay.appendChild(el);
    setTimeout(() => el.remove(), durationMs);
  }

  spawnExplosion(cx, cy, count = 80, palette = ['#ffcc00', '#ff6600', '#ff2200', '#ffffff']) {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 3 + Math.random() * 13;
      this.particles.push({
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 1.5,
        gravity: 0.22,
        drag: 0.96,
        size: 2.5 + Math.random() * 5.5,
        color: palette[Math.floor(Math.random() * palette.length)],
        life: 0.9 + Math.random() * 0.5,
        decay: 0.02 + Math.random() * 0.015,
        rot: 0,
        vRot: 0,
        shape: 'circle',
        glow: 16,
      });
    }
    this.ensureLoop();
  }

  playHandVfx(handInfo) {
    if (!handInfo || !this.canvas) return;
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight * 0.44;
    const t = handInfo.type;

    if (t === HAND_TYPES.ROCKET) {
      // 王炸全屏核爆流光
      this.shakeTable(true);
      this.showCenterBanner('👑 王 炸 👑', '至尊无敌 · 倍数 ×2', 'banner-rocket', 1950);
      this.shockwaves.push(
        { x: cx, y: cy, radius: 20, speed: 18, alpha: 1, decay: 0.024, color: '#ffe066', lineWidth: 10 },
        { x: cx, y: cy, radius: 10, speed: 12, alpha: 0.9, decay: 0.02, color: '#ff3b30', lineWidth: 6 }
      );
      this.spawnExplosion(cx, cy, 140, ['#fff3b0', '#ffd000', '#ff5400', '#ff0054', '#ffffff']);
      return;
    }

    if (t === HAND_TYPES.BOMB) {
      this.shakeTable(false);
      this.showCenterBanner('💣 炸 弹', '威力翻倍 · 倍数 ×2', 'banner-bomb', 1600);
      this.shockwaves.push({
        x: cx,
        y: cy,
        radius: 15,
        speed: 14,
        alpha: 0.95,
        decay: 0.03,
        color: '#ff9500',
        lineWidth: 7,
      });
      this.spawnExplosion(cx, cy, 90, ['#ffd166', '#ff7b00', '#ef233c', '#ffffff']);
      return;
    }

    if (
      t === HAND_TYPES.AIRPLANE ||
      t === HAND_TYPES.AIRPLANE_SINGLE ||
      t === HAND_TYPES.AIRPLANE_PAIR
    ) {
      this.showCenterBanner('✈️ 飞 机', handInfo.label, 'banner-plane', 1650);
      this.launchFighterJet();
      return;
    }

    if (t === HAND_TYPES.STRAIGHT) {
      this.showCenterBanner('✨ 顺 子 ✨', `${handInfo.count} 张连顺`, 'banner-gold', 1350);
      this.spawnGoldenSparkles(cx, cy, 45);
      return;
    }

    if (t === HAND_TYPES.CONSECUTIVE_PAIRS) {
      this.showCenterBanner('🔥 连 对 🔥', `${handInfo.chainLength} 连对`, 'banner-gold', 1350);
      this.spawnGoldenSparkles(cx, cy, 55);
    }
  }

  launchFighterJet() {
    if (!this.overlay) return;
    const jet = document.createElement('div');
    jet.className = 'vfx-airplane-runner';
    jet.innerHTML = `<span class="jet-icon">🛩️</span><span class="jet-trail"></span>`;
    this.overlay.appendChild(jet);

    // 沿途洒落星辰尾迹粒子
    let step = 0;
    const trailTimer = setInterval(() => {
      step++;
      const progress = step / 16;
      if (progress > 1) {
        clearInterval(trailTimer);
        return;
      }
      const px = window.innerWidth * (1.05 - progress * 1.1);
      const py = window.innerHeight * (0.62 - progress * 0.34);
      this.spawnGoldenSparkles(px, py, 6);
    }, 55);

    setTimeout(() => {
      clearInterval(trailTimer);
      jet.remove();
    }, 1250);
  }

  spawnGoldenSparkles(cx, cy, count = 40) {
    for (let i = 0; i < count; i++) {
      this.particles.push({
        x: cx + (Math.random() - 0.5) * 280,
        y: cy + (Math.random() - 0.5) * 80,
        vx: (Math.random() - 0.5) * 4,
        vy: -1.5 - Math.random() * 3.5,
        gravity: 0.05,
        drag: 0.98,
        size: 2 + Math.random() * 4,
        color: Math.random() > 0.3 ? '#ffd166' : '#ffffff',
        life: 0.9 + Math.random() * 0.4,
        decay: 0.022,
        rot: 0,
        vRot: 0,
        shape: 'circle',
        glow: 14,
      });
    }
    this.ensureLoop();
  }

  playSpringVfx(isAntiSpring = false) {
    const title = isAntiSpring ? '⚡ 反 春 ×2 ⚡' : '🌸 春 天 ×2 🌸';
    const sub = isAntiSpring ? '绝地反击 · 全场翻倍' : '片甲不留 · 全场翻倍';
    this.showCenterBanner(title, sub, 'banner-spring', 2400);

    const colors = isAntiSpring
      ? ['#00f5d4', '#fee440', '#f15bb5', '#ffffff']
      : ['#ff85a1', '#fbb1bd', '#ffd166', '#fff0f3'];

    for (let i = 0; i < 95; i++) {
      this.particles.push({
        x: Math.random() * window.innerWidth,
        y: -20 - Math.random() * 180,
        vx: (Math.random() - 0.5) * 3,
        vy: 2 + Math.random() * 4,
        gravity: 0.04,
        drag: 0.995,
        size: 6 + Math.random() * 6,
        color: colors[Math.floor(Math.random() * colors.length)],
        life: 1.5 + Math.random() * 0.8,
        decay: 0.01,
        rot: Math.random() * Math.PI,
        vRot: (Math.random() - 0.5) * 0.1,
        shape: 'petal',
      });
    }
    this.ensureLoop();
  }

  playWinConfetti() {
    const colors = ['#ffd166', '#06d6a0', '#ef476f', '#118ab2', '#ffffff'];
    for (let i = 0; i < 110; i++) {
      this.particles.push({
        x: window.innerWidth * (0.15 + Math.random() * 0.7),
        y: window.innerHeight * 0.25,
        vx: (Math.random() - 0.5) * 12,
        vy: -4 - Math.random() * 9,
        gravity: 0.22,
        drag: 0.97,
        size: 9 + Math.random() * 6,
        color: colors[Math.floor(Math.random() * colors.length)],
        life: 1.4 + Math.random() * 0.6,
        decay: 0.012,
        rot: Math.random() * Math.PI,
        vRot: (Math.random() - 0.5) * 0.22,
        shape: 'rect',
      });
    }
    this.ensureLoop();
  }

  /**
   * 互动道具抛物线飞行动画（番茄、鲜花、啤酒、鞭炮）
   */
  flyProp(fromEl, toEl, propId, onImpact) {
    if (!this.overlay || !fromEl || !toEl) return;
    const propMap = {
      tomato: { icon: '🍅', burst: '💥🍅', palette: ['#ff3b30', '#ff6b6b', '#ffd166'] },
      flower: { icon: '🌹', burst: '💖🌹✨', palette: ['#ff4d6d', '#ff8fa3', '#ffd166'] },
      beer: { icon: '🍺', burst: '🍻✨', palette: ['#ffd166', '#fff3b0', '#ffffff'] },
      firecracker: { icon: '🧨', burst: '🧨🔥💥', palette: ['#ff2a00', '#ffd000', '#ffffff'] },
    };
    const cfg = propMap[propId] || propMap.tomato;

    const r1 = fromEl.getBoundingClientRect();
    const r2 = toEl.getBoundingClientRect();
    const sx = r1.left + r1.width / 2;
    const sy = r1.top + r1.height / 2;
    const tx = r2.left + r2.width / 2;
    const ty = r2.top + r2.height / 2;

    const flyer = document.createElement('div');
    flyer.className = 'vfx-prop-flyer';
    flyer.textContent = cfg.icon;
    this.overlay.appendChild(flyer);

    const start = performance.now();
    const duration = 560;

    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      // 二次贝塞尔高抛物线
      const arcHeight = -130;
      const x = sx + (tx - sx) * t;
      const y = sy + (ty - sy) * t + 4 * arcHeight * t * (1 - t);
      const rot = t * 540;
      flyer.style.transform = `translate(${x - 22}px, ${y - 22}px) rotate(${rot}deg) scale(${1 + 0.25 * Math.sin(t * Math.PI)})`;

      if (t < 1) {
        requestAnimationFrame(step);
      } else {
        flyer.remove();
        onImpact?.();
        this.spawnExplosion(tx, ty, 32, cfg.palette);

        const impact = document.createElement('div');
        impact.className = 'vfx-prop-impact';
        impact.textContent = cfg.burst;
        impact.style.left = `${tx}px`;
        impact.style.top = `${ty}px`;
        this.overlay.appendChild(impact);
        setTimeout(() => impact.remove(), 950);
      }
    };
    requestAnimationFrame(step);
  }
}

export const vfx = new VfxEngine();
