(function (global) {
  'use strict';

  const D = global.AquariumData;
  const E = global.AquariumEcology;

  // Safe rounded-rect path helper (avoids TypeError on older iOS Safari / WebViews without ctx.roundRect)
  function roundRectPath(ctx, x, y, w, h, r) {
    const rad = Math.min(r || 0, Math.abs(w) * 0.5, Math.abs(h) * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  class AquariumRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.dpr = 1;
      this._cssW = D.LOGICAL_WIDTH;
      this._cssH = D.LOGICAL_HEIGHT;

      // 1D Water surface waves (64 nodes across 960px)
      this.waveN = 64;
      this.waveY = new Float32Array(this.waveN);
      this.waveV = new Float32Array(this.waveN);

      // Cached substrate canvas
      this._subCanvas = document.createElement('canvas');
      this._subCanvas.width = D.LOGICAL_WIDTH;
      this._subCanvas.height = D.LOGICAL_HEIGHT - D.SAND_TOP_Y + 30;
      this._cachedSubId = null;

      // Cached species thumbnail data URLs (eliminates mobile re-render jank)
      this._thumbCache = new Map();

      // Active tool pointer feedback
      this.pointerState = {
        active: false,
        x: D.LOGICAL_WIDTH / 2,
        y: D.LOGICAL_HEIGHT / 2,
        tool: 'observe'
      };

      // Visual particle effects
      this.fx = [];
      this.rings = [];
      this.inkClouds = [];
      this.wakes = [];
      this.bursts = [];

      // Pre-allocated ambient marine snow / plankton particles (zero per-frame GC)
      this._plankton = [];
      for (let i = 0; i < 32; i++) {
        this._plankton.push({
          x: (i * 97 + 23) % D.LOGICAL_WIDTH,
          y: 80 + ((i * 61 + 19) % (D.SAND_TOP_Y - 95)),
          r: 0.9 + (i % 3) * 0.55,
          phase: i * 1.13,
          speed: 5 + (i % 5) * 3.2,
          alpha: 0.16 + (i % 4) * 0.06
        });
      }
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      this._cssW = rect.width;
      this._cssH = rect.height;
      const rawDpr = global.devicePixelRatio || 1;
      // Cap mobile DPR to 1.5 for rock-solid 60fps & lower GPU memory on phones
      const isCompact = global.innerWidth < 960;
      this.dpr = Math.min(rawDpr, isCompact ? 1.5 : 2);
      const targetW = Math.max(1, Math.round(rect.width * this.dpr));
      const targetH = Math.max(1, Math.round(rect.height * this.dpr));
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }
    }

    toLogicalCoords(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const w = rect.width || this._cssW || 1;
      const h = rect.height || this._cssH || 1;
      const nx = (clientX - rect.left) / w;
      const ny = (clientY - rect.top) / h;
      return {
        x: E.clamp(nx * D.LOGICAL_WIDTH, 0, D.LOGICAL_WIDTH),
        y: E.clamp(ny * D.LOGICAL_HEIGHT, 0, D.LOGICAL_HEIGHT)
      };
    }

    splashAt(logicalX, impulse) {
      const idx = Math.round(E.clamp(logicalX / D.LOGICAL_WIDTH, 0, 1) * (this.waveN - 1));
      for (let i = -2; i <= 2; i++) {
        const k = idx + i;
        if (k >= 0 && k < this.waveN) {
          this.waveV[k] += impulse * (1 - Math.abs(i) * 0.25);
        }
      }
    }

    spawnFx(x, y, kind, text) {
      if (this.fx.length > 36) this.fx.shift();
      this.fx.push({ x, y, kind, text: text || '', life: 1.0 });
    }

    spawnRing(x, y, color, maxR) {
      if (this.rings.length > 18) this.rings.shift();
      this.rings.push({ x, y, color: color || '#3fb6c9', r: 8, maxR: maxR || 46, life: 1.0 });
    }

    spawnInk(x, y) {
      if (this.inkClouds.length > 10) this.inkClouds.shift();
      this.inkClouds.push({ x, y, r: 12, maxR: 56, life: 1.0 });
    }

    spawnWake(x1, y1, x2, y2, color) {
      if (this.wakes.length > 10) this.wakes.shift();
      this.wakes.push({ x1, y1, x2, y2, color: color || '#e58359', life: 1.0 });
    }

    spawnBurst(x, y, color, count) {
      const n = Math.min(count || 8, 14);
      for (let i = 0; i < n; i++) {
        if (this.bursts.length > 60) this.bursts.shift();
        const ang = (i / n) * Math.PI * 2 + Math.random() * 0.5;
        const spd = 28 + Math.random() * 55;
        this.bursts.push({
          x,
          y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          r: 1.8 + Math.random() * 2.2,
          color: color || '#7ce2f5',
          life: 1.0
        });
      }
    }

    stepVisuals(tank, dt) {
      const flowInfo = D.getFlow(tank.flow);
      const k = 42;
      const damp = 0.94;
      for (let i = 0; i < this.waveN; i++) {
        const left = i > 0 ? this.waveY[i - 1] : this.waveY[i];
        const right = i < this.waveN - 1 ? this.waveY[i + 1] : this.waveY[i];
        const force = -k * this.waveY[i] + 18 * (left + right - 2 * this.waveY[i]);
        this.waveV[i] = (this.waveV[i] + force * dt) * damp;
      }
      for (let i = 0; i < this.waveN; i++) {
        this.waveY[i] += this.waveV[i] * dt;
      }
      const waveDrive = Math.sin(tank.simTime * (2.4 + tank.flow * 0.9)) * flowInfo.waveAmp * 0.35;
      this.waveV[this.waveN - 2] += waveDrive * dt * 16;

      for (let i = this.fx.length - 1; i >= 0; i--) {
        const p = this.fx[i];
        p.life -= dt * 1.1;
        p.y -= 22 * dt;
        if (p.life <= 0) this.fx.splice(i, 1);
      }

      for (let i = this.rings.length - 1; i >= 0; i--) {
        const r = this.rings[i];
        r.life -= dt * 1.8;
        r.r += (r.maxR - r.r) * Math.min(1, 6 * dt);
        if (r.life <= 0) this.rings.splice(i, 1);
      }

      for (let i = this.inkClouds.length - 1; i >= 0; i--) {
        const c = this.inkClouds[i];
        c.life -= dt * 0.45;
        c.r += (c.maxR - c.r) * Math.min(1, 1.8 * dt);
        c.y -= 5 * dt;
        if (c.life <= 0) this.inkClouds.splice(i, 1);
      }

      for (let i = this.wakes.length - 1; i >= 0; i--) {
        this.wakes[i].life -= dt * 1.9;
        if (this.wakes[i].life <= 0) this.wakes.splice(i, 1);
      }

      for (let i = this.bursts.length - 1; i >= 0; i--) {
        const b = this.bursts[i];
        b.life -= dt * 1.65;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.vx *= 0.94;
        b.vy *= 0.94;
        if (b.life <= 0) this.bursts.splice(i, 1);
      }

      // Drift ambient marine snow / plankton gently with tank current
      const driftDir = -(flowInfo.current * 14 + 3.5);
      const surfaceY = E.getWaterSurfaceY(tank);
      for (let i = 0; i < this._plankton.length; i++) {
        const pt = this._plankton[i];
        pt.x += (driftDir - pt.speed * 0.25) * dt;
        pt.y += Math.sin(tank.simTime * 0.9 + pt.phase) * 4.5 * dt;
        if (pt.x < -8) pt.x = D.LOGICAL_WIDTH + 8;
        if (pt.y < surfaceY + 14) pt.y = surfaceY + 16;
        if (pt.y > D.SAND_TOP_Y - 8) pt.y = D.SAND_TOP_Y - 10;
      }
    }

    _ensureSubstrateCache(substrateId) {
      if (this._cachedSubId === substrateId) return;
      this._cachedSubId = substrateId;
      const sub = D.getSubstrate(substrateId);
      const ctx = this._subCanvas.getContext('2d');
      const w = this._subCanvas.width;
      const h = this._subCanvas.height;
      ctx.clearRect(0, 0, w, h);

      ctx.beginPath();
      ctx.moveTo(0, 18);
      for (let x = 0; x <= w; x += 24) {
        const y = 16 + Math.sin(x * 0.011) * 5 + Math.cos(x * 0.025) * 3;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();

      const grad = ctx.createLinearGradient(0, 10, 0, h);
      grad.addColorStop(0, sub.baseColor);
      grad.addColorStop(1, sub.speckDark);
      ctx.fillStyle = grad;
      ctx.fill();

      let seed = 42;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return seed / 4294967296;
      };
      const count = substrateId === 'pebble_sand' ? 480 : 780;
      for (let i = 0; i < count; i++) {
        const x = rand() * w;
        const y = 18 + rand() * (h - 20);
        const r = substrateId === 'pebble_sand' ? (1.8 + rand() * 3.6) : (0.9 + rand() * 1.7);
        ctx.fillStyle = rand() < 0.5 ? sub.speckDark : sub.speckLight;
        ctx.globalAlpha = 0.48 + rand() * 0.35;
        ctx.beginPath();
        ctx.ellipse(x, y, r * 1.2, r * 0.8, rand() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    render(tank, selection) {
      const ctx = this.ctx;
      const cw = this.canvas.width;
      const ch = this.canvas.height;
      if (cw === 0 || ch === 0) return;

      ctx.save();
      ctx.scale(cw / D.LOGICAL_WIDTH, ch / D.LOGICAL_HEIGHT);
      this._renderScene(ctx, tank, selection);
      ctx.restore();
    }

    // Keep one distant landscape. Its seeded shapes remain stable across tank switches
    // and photos, without consuming random numbers from the simulation.
    _getBackdrop(biotope) {
      if (this._backdrop && this._backdropId === biotope) return this._backdrop;
      const canvas = this._backdrop || document.createElement('canvas');
      const W = D.LOGICAL_WIDTH;
      canvas.width = W;
      const floor = D.SAND_TOP_Y;
      canvas.height = floor + 16;
      const ctx = canvas.getContext('2d');
      let seed = 731;
      const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
      const kelp = biotope === 'kelp_forest';
      const abyss = biotope === 'deep_abyss';
      const pool = biotope === 'rockpool';

      function branch(x, y, angle, size, depth) {
        const endX = x + Math.sin(angle) * size;
        const endY = y - Math.cos(angle) * size;
        ctx.lineWidth = Math.max(3, size * 0.32);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(endX, endY);
        ctx.stroke();
        if (!depth) return;
        for (const side of [-1, 1]) {
          branch(endX, endY, angle * 0.64 + side * (0.2 + random() * 0.6),
            size * (0.6 + random() * 0.26), depth - 1);
        }
      }

      function frond(x, y, height) {
        const lean = random() * 60 - 30;
        ctx.beginPath();
        ctx.moveTo(x - 6, y);
        ctx.bezierCurveTo(x - 45, y - height * 0.45, x + 36, y - height * 0.65, x + lean, y - height);
        ctx.bezierCurveTo(x + 59, y - height * 0.65, x - 22, y - height * 0.45, x + 6, y);
        ctx.fill();
      }

      ctx.lineCap = 'round';
      for (let layer = 0; layer < 3; layer++) {
        const color = ['#0b4762', '#08334e', '#05243b'][layer];
        ctx.fillStyle = ctx.strokeStyle = color;
        const ridge = new Path2D();
        ridge.moveTo(0, floor + 16);
        for (let x = 0; x <= W; x += 8) {
          const edge = Math.pow(Math.abs(2 * x / W - 1), 3);
          const relief = edge * (abyss ? 245 : pool ? 85 : 145)
            + 18 * Math.sin(x / 50 + layer * 3) + 9 * Math.cos(x / 15) + random() * 12;
          const y = floor - (2 - layer) * 42 - relief;
          ridge.lineTo(x, y);
          if (x % 32 || random() < 0.28) continue;
          if (kelp || pool) {
            frond(x, y + 10, (pool ? 25 : 95) * (0.45 + edge * 2 + random()));
          } else if (!abyss && x % 96 === 0) {
            for (let n = 0; n < 5; n++) {
              ctx.beginPath();
              ctx.ellipse(x + (n % 2 ? 9 : -9), y - n * 8, 26 - n * 3, 6, n % 2 ? -0.22 : 0.22, 0, Math.PI * 2);
              ctx.fill();
            }
          } else if (!abyss) {
            branch(x, y + 8, random() - 0.5, 9 + random() * 13 + edge * 17, 4);
          }
        }
        ridge.lineTo(W, floor + 16);
        ctx.fill(ridge);
      }
      this._backdropId = biotope;
      this._backdrop = canvas;
      return canvas;
    }

    _renderScene(ctx, tank, selection) {
      const W = D.LOGICAL_WIDTH;
      const H = D.LOGICAL_HEIGHT;
      const light = D.getLight(tank.light);
      const surfaceY = E.getWaterSurfaceY(tank);
      const t = tank.simTime;

      // 1. Air gap above water surface
      ctx.fillStyle = light.id === 'off' ? '#040a10' : light.id === 'moonlight' ? '#0b1928' : '#1b3e52';
      ctx.fillRect(0, 0, W, surfaceY + 12);

      // 2. Water Column Gradient
      const waterGrad = ctx.createLinearGradient(0, surfaceY, 0, H);
      waterGrad.addColorStop(0, light.topColor);
      waterGrad.addColorStop(0.55, light.midColor);
      waterGrad.addColorStop(1, light.deepColor);

      ctx.beginPath();
      ctx.moveTo(0, surfaceY + this.waveY[0]);
      for (let i = 1; i < this.waveN; i++) {
        const x = (i / (this.waveN - 1)) * W;
        const y = surfaceY + this.waveY[i] + Math.sin(t * 1.7 + i * 0.35) * 1.6;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(W, H);
      ctx.lineTo(0, H);
      ctx.closePath();
      ctx.fillStyle = waterGrad;
      ctx.fill();

      ctx.save();
      ctx.clip();

      if (light.id !== 'off') {
        ctx.save();
        ctx.globalAlpha = light.id === 'day' ? 0.78 : light.id === 'moonlight' ? 0.22 : 0.45;
        ctx.drawImage(this._getBackdrop(tank.biotope), 0, 0);
        ctx.restore();
      }

      // 3. Volumetric Caustic Light Rays (adaptive count for smoother mobile frames)
      if (light.id !== 'off') {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        const glow = ctx.createRadialGradient(W * 0.43, surfaceY, 0, W * 0.43, surfaceY, W * 0.55);
        const tint = light.id === 'sunset' ? '255, 161, 89' : tank.biotope === 'kelp_forest' ? '108, 210, 124' : '44, 224, 215';
        glow.addColorStop(0, `rgba(${tint}, ${light.id === 'moonlight' ? 0.09 : 0.43})`);
        glow.addColorStop(1, `rgba(${tint}, 0)`);
        ctx.fillStyle = glow;
        ctx.fillRect(0, surfaceY - 12, W, H);
        const rayCount = this._cssW < 640 ? 4 : 6;
        const rayStep = (W - 170) / Math.max(1, rayCount - 1);
        for (let i = 0; i < rayCount; i++) {
          const rx = 85 + i * rayStep + Math.sin(t * 0.45 + i * 1.3) * 28;
          const rw = 22 + (i % 3) * 27 + 10 * Math.cos(t * 0.6 + i);
          const rayGrad = ctx.createLinearGradient(rx, surfaceY, rx + 95, D.SAND_TOP_Y);
          const alpha = light.id === 'day' ? 0.11 : light.id === 'sunset' ? 0.13 : light.id === 'actinic' ? 0.12 : 0.05;
          rayGrad.addColorStop(0, light.id === 'sunset' ? `rgba(255, 200, 145, ${alpha})` : `rgba(170, 238, 255, ${alpha})`);
          rayGrad.addColorStop(1, 'rgba(170, 238, 255, 0)');
          ctx.fillStyle = rayGrad;
          ctx.beginPath();
          ctx.moveTo(rx - rw * 0.4, surfaceY);
          ctx.lineTo(rx + rw * 0.6, surfaceY);
          ctx.lineTo(rx + rw * 1.4 + 90, D.SAND_TOP_Y);
          ctx.lineTo(rx - rw * 0.2 + 70, D.SAND_TOP_Y);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }

      // Ripples just under the surface follow the same wave nodes as the outline.
      if (light.id !== 'off') {
        ctx.strokeStyle = 'rgba(211, 254, 255, 0.28)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let i = 0; i < this.waveN; i++) {
          const x = i * W / (this.waveN - 1) + 9 * Math.sin(t + i);
          const y = surfaceY + this.waveY[i] + 7 + 5 * Math.sin(i * 9 + t);
          ctx.moveTo(x, y);
          ctx.lineTo(x + 12 + 9 * Math.sin(i * 3 + t), y + 0.8);
        }
        ctx.stroke();
      }

      // 4. Water Surface Meniscus Highlight
      ctx.beginPath();
      ctx.moveTo(0, surfaceY + this.waveY[0]);
      for (let i = 1; i < this.waveN; i++) {
        const x = (i / (this.waveN - 1)) * W;
        const y = surfaceY + this.waveY[i] + Math.sin(t * 1.7 + i * 0.35) * 1.6;
        ctx.lineTo(x, y);
      }
      ctx.strokeStyle = light.id === 'sunset' ? 'rgba(255, 224, 185, 0.55)' : 'rgba(182, 244, 255, 0.52)';
      ctx.lineWidth = 2.4;
      ctx.stroke();

      if (tank.nitrate > 20) {
        const haze = Math.min(0.18, (tank.nitrate - 20) * 0.004);
        ctx.fillStyle = `rgba(110, 165, 90, ${haze})`;
        ctx.fillRect(0, surfaceY, W, H - surfaceY);
      }

      // 5. Right-side Equipment
      this._drawEquipment(ctx, tank, surfaceY, t);

      // 6. Substrate Floor + Animated Sandbed Caustic Shimmer
      this._ensureSubstrateCache(tank.substrate);
      ctx.drawImage(this._subCanvas, 0, D.SAND_TOP_Y - 16);
      if (light.id !== 'off') {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        const shimmerCount = this._cssW < 640 ? 4 : 6;
        const sAlpha = light.id === 'day' ? 0.14 : light.id === 'sunset' ? 0.15 : light.id === 'actinic' ? 0.13 : 0.06;
        ctx.fillStyle = light.id === 'sunset' ? `rgba(255, 214, 165, ${sAlpha})` : `rgba(175, 240, 255, ${sAlpha})`;
        for (let i = 0; i < shimmerCount; i++) {
          const sx = 95 + i * ((W - 190) / Math.max(1, shimmerCount - 1)) + Math.sin(t * 0.75 + i * 1.4) * 34;
          const sy = D.SAND_TOP_Y + 14 + Math.cos(t * 0.55 + i * 1.9) * 8;
          const sw = 46 + Math.sin(t * 0.9 + i) * 12;
          ctx.beginPath();
          ctx.ellipse(sx, sy, sw, 6.5, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // 7. Hardscapes
      for (const h of tank.hardscapes) {
        this._drawHardscape(ctx, h, t, light, selection && selection.hardscapeId === h.id);
      }

      // 8. Sessile & Burrowing Organisms
      for (const c of tank.creatures) {
        const loc = D.getSpecies(c.speciesId).locomotion;
        if (loc === 'sessile' || loc === 'burrow') {
          this._drawCreature(ctx, c, t, light, selection && selection.creatureId === c.id);
        }
      }

      // 9. Food Particles
      for (const f of tank.foods) {
        this._drawFood(ctx, f);
      }

      // 10. Mobile Creatures
      const mobile = tank.creatures
        .filter(c => {
          const loc = D.getSpecies(c.speciesId).locomotion;
          return loc !== 'sessile' && loc !== 'burrow';
        })
        .sort((a, b) => a.y - b.y);

      // Predation visual telegraphing: stalking lock-on line & reticle + lunge wake trails
      for (const w of this.wakes) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, w.life * 0.65);
        const wg = ctx.createLinearGradient(w.x1, w.y1, w.x2, w.y2);
        wg.addColorStop(0, 'rgba(255, 255, 255, 0)');
        wg.addColorStop(1, w.color);
        ctx.strokeStyle = wg;
        ctx.lineWidth = 8 * w.life;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(w.x1, w.y1);
        ctx.lineTo(w.x2, w.y2);
        ctx.stroke();
        ctx.restore();
      }

      for (const c of mobile) {
        if ((c.state === 'stalking' || c.state === 'lunging') && c.targetId) {
          const prey = tank.creatures.find(o => o.id === c.targetId);
          if (prey) {
            ctx.save();
            const isLunging = c.state === 'lunging';
            ctx.strokeStyle = isLunging ? 'rgba(242, 108, 66, 0.78)' : 'rgba(229, 131, 89, 0.42)';
            ctx.lineWidth = isLunging ? 2.4 : 1.4;
            ctx.setLineDash(isLunging ? [8, 4] : [4, 5]);
            ctx.beginPath();
            ctx.moveTo(c.x, c.y);
            ctx.lineTo(prey.x, prey.y);
            ctx.stroke();
            ctx.setLineDash([]);

            // Subtle target lock-on ring around prey when stalking charge is high
            if ((c.huntCharge || 0) > 0.35 || isLunging) {
              const pulse = 18 + Math.sin(t * 10) * 3;
              ctx.strokeStyle = isLunging ? 'rgba(242, 108, 66, 0.85)' : 'rgba(229, 131, 89, 0.55)';
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.arc(prey.x, prey.y, pulse, 0, Math.PI * 2);
              ctx.stroke();
            }
            ctx.restore();
          }
        }
      }

      // Octopus ink clouds
      for (const ink of this.inkClouds) {
        const g = ctx.createRadialGradient(ink.x, ink.y, 2, ink.x, ink.y, ink.r);
        g.addColorStop(0, `rgba(18, 22, 30, ${ink.life * 0.72})`);
        g.addColorStop(0.6, `rgba(26, 34, 44, ${ink.life * 0.42})`);
        g.addColorStop(1, 'rgba(18, 22, 30, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(ink.x, ink.y, ink.r, 0, Math.PI * 2);
        ctx.fill();
      }

      for (const c of mobile) {
        this._drawCreature(ctx, c, t, light, selection && selection.creatureId === c.id);
      }

      // Shockwave & territorial clash rings
      for (const r of this.rings) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, r.life);
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Particle bursts (metamorphosis, strikes, cavitation)
      for (const b of this.bursts) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, b.life);
        ctx.fillStyle = b.color;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 11. O2 & Skimmer Bubbles + Ambient Marine Snow
      for (const b of tank.bubbles) {
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(215, 248, 255, ${b.alpha})`;
        ctx.lineWidth = 1.1;
        ctx.stroke();
        ctx.fillStyle = `rgba(235, 252, 255, ${b.alpha * 0.35})`;
        ctx.fill();
      }
      const maxPlankton = this._cssW < 640 ? 18 : 32;
      const snowColor = light.id === 'sunset' ? '255, 232, 200' : '212, 244, 255';
      for (let i = 0; i < maxPlankton; i++) {
        const pt = this._plankton[i];
        const twinkle = 0.65 + 0.35 * Math.sin(t * 1.4 + pt.phase);
        ctx.fillStyle = `rgba(${snowColor}, ${(pt.alpha * twinkle).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // 12. Bioluminescence / Actinic Fluorescence Glow Pass
      if (light.glowAlpha > 0.25) {
        this._drawGlowPass(ctx, tank, t, light);
      }

      // 13. Glass Algae Spots
      for (const alg of tank.glassAlgae) {
        const g = ctx.createRadialGradient(alg.x, alg.y, 1, alg.x, alg.y, alg.r);
        g.addColorStop(0, `rgba(92, 152, 72, ${alg.alpha})`);
        g.addColorStop(0.65, `rgba(74, 134, 62, ${alg.alpha * 0.65})`);
        g.addColorStop(1, 'rgba(74, 134, 62, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(alg.x, alg.y, alg.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // 14. Active Tool Overlays
      this._drawToolOverlay(ctx, tank, surfaceY, t);

      // 15. FX floating texts
      for (const p of this.fx) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.font = '600 14px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = p.kind === 'warn' ? '#ffb38a' : p.kind === 'good' ? '#9ff5e2' : '#eef9ff';
        ctx.fillText(p.text, p.x, p.y);
        ctx.restore();
      }

      // Subtle rimless front glass vertical sheen
      const sheen = ctx.createLinearGradient(0, 0, 50, H);
      sheen.addColorStop(0, 'rgba(255, 255, 255, 0.08)');
      sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = sheen;
      ctx.fillRect(0, 0, 48, H);

      ctx.restore();
    }

    _drawEquipment(ctx, tank, surfaceY, t) {
      const W = D.LOGICAL_WIDTH;
      ctx.save();
      ctx.fillStyle = 'rgba(20, 32, 42, 0.65)';
      roundRectPath(ctx, W - 34, surfaceY + 42, 26, 28, 6);
      ctx.fill();
      if (tank.flow > 0) {
        ctx.strokeStyle = 'rgba(130, 225, 240, 0.35)';
        ctx.lineWidth = 1.4;
        for (let i = 0; i < tank.flow; i++) {
          const offset = ((t * (25 + tank.flow * 16) + i * 16) % 44);
          ctx.beginPath();
          ctx.arc(W - 40 - offset, surfaceY + 56, 8 + i * 3, Math.PI * 0.75, Math.PI * 1.25);
          ctx.stroke();
        }
      }

      if (tank.skimmerOn) {
        ctx.fillStyle = 'rgba(170, 225, 240, 0.12)';
        ctx.strokeStyle = 'rgba(180, 230, 245, 0.28)';
        ctx.lineWidth = 1.2;
        roundRectPath(ctx, W - 38, surfaceY + 86, 26, 220, 6);
        ctx.fill();
        ctx.stroke();

        const cupFill = E.clamp(tank.skimmerLoad / 100, 0, 1);
        ctx.fillStyle = `rgba(145, 130, 82, ${0.35 + cupFill * 0.45})`;
        ctx.fillRect(W - 36, surfaceY + 88 + (1 - cupFill) * 26, 22, cupFill * 26);
      }
      ctx.restore();
    }

    _drawHardscape(ctx, h, t, light, isSelected) {
      const def = D.getHardscape(h.type);
      ctx.save();
      ctx.translate(h.x, h.y);
      if (h.flipped) ctx.scale(-1, 1);

      if (isSelected) {
        ctx.strokeStyle = 'rgba(120, 236, 245, 0.85)';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(-def.w / 2 - 6, -def.h / 2 - 6, def.w + 12, def.h + 12);
        ctx.setLineDash([]);
      }

      if (h.type === 'live_rock') {
        ctx.fillStyle = '#6c686e';
        ctx.beginPath();
        ctx.moveTo(-58, 38);
        ctx.bezierCurveTo(-64, -8, -32, -46, -2, -42);
        ctx.bezierCurveTo(28, -48, 60, -14, 58, 38);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = '#878189';
        ctx.beginPath();
        ctx.ellipse(-10, -22, 28, 12, -0.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#8a5270';
        ctx.beginPath();
        ctx.ellipse(24, -10, 14, 8, 0.3, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#25262e';
        ctx.beginPath();
        ctx.ellipse(-18, 14, 15, 12, 0.1, 0, Math.PI * 2);
        ctx.ellipse(22, 18, 11, 9, -0.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (h.type === 'reef_arch') {
        ctx.fillStyle = '#6b6562';
        ctx.beginPath();
        ctx.moveTo(-84, 56);
        ctx.bezierCurveTo(-88, -10, -45, -62, 0, -60);
        ctx.bezierCurveTo(48, -60, 86, -8, 84, 56);
        ctx.lineTo(44, 56);
        ctx.bezierCurveTo(42, 6, 22, -20, 0, -20);
        ctx.bezierCurveTo(-24, -20, -42, 6, -44, 56);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = '#877f7b';
        ctx.beginPath();
        ctx.ellipse(-14, -42, 34, 9, -0.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#8d5370';
        ctx.beginPath();
        ctx.ellipse(38, -24, 16, 8, 0.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (h.type === 'sunken_wood') {
        ctx.fillStyle = '#4e3c2f';
        ctx.beginPath();
        ctx.moveTo(-76, 42);
        ctx.lineTo(-56, -24);
        ctx.lineTo(-34, -20);
        ctx.lineTo(-42, 22);
        ctx.lineTo(52, 8);
        ctx.lineTo(76, 42);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = '#695140';
        ctx.lineWidth = 8;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-18, 36);
        ctx.quadraticCurveTo(-8, -16, 12, -44);
        ctx.moveTo(22, 36);
        ctx.quadraticCurveTo(32, -8, 48, -32);
        ctx.stroke();

        ctx.fillStyle = '#3f6e52';
        ctx.beginPath();
        ctx.ellipse(10, -40, 10, 5, 0.2, 0, Math.PI * 2);
        ctx.ellipse(-42, -22, 12, 6, -0.3, 0, Math.PI * 2);
        ctx.fill();
      } else if (h.type === 'giant_clam') {
        ctx.fillStyle = '#d9d0be';
        ctx.beginPath();
        ctx.moveTo(-48, 22);
        ctx.quadraticCurveTo(0, -28, 48, 22);
        ctx.quadraticCurveTo(0, 32, -48, 22);
        ctx.fill();
        ctx.strokeStyle = '#afa38d';
        ctx.lineWidth = 2;
        for (let r = -3; r <= 3; r++) {
          ctx.beginPath();
          ctx.moveTo(0, 26);
          ctx.lineTo(r * 13, 4 + Math.abs(r) * 3);
          ctx.stroke();
        }
        ctx.fillStyle = '#258a99';
        ctx.beginPath();
        ctx.ellipse(0, 15, 28, 5, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (h.type === 'hydro_vent') {
        ctx.fillStyle = '#2d3138';
        ctx.beginPath();
        ctx.moveTo(-48, 50);
        ctx.lineTo(-26, -42);
        ctx.lineTo(18, -46);
        ctx.lineTo(48, 50);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = '#3c424b';
        ctx.beginPath();
        ctx.moveTo(10, 50);
        ctx.lineTo(22, -16);
        ctx.lineTo(38, -12);
        ctx.lineTo(50, 50);
        ctx.closePath();
        ctx.fill();

        const pulse = 0.55 + Math.sin(t * 2.5) * 0.25;
        ctx.fillStyle = `rgba(235, 130, 65, ${pulse})`;
        ctx.beginPath();
        ctx.ellipse(-4, -42, 13, 5, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }

    _drawFood(ctx, f) {
      ctx.save();
      ctx.translate(f.x, f.y);
      if (f.type === 'algae_flake') {
        ctx.fillStyle = '#6db85c';
        ctx.beginPath();
        ctx.ellipse(0, 0, 4.5, 2.2, f.seed, 0, Math.PI * 2);
        ctx.fill();
      } else if (f.type === 'brine_shrimp') {
        ctx.fillStyle = '#f5a96b';
        ctx.beginPath();
        ctx.arc(0, 0, 2.8, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = '#e07a68';
        roundRectPath(ctx, -4.5, -3.5, 9, 7, 2.5);
        ctx.fill();
      }
      ctx.restore();
    }

    _drawCreature(ctx, c, t, light, isSelected) {
      ctx.save();
      ctx.translate(c.x, c.y);

      // Elder aura
      if ((c.growth || 0) >= 100) {
        const g = ctx.createRadialGradient(0, 0, 4, 0, 0, 32 * c.scale);
        g.addColorStop(0, 'rgba(63, 182, 201, 0.24)');
        g.addColorStop(1, 'rgba(63, 182, 201, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, 32 * c.scale, 0, Math.PI * 2);
        ctx.fill();
      }

      // Boxfish toxin defense aura
      if (c.toxinTimer > 0) {
        const g = ctx.createRadialGradient(0, 0, 6, 0, 0, 36 * c.scale);
        g.addColorStop(0, 'rgba(245, 203, 56, 0.34)');
        g.addColorStop(1, 'rgba(245, 203, 56, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, 36 * c.scale, 0, Math.PI * 2);
        ctx.fill();
      }

      // Stalking charge arc around predator
      if (c.state === 'stalking' && (c.huntCharge || 0) > 0.05) {
        ctx.strokeStyle = 'rgba(229, 131, 89, 0.75)';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(0, 0, 28 * c.scale, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * c.huntCharge);
        ctx.stroke();
      }

      if (isSelected) {
        ctx.beginPath();
        ctx.arc(0, 0, 34 * c.scale, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(130, 240, 250, 0.9)';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Subtle translucency for newborn hatchlings
      if ((c.growth || 0) < 15) {
        ctx.globalAlpha = 0.88;
      }

      ctx.scale((c.dir || 1) * c.scale, c.scale);
      this.drawSpeciesShape(ctx, c.speciesId, c.phase || t * 4, light, c.seed || 0, c);
      ctx.restore();

      // Compact status indicator above creature
      if (c.state === 'lunging') {
        ctx.save();
        ctx.fillStyle = '#ff6b4a';
        ctx.font = 'bold 15px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('⚡', c.x, c.y - 28 * c.scale);
        ctx.restore();
      } else if (c.state === 'stalking') {
        ctx.save();
        ctx.fillStyle = '#e58359';
        ctx.font = 'bold 14px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('!', c.x, c.y - 28 * c.scale);
        ctx.restore();
      } else if (c.state === 'chasing') {
        ctx.save();
        ctx.fillStyle = '#e58359';
        ctx.font = 'bold 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('⚔', c.x, c.y - 26 * c.scale);
        ctx.restore();
      } else if (c.warnings && c.warnings.length > 0 && c.comfort < 55) {
        ctx.save();
        ctx.fillStyle = '#e58359';
        ctx.font = 'bold 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('•', c.x, c.y - 24 * c.scale);
        ctx.restore();
      }
    }

    drawSpeciesShape(ctx, speciesId, phase, light, seed, creature) {
      const sp = D.getSpecies(speciesId);
      const p = sp.palette;
      const sway = Math.sin(phase) * 0.14;
      const gVal = creature && typeof creature.growth === 'number' ? creature.growth : 80;
      const gRatio = E.clamp(gVal / 100, 0, 1);

      if (speciesId === 'sea_anemone') {
        ctx.fillStyle = p.base;
        ctx.beginPath();
        ctx.ellipse(0, 12, 24, 10, 0, 0, Math.PI * 2);
        ctx.fill();
        const tentacleCount = Math.round(9 + gRatio * 7);
        for (let i = 0; i < tentacleCount; i++) {
          const ang = -Math.PI + (i / Math.max(1, tentacleCount - 1)) * Math.PI;
          const len = (18 + gRatio * 8) + (i % 3) * 5;
          const tipX = Math.cos(ang) * len + Math.sin(phase * 0.5 + i) * 5;
          const tipY = 6 + Math.sin(ang) * len * 0.85 - 8;
          ctx.strokeStyle = p.base;
          ctx.lineWidth = 5;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(Math.cos(ang) * 10, 6);
          ctx.quadraticCurveTo(tipX * 0.5, tipY * 0.5 - 6, tipX, tipY);
          ctx.stroke();
          ctx.fillStyle = p.tip;
          ctx.beginPath();
          ctx.arc(tipX, tipY, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = p.mouth;
        ctx.beginPath();
        ctx.ellipse(0, 6, 7, 3.5, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'staghorn_coral') {
        const glow = light && (light.id === 'actinic' || light.id === 'moonlight');
        ctx.strokeStyle = glow ? p.glow : p.body;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const allBranches = [
          [0, 14, 0, -28],
          [0, -4, -22, -32],
          [0, -10, 24, -36],
          [-12, -18, -28, -44],
          [14, -24, 30, -48],
          [0, 2, -30, -14],
          [0, 4, 28, -16]
        ];
        const visibleCount = Math.max(3, Math.round(3 + gRatio * 4));
        ctx.lineWidth = 7.5;
        for (let i = 0; i < visibleCount; i++) {
          const [x1, y1, x2, y2] = allBranches[i];
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.fillStyle = glow ? '#b7fff0' : p.polyp;
          ctx.beginPath();
          ctx.arc(x2, y2, 3, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (speciesId === 'brain_coral') {
        const glow = light && (light.id === 'actinic' || light.id === 'moonlight');
        const puff = 1 + Math.sin(phase * 0.35) * 0.04;
        const rx = (22 + gRatio * 8) * puff;
        const ry = (16 + gRatio * 5) * puff;
        ctx.fillStyle = glow ? p.glow : p.body;
        ctx.beginPath();
        ctx.ellipse(0, 4, rx, ry, 0, Math.PI, 0);
        ctx.quadraticCurveTo(rx, 14, 0, 13);
        ctx.quadraticCurveTo(-rx, 14, -rx, 4);
        ctx.fill();
        // Labyrinth ridges
        ctx.strokeStyle = glow ? '#ff9b5e' : p.groove;
        ctx.lineWidth = 2.8;
        ctx.lineCap = 'round';
        const ridgeCount = Math.round(3 + gRatio * 3);
        for (let i = 0; i < ridgeCount; i++) {
          const yOff = -ry * 0.55 + (i / ridgeCount) * (ry * 1.05);
          const span = rx * (0.65 - Math.abs(yOff) / (ry * 2.2));
          ctx.beginPath();
          ctx.moveTo(-span, yOff + 4);
          ctx.bezierCurveTo(-span * 0.4, yOff - 3, span * 0.4, yOff + 10, span, yOff + 3);
          ctx.stroke();
        }
      } else if (speciesId === 'tube_worm') {
        // Calcareous tube base
        ctx.fillStyle = p.tube;
        ctx.beginPath();
        ctx.moveTo(-6, 16);
        ctx.lineTo(-4, -4);
        ctx.lineTo(4, -4);
        ctx.lineTo(6, 16);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#8b7d6b';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.ellipse(0, -4, 4.5, 2, 0, 0, Math.PI * 2);
        ctx.stroke();

        const retracted = creature && creature.retractTimer > 0;
        if (!retracted) {
          // Twin spiral Christmas-tree radioles
          const tiers = Math.round(3 + gRatio * 2);
          [-6, 6].forEach((cx, side) => {
            for (let tIdx = 0; tIdx < tiers; tIdx++) {
              const ty = -8 - tIdx * 5.2;
              const rad = (10 - tIdx * 1.6) * (0.85 + gRatio * 0.25);
              ctx.strokeStyle = side === 0 ? p.crown1 : p.crown2;
              ctx.lineWidth = 2.6;
              ctx.beginPath();
              ctx.moveTo(cx - rad + Math.sin(phase * 0.6 + tIdx) * 2, ty);
              ctx.quadraticCurveTo(cx, ty - 3, cx + rad + Math.sin(phase * 0.6 + tIdx) * 2, ty);
              ctx.stroke();
            }
            ctx.fillStyle = p.tip;
            ctx.beginPath();
            ctx.arc(cx, -8 - tiers * 5.2, 2.0, 0, Math.PI * 2);
            ctx.fill();
          });
        }
      } else if (speciesId === 'sea_fan') {
        const swayX = Math.sin(phase * 0.45) * 6;
        const height = 42 + gRatio * 26;
        ctx.strokeStyle = p.branch;
        ctx.lineCap = 'round';
        ctx.lineWidth = 4.2;
        ctx.beginPath();
        ctx.moveTo(0, 14);
        ctx.quadraticCurveTo(swayX * 0.4, -height * 0.4, swayX, -height);
        ctx.stroke();
        // Fan lattice branches
        const twigs = Math.round(5 + gRatio * 4);
        for (let i = 1; i <= twigs; i++) {
          const frac = i / (twigs + 1);
          const by = 12 - frac * height;
          const bx = swayX * frac;
          const spread = (14 + Math.sin(frac * Math.PI) * (18 + gRatio * 10));
          ctx.lineWidth = 2.4;
          ctx.strokeStyle = i % 2 === 0 ? p.highlight : p.branch;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.quadraticCurveTo(bx - spread * 0.6, by - 8, bx - spread, by - 14);
          ctx.moveTo(bx, by);
          ctx.quadraticCurveTo(bx + spread * 0.6, by - 8, bx + spread, by - 14);
          ctx.stroke();
          ctx.fillStyle = p.polyp;
          ctx.beginPath();
          ctx.arc(bx - spread, by - 14, 1.8, 0, Math.PI * 2);
          ctx.arc(bx + spread, by - 14, 1.8, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (speciesId === 'giant_kelp') {
        const blades = [-14, 0, 15];
        for (let b = 0; b < blades.length; b++) {
          const bx = blades[b];
          const height = (85 + gRatio * 95) + (b === 1 ? 28 : 0);
          ctx.strokeStyle = b === 1 ? p.highlight : p.blade;
          ctx.lineWidth = 9;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(bx, 12);
          for (let y = 0; y <= height; y += 22) {
            const wx = bx + Math.sin(phase * 0.4 + y * 0.03 + b) * (8 + y * 0.06);
            ctx.lineTo(wx, 12 - y);
          }
          ctx.stroke();
          ctx.fillStyle = p.bladder;
          for (let y = 32; y < height - 15; y += 38) {
            const wx = bx + Math.sin(phase * 0.4 + y * 0.03 + b) * (8 + y * 0.06);
            ctx.beginPath();
            ctx.arc(wx + 5, 12 - y, 3.2, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (speciesId === 'clownfish') {
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(-13, 0);
        ctx.lineTo(-22, -8 + sway * 16);
        ctx.lineTo(-22, 8 + sway * 16);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(0, 0, 15, 9.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(-2, -9, 7, 3.2, -0.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.outline;
        ctx.lineWidth = 4.6;
        [5, -3, -11].forEach(bx => {
          ctx.beginPath();
          ctx.moveTo(bx, -8);
          ctx.quadraticCurveTo(bx + 2, 0, bx, 8);
          ctx.stroke();
        });
        ctx.strokeStyle = p.stripe;
        ctx.lineWidth = 2.8;
        [5, -3, -11].forEach(bx => {
          ctx.beginPath();
          ctx.moveTo(bx, -7.5);
          ctx.quadraticCurveTo(bx + 2, 0, bx, 7.5);
          ctx.stroke();
        });
        ctx.fillStyle = '#0e161d';
        ctx.beginPath();
        ctx.arc(9.5, -2, 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(10, -2.5, 0.7, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'blue_tang') {
        ctx.fillStyle = p.tail;
        ctx.beginPath();
        ctx.moveTo(-16, 0);
        ctx.lineTo(-28, -9 + sway * 18);
        ctx.lineTo(-25, 0);
        ctx.lineTo(-28, 9 + sway * 18);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(0, 0, 19, 12, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.mark;
        ctx.beginPath();
        ctx.moveTo(-14, -4);
        ctx.quadraticCurveTo(2, -11, 8, -3);
        ctx.quadraticCurveTo(0, 3, -14, 3);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.tail;
        ctx.beginPath();
        ctx.ellipse(2, 3, 5, 2.6, 0.3 + sway, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0c1622';
        ctx.beginPath();
        ctx.arc(12, -2.5, 2, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'blue_chromis') {
        // Forked shimmering tail
        ctx.fillStyle = p.tail;
        ctx.beginPath();
        ctx.moveTo(-10, 0);
        ctx.lineTo(-20, -7 + sway * 16);
        ctx.lineTo(-16, 0);
        ctx.lineTo(-20, 7 + sway * 16);
        ctx.closePath();
        ctx.fill();
        // Iridescent sea-green body
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(0, 0, 12.5, 6.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.back;
        ctx.beginPath();
        ctx.ellipse(0, -3.5, 10, 2.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.belly;
        ctx.beginPath();
        ctx.ellipse(1, 3.2, 8.5, 2.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0c1820';
        ctx.beginPath();
        ctx.arc(7.5, -1.2, 1.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'emperor_angel') {
        const isAdult = gVal >= 55;
        // Yellow/blue tail
        ctx.fillStyle = isAdult ? p.stripe : p.juvRing;
        ctx.beginPath();
        ctx.moveTo(-15, 0);
        ctx.lineTo(-24, -9 + sway * 14);
        ctx.lineTo(-24, 9 + sway * 14);
        ctx.closePath();
        ctx.fill();
        // Tall regal disc body
        ctx.fillStyle = isAdult ? p.body : p.juvBg;
        ctx.beginPath();
        ctx.ellipse(0, 0, 18, 14.5, 0, 0, Math.PI * 2);
        ctx.fill();

        if (!isAdult) {
          // Iconic juvenile concentric cyan-white rings!
          ctx.strokeStyle = p.juvRing;
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.arc(-5, 0, 4.2, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(-5, 0, 8.2, -1.2, 1.2);
          ctx.stroke();
          ctx.strokeStyle = p.juvRing;
          ctx.beginPath();
          ctx.arc(-5, 0, 12.2, -1.1, 1.1);
          ctx.stroke();
        } else {
          // Iconic adult golden horizontal stripes & dark eye mask!
          ctx.strokeStyle = p.stripe;
          ctx.lineWidth = 2.2;
          [-8, -4, 0, 4, 8].forEach(sy => {
            ctx.beginPath();
            ctx.moveTo(-13, sy);
            ctx.lineTo(10, sy - 2);
            ctx.stroke();
          });
          // Black regal eye mask
          ctx.fillStyle = p.mask;
          ctx.beginPath();
          ctx.ellipse(10.5, -2.5, 3.2, 7.5, 0.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#0c1620';
        ctx.beginPath();
        ctx.arc(11, -3, 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(11.6, -3.5, 0.7, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'boxfish') {
        const isAdult = gVal >= 70;
        const bodyCol = isAdult ? p.adultBody : p.juvBody;
        // Tiny fluttering tail
        ctx.fillStyle = p.fin;
        ctx.beginPath();
        ctx.moveTo(-11, 0);
        ctx.lineTo(-18, -5 + sway * 18);
        ctx.lineTo(-18, 5 + sway * 18);
        ctx.closePath();
        ctx.fill();
        // Adorable rounded cube body
        ctx.fillStyle = bodyCol;
        roundRectPath(ctx, -12, -10, 24, 20, 7);
        ctx.fill();
        // Polka dots
        ctx.fillStyle = p.spot;
        [[-6, -5], [0, -6], [-4, 3], [3, 4], [-8, 1], [6, 1]].forEach(([sx, sy]) => {
          ctx.beginPath();
          ctx.arc(sx, sy, 1.7, 0, Math.PI * 2);
          ctx.fill();
        });
        // Pouty little lips & big eye
        ctx.fillStyle = '#d48d28';
        ctx.beginPath();
        ctx.ellipse(12.5, 1, 2.2, 2.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#141820';
        ctx.beginPath();
        ctx.arc(7.5, -3.5, 2.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(8.2, -4.1, 0.8, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'green_turtle') {
        const stroke = Math.sin(phase) * 0.45;
        // Rear flippers
        ctx.fillStyle = p.skin;
        ctx.beginPath();
        ctx.ellipse(-18, 4, 7, 3.2, -0.3 + stroke * 0.4, 0, Math.PI * 2);
        ctx.fill();
        // Front paddling flipper (behind)
        ctx.beginPath();
        ctx.ellipse(6, -11, 12, 4.2, -0.6 - stroke, 0, Math.PI * 2);
        ctx.fill();
        // Head
        ctx.beginPath();
        ctx.ellipse(20, -2, 7.5, 5.2, -0.1, 0, Math.PI * 2);
        ctx.fill();
        // Carapace shell
        ctx.fillStyle = p.shell;
        ctx.beginPath();
        ctx.ellipse(-2, -1, 18, 11.5, 0, 0, Math.PI * 2);
        ctx.fill();
        // Hexagonal shell plates
        ctx.strokeStyle = p.pattern;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.ellipse(-2, -2, 11, 6.5, 0, 0, Math.PI * 2);
        ctx.moveTo(-12, -2);
        ctx.lineTo(8, -2);
        ctx.stroke();
        // Front paddling flipper (foreground)
        ctx.fillStyle = p.skin;
        ctx.beginPath();
        ctx.ellipse(5, 10, 13, 4.6, 0.55 + stroke, 0, Math.PI * 2);
        ctx.fill();
        // Eye
        ctx.fillStyle = '#121820';
        ctx.beginPath();
        ctx.arc(23, -3.5, 1.6, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'dumbo_octopus') {
        const flap = Math.sin(phase * 1.4) * 0.45;
        // Cute ear-like fins
        ctx.fillStyle = p.ear;
        ctx.beginPath();
        ctx.ellipse(-11, -11, 8, 4.2, -0.45 + flap, 0, Math.PI * 2);
        ctx.ellipse(11, -11, 8, 4.2, 0.45 - flap, 0, Math.PI * 2);
        ctx.fill();
        // Umbrella webbed skirt
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.arc(0, -4, 13, Math.PI, 0);
        ctx.quadraticCurveTo(15, 10, 8, 12);
        ctx.quadraticCurveTo(4, 7, 0, 12);
        ctx.quadraticCurveTo(-4, 7, -8, 12);
        ctx.quadraticCurveTo(-15, 10, -13, -4);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = p.rim;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        // Big glossy cute eyes
        ctx.fillStyle = '#181e28';
        ctx.beginPath();
        ctx.arc(4, -2, 2.2, 0, Math.PI * 2);
        ctx.arc(-4, -2, 2.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(4.7, -2.7, 0.8, 0, Math.PI * 2);
        ctx.arc(-3.3, -2.7, 0.8, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'moon_jelly') {
        const pulse = Math.sin(phase) * 0.16;
        const rx = 18 * (1 + pulse);
        const ry = 13 * (1 - pulse * 0.6);
        ctx.strokeStyle = p.tentacle;
        ctx.lineWidth = 1.4;
        ctx.globalAlpha = 0.65;
        for (let i = -3; i <= 3; i++) {
          ctx.beginPath();
          ctx.moveTo(i * 4, 2);
          ctx.quadraticCurveTo(i * 5 + Math.sin(phase + i) * 7, 18, i * 4.5 + Math.cos(phase + i) * 6, 33);
          ctx.stroke();
        }
        ctx.globalAlpha = 0.55;
        ctx.fillStyle = p.bell;
        ctx.beginPath();
        ctx.ellipse(0, -2, rx, ry, 0, Math.PI, 0);
        ctx.quadraticCurveTo(rx, 4, 0, 3);
        ctx.quadraticCurveTo(-rx, 4, -rx, -2);
        ctx.fill();
        ctx.globalAlpha = 0.8;
        ctx.strokeStyle = p.core;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(-4, -5, 2.6, 0, Math.PI * 2);
        ctx.arc(4, -5, 2.6, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (speciesId === 'seahorse') {
        ctx.strokeStyle = p.body;
        ctx.lineWidth = 5.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(2, -16);
        ctx.bezierCurveTo(10, -6, 10, 6, 0, 14);
        ctx.bezierCurveTo(-8, 22, -6, 29, 1, 26);
        ctx.stroke();
        ctx.fillStyle = p.belly;
        ctx.beginPath();
        ctx.ellipse(4, 1, 5.5, 9, 0.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.arc(2, -18, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillRect(6, -19.5, 9, 3);
        ctx.fillStyle = p.fin;
        ctx.beginPath();
        ctx.ellipse(-4, -2 + Math.sin(phase * 3) * 1.5, 4, 5.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#181c22';
        ctx.beginPath();
        ctx.arc(4, -19, 1.3, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'cleaner_shrimp') {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(10, -2);
        ctx.quadraticCurveTo(22, -14 + sway * 14, 30, -18);
        ctx.moveTo(10, 0);
        ctx.quadraticCurveTo(24, 6 - sway * 12, 32, 2);
        ctx.stroke();
        ctx.strokeStyle = p.leg;
        ctx.lineWidth = 1.4;
        for (let i = -2; i <= 2; i++) {
          ctx.beginPath();
          ctx.moveTo(i * 4, 3);
          ctx.lineTo(i * 4 - 2, 11 + Math.sin(phase + i) * 2);
          ctx.stroke();
        }
        ctx.fillStyle = p.red;
        ctx.beginPath();
        ctx.ellipse(0, 0, 13, 5.5, -0.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.stripe;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(-10, -1);
        ctx.lineTo(10, -1);
        ctx.stroke();
        ctx.fillStyle = '#111820';
        ctx.beginPath();
        ctx.arc(9, -2, 1.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'pistol_shrimp') {
        // Long feelers
        ctx.strokeStyle = '#f7efe0';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(10, -2);
        ctx.quadraticCurveTo(20, -11 + sway * 10, 26, -13);
        ctx.stroke();
        // Banded body
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(-2, 0, 13, 5.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.band;
        ctx.lineWidth = 3.2;
        [-8, -1, 5].forEach(bx => {
          ctx.beginPath();
          ctx.moveTo(bx, -5.5);
          ctx.lineTo(bx, 5.5);
          ctx.stroke();
        });
        // Oversized snapping pistol claw!
        ctx.fillStyle = p.claw;
        ctx.beginPath();
        ctx.ellipse(15, 2, 7.5, 4.8, 0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#11161d';
        ctx.beginPath();
        ctx.arc(8.5, -2.5, 1.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'triggerfish') {
        // Bold geometric Picasso Triggerfish
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(-15, 0);
        ctx.lineTo(-24, -7 + sway * 14);
        ctx.lineTo(-24, 7 + sway * 14);
        ctx.closePath();
        ctx.fill();
        // Diamond body
        ctx.beginPath();
        ctx.moveTo(19, 1);
        ctx.quadraticCurveTo(4, -14, -15, -3);
        ctx.lineTo(-15, 4);
        ctx.quadraticCurveTo(3, 14, 19, 1);
        ctx.closePath();
        ctx.fill();
        // Cream belly & bold diagonal Picasso stripes
        ctx.fillStyle = p.belly;
        ctx.beginPath();
        ctx.ellipse(2, 6, 12, 5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.stripe;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(-6, -8);
        ctx.lineTo(-1, 6);
        ctx.moveTo(-12, -2);
        ctx.lineTo(-6, 5);
        ctx.stroke();
        ctx.strokeStyle = p.accent;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(16, 1);
        ctx.lineTo(3, 5);
        ctx.stroke();
        ctx.strokeStyle = p.blue;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(4, -8);
        ctx.lineTo(10, -2);
        ctx.stroke();
        ctx.fillStyle = '#121820';
        ctx.beginPath();
        ctx.arc(7, -5, 1.9, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'hermit_crab') {
        ctx.strokeStyle = p.leg;
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        for (let i = -1; i <= 2; i++) {
          ctx.beginPath();
          ctx.moveTo(i * 4 + 2, 4);
          ctx.lineTo(i * 6 + 6, 11 + Math.sin(phase + i * 1.4) * 2);
          ctx.stroke();
        }
        ctx.fillStyle = p.shell;
        ctx.beginPath();
        ctx.ellipse(-3, -2, 13, 9.5, -0.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.shellStripe;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(-5, -3, 6, 0.2, Math.PI * 1.6);
        ctx.stroke();
        ctx.fillStyle = '#16202a';
        ctx.beginPath();
        ctx.arc(10, 0, 1.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'sea_urchin') {
        ctx.strokeStyle = p.spine;
        ctx.lineWidth = 1.8;
        for (let i = 0; i < 20; i++) {
          const ang = (i / 20) * Math.PI * 2 + Math.sin(phase * 0.2) * 0.04;
          const len = 18 + (i % 2) * 4;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(ang) * len, Math.sin(ang) * len);
          ctx.stroke();
        }
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.arc(0, 0, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.band;
        ctx.beginPath();
        ctx.arc(0, -3, 3.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'red_starfish') {
        ctx.fillStyle = p.body;
        ctx.beginPath();
        for (let i = 0; i < 10; i++) {
          const ang = (i / 10) * Math.PI * 2 - Math.PI / 2;
          const r = i % 2 === 0 ? 17 : 6.5;
          const x = Math.cos(ang) * r;
          const y = Math.sin(ang) * r;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.pore;
        ctx.beginPath();
        ctx.arc(0, 0, 2.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'damselfish') {
        ctx.fillStyle = p.tail;
        ctx.beginPath();
        ctx.moveTo(-12, 0);
        ctx.lineTo(-20, -7 + sway * 16);
        ctx.lineTo(-20, 7 + sway * 16);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(0, 0, 14, 8.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.fin;
        ctx.beginPath();
        ctx.ellipse(-2, -7.5, 8, 2.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0e161d';
        ctx.beginPath();
        ctx.arc(8.5, -2, 1.7, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'bicolor_blenny') {
        ctx.fillStyle = p.tail;
        ctx.beginPath();
        ctx.ellipse(-6, 0, 13, 6.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(-16, 0);
        ctx.lineTo(-24, -6 + sway * 14);
        ctx.lineTo(-24, 6 + sway * 14);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.head;
        ctx.beginPath();
        ctx.ellipse(6, 0, 10, 7.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.eye;
        ctx.beginPath();
        ctx.arc(10.5, -2, 2.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0e141c';
        ctx.beginPath();
        ctx.arc(11, -2, 1.0, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'lionfish') {
        ctx.strokeStyle = p.stripe;
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        for (let i = -4; i <= 4; i++) {
          const ang = -Math.PI / 2 + i * 0.22 + sway * 0.4;
          ctx.beginPath();
          ctx.moveTo(i * 2, -4);
          ctx.lineTo(Math.cos(ang) * 28, Math.sin(ang) * 28);
          ctx.stroke();
        }
        for (let i = -2; i <= 2; i++) {
          ctx.beginPath();
          ctx.moveTo(4, 4);
          ctx.lineTo(4 + i * 6, 22 + Math.sin(phase + i) * 3);
          ctx.stroke();
        }
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(0, 0, 19, 10, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.stripe;
        ctx.lineWidth = 2.4;
        [-10, -3, 4, 10].forEach(bx => {
          ctx.beginPath();
          ctx.moveTo(bx, -9);
          ctx.lineTo(bx - 1, 9);
          ctx.stroke();
        });
        ctx.fillStyle = '#121820';
        ctx.beginPath();
        ctx.arc(12, -2, 2, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'reef_shark') {
        // Sleek Blacktip Reef Shark
        const tailSwing = sway * 24;
        // Asymmetric heterocercal shark tail with black tip
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(-22, 0);
        ctx.lineTo(-37, -13 + tailSwing);
        ctx.lineTo(-31, 0);
        ctx.lineTo(-34, 8 + tailSwing);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.tip;
        ctx.beginPath();
        ctx.moveTo(-33, -9 + tailSwing * 0.8);
        ctx.lineTo(-37, -13 + tailSwing);
        ctx.lineTo(-32, -5 + tailSwing * 0.6);
        ctx.closePath();
        ctx.fill();
        // Dorsal fin with iconic black tip
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(-5, -7);
        ctx.lineTo(1, -20);
        ctx.lineTo(8, -7);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.tip;
        ctx.beginPath();
        ctx.moveTo(-1, -15);
        ctx.lineTo(1, -20);
        ctx.lineTo(4, -14);
        ctx.closePath();
        ctx.fill();
        // Torpedo body & white belly
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(2, 0, 26, 8.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.belly;
        ctx.beginPath();
        ctx.ellipse(4, 3.6, 21, 4.2, 0, 0, Math.PI * 2);
        ctx.fill();
        // Pectoral fin
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(8, 4);
        ctx.lineTo(-2, 16);
        ctx.lineTo(14, 6);
        ctx.closePath();
        ctx.fill();
        // Gill slits & eye
        ctx.strokeStyle = 'rgba(20, 30, 40, 0.45)';
        ctx.lineWidth = 1.1;
        [10, 12.5, 15].forEach(gx => {
          ctx.beginPath();
          ctx.moveTo(gx, -2);
          ctx.lineTo(gx - 0.5, 3);
          ctx.stroke();
        });
        ctx.fillStyle = '#0e141c';
        ctx.beginPath();
        ctx.arc(20, -2, 1.8, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'leaf_scorpion') {
        // Gently rocking Leaf Scorpionfish
        const rock = Math.sin(phase * 0.7) * 0.12;
        ctx.rotate(rock);
        // Ragged leaf-like dorsal crest
        ctx.fillStyle = p.fin;
        ctx.beginPath();
        ctx.moveTo(-14, -4);
        ctx.lineTo(-10, -15);
        ctx.lineTo(-4, -11);
        ctx.lineTo(2, -16);
        ctx.lineTo(8, -10);
        ctx.lineTo(12, -4);
        ctx.closePath();
        ctx.fill();
        // Tail
        ctx.beginPath();
        ctx.moveTo(-13, 0);
        ctx.lineTo(-22, -6 + sway * 10);
        ctx.lineTo(-22, 6 + sway * 10);
        ctx.closePath();
        ctx.fill();
        // Flat leaf body
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(0, 0, 15, 10, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.spot;
        [[-5, -2], [2, 3], [-2, 4]].forEach(([sx, sy]) => {
          ctx.beginPath();
          ctx.arc(sx, sy, 2.4, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.fillStyle = '#181410';
        ctx.beginPath();
        ctx.arc(9.5, -2.5, 1.8, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'moray_eel') {
        const pts = [];
        for (let i = 0; i < 8; i++) {
          const px = 18 - i * 8.5;
          const py = Math.sin(phase * 0.8 + i * 0.75) * (3 + i * 0.9);
          pts.push([px, py]);
        }
        ctx.strokeStyle = p.body;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 12;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.stroke();

        ctx.fillStyle = p.spot;
        for (let i = 0; i < pts.length - 1; i++) {
          ctx.beginPath();
          ctx.arc(pts[i][0] - 2, pts[i][1] + (i % 2 === 0 ? -2 : 2), 2.8, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = p.nose;
        ctx.beginPath();
        ctx.arc(pts[0][0] + 5, pts[0][1] - 1, 1.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#14191e';
        ctx.beginPath();
        ctx.arc(pts[0][0] + 1, pts[0][1] - 2.5, 1.6, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'anglerfish') {
        const isLuring = creature && creature.state === 'stalking';
        const glow = isLuring ? 1.0 : (light ? Math.max(0.45, light.glowAlpha) : 0.8);
        ctx.fillStyle = 'rgba(130, 145, 165, 0.55)';
        ctx.beginPath();
        ctx.moveTo(-16, 0);
        ctx.lineTo(-27, -8 + sway * 12);
        ctx.lineTo(-27, 8 + sway * 12);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(-1, 1, 19, 14, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.belly;
        ctx.beginPath();
        ctx.ellipse(-2, 6, 13, 7, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = p.tooth;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(8, 4);
        ctx.lineTo(19, 1);
        ctx.stroke();

        ctx.strokeStyle = '#6c7d96';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(8, -10);
        ctx.quadraticCurveTo(22, -26, 26, -12 + Math.sin(phase * 0.7) * 3);
        ctx.stroke();

        const lx = 26;
        const ly = -12 + Math.sin(phase * 0.7) * 3;
        ctx.fillStyle = `rgba(125, 249, 232, ${glow})`;
        ctx.beginPath();
        ctx.arc(lx, ly, isLuring ? 5.6 + Math.sin(phase * 3) * 1.4 : 4.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#c8d6e0';
        ctx.beginPath();
        ctx.arc(10, -4, 1.6, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'mandarinfish') {
        ctx.fillStyle = p.fin;
        ctx.beginPath();
        ctx.moveTo(-13, 0);
        ctx.lineTo(-22, -7 + sway * 14);
        ctx.lineTo(-22, 7 + sway * 14);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(-2, -8, 9, 4, -0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(0, 0, 15, 8.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.stripe;
        ctx.lineWidth = 2.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-9, -4);
        ctx.quadraticCurveTo(-2, 4, 4, -4);
        ctx.moveTo(-6, 4);
        ctx.quadraticCurveTo(2, -1, 9, 3);
        ctx.stroke();
        ctx.fillStyle = p.stripe;
        ctx.beginPath();
        ctx.ellipse(2, 4, 5, 2.8, 0.35 + sway, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0e161d';
        ctx.beginPath();
        ctx.arc(9.5, -2, 1.8, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'manta_ray') {
        const flap = Math.sin(phase) * 7;
        ctx.strokeStyle = p.body;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(-14, 1);
        ctx.quadraticCurveTo(-28, 3 + sway * 12, -38, 0);
        ctx.stroke();
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(20, 0);
        ctx.quadraticCurveTo(4, -14 - flap, -15, -3);
        ctx.quadraticCurveTo(-18, 1, -15, 5);
        ctx.quadraticCurveTo(4, 15 + flap * 0.8, 20, 0);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.spot;
        [[-2, -4], [5, -2], [-7, 2], [2, 4], [-1, 0]].forEach(([sx, sy]) => {
          ctx.beginPath();
          ctx.arc(sx, sy, 2.2, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.fillStyle = '#121b22';
        ctx.beginPath();
        ctx.arc(12, -2, 1.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'nautilus') {
        ctx.strokeStyle = p.tentacle;
        ctx.lineWidth = 1.6;
        for (let i = -3; i <= 3; i++) {
          ctx.beginPath();
          ctx.moveTo(8, i * 2 + 2);
          ctx.quadraticCurveTo(17, i * 3 + Math.sin(phase + i) * 3, 24, i * 3.2 + 2);
          ctx.stroke();
        }
        ctx.fillStyle = p.shell;
        ctx.beginPath();
        ctx.arc(-2, -1, 15, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.stripe;
        ctx.lineWidth = 2.4;
        for (let i = 0; i < 6; i++) {
          const ang = -Math.PI * 0.85 + i * 0.36;
          ctx.beginPath();
          ctx.moveTo(-2, -1);
          ctx.lineTo(-2 + Math.cos(ang) * 14, -1 + Math.sin(ang) * 14);
          ctx.stroke();
        }
        ctx.fillStyle = '#2d241e';
        ctx.beginPath();
        ctx.arc(-2, -1, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#11161c';
        ctx.beginPath();
        ctx.arc(9, -2, 2.0, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'mantis_shrimp') {
        ctx.fillStyle = p.tail;
        ctx.beginPath();
        ctx.ellipse(-18, 2, 7, 4.5, -0.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.leg;
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        for (let i = -2; i <= 2; i++) {
          ctx.beginPath();
          ctx.moveTo(i * 4.5, 4);
          ctx.lineTo(i * 4.5 + 3, 12 + Math.sin(phase + i) * 2.2);
          ctx.stroke();
        }
        ctx.fillStyle = p.leg;
        ctx.beginPath();
        ctx.arc(14, 5, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.body;
        for (let s = -2; s <= 2; s++) {
          ctx.beginPath();
          ctx.ellipse(s * 5.2, Math.abs(s) * 0.4, 6.2, 5.2, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#3fb6c9';
        ctx.beginPath();
        ctx.arc(14, -5, 2.5, 0, Math.PI * 2);
        ctx.arc(10, -6, 2.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'pufferfish') {
        const puffed = creature && creature.puffedTimer > 0;
        const rx = puffed ? 22 : 15;
        const ry = puffed ? 21 : 11;
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(-rx + 2, 0);
        ctx.lineTo(-rx - 9, -6 + sway * 16);
        ctx.lineTo(-rx - 9, 6 + sway * 16);
        ctx.closePath();
        ctx.fill();
        if (puffed) {
          ctx.strokeStyle = p.belly;
          ctx.lineWidth = 1.8;
          for (let i = 0; i < 16; i++) {
            const ang = (i / 16) * Math.PI * 2;
            ctx.beginPath();
            ctx.moveTo(Math.cos(ang) * (rx - 2), Math.sin(ang) * (ry - 2));
            ctx.lineTo(Math.cos(ang) * (rx + 6), Math.sin(ang) * (ry + 6));
            ctx.stroke();
          }
        }
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.belly;
        ctx.beginPath();
        ctx.ellipse(1, ry * 0.36, rx * 0.78, ry * 0.52, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.spot;
        [[-6, -4], [0, -6], [5, -3]].forEach(([sx, sy]) => {
          ctx.beginPath();
          ctx.arc(sx, sy, 1.8, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.fillStyle = '#121820';
        ctx.beginPath();
        ctx.arc(rx * 0.56, -3, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(rx * 0.56 + 0.8, -3.7, 0.9, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'octopus') {
        const camou = creature && (creature.state === 'stalking' || creature.state === 'hiding');
        const mainColor = camou ? p.camo : p.body;
        ctx.strokeStyle = mainColor;
        ctx.lineWidth = 3.8;
        ctx.lineCap = 'round';
        for (let i = -3; i <= 3; i++) {
          const bx = i * 3.5;
          const tipX = bx * 2.2 + Math.sin(phase + i * 0.9) * 8;
          const tipY = 20 + Math.cos(phase + i) * 4;
          ctx.beginPath();
          ctx.moveTo(bx, 4);
          ctx.quadraticCurveTo(bx * 1.4, 13, tipX, tipY);
          ctx.stroke();
        }
        ctx.fillStyle = mainColor;
        ctx.beginPath();
        ctx.ellipse(-2, -6, 13, 12, -0.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.sucker;
        ctx.beginPath();
        ctx.arc(5, -2, 3.0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#14191e';
        ctx.fillRect(3.5, -2.7, 3.2, 1.4);
      } else if (speciesId === 'bubble_coral') {
        const isBright = !light || light.photoBoost >= 0.7;
        const glow = light && (light.id === 'actinic' || light.id === 'moonlight');
        const puff = isBright ? (1 + Math.sin(phase * 0.4) * 0.06) : 0.62;
        ctx.fillStyle = p.base;
        ctx.beginPath();
        ctx.ellipse(0, 12, 20, 7, 0, 0, Math.PI * 2);
        ctx.fill();
        const vesicles = [
          [-14, 2, 7.5], [-6, -5, 8.2], [4, -6, 8.4], [14, 1, 7.2],
          [-10, 6, 6.8], [0, 2, 8.0], [10, 6, 6.8], [-2, -12, 6.4], [8, -11, 6.2]
        ];
        const count = Math.max(5, Math.round(5 + gRatio * 4));
        for (let i = 0; i < count; i++) {
          const [vx, vy, vr] = vesicles[i];
          const r = vr * puff;
          ctx.fillStyle = glow ? p.glow : p.body;
          ctx.beginPath();
          ctx.arc(vx * puff, vy * puff + 3, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = p.bubble;
          ctx.globalAlpha = 0.65;
          ctx.beginPath();
          ctx.arc(vx * puff - r * 0.28, vy * puff + 3 - r * 0.28, r * 0.38, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      } else if (speciesId === 'feather_duster') {
        ctx.fillStyle = p.tube;
        ctx.beginPath();
        ctx.moveTo(-5, 18);
        ctx.quadraticCurveTo(-4, 2, -3.5, -10);
        ctx.lineTo(3.5, -10);
        ctx.quadraticCurveTo(4, 2, 5, 18);
        ctx.closePath();
        ctx.fill();
        const retracted = creature && creature.retractTimer > 0;
        if (!retracted) {
          const rays = Math.round(12 + gRatio * 6);
          const rad = 16 + gRatio * 7;
          for (let i = 0; i < rays; i++) {
            const ang = -Math.PI + (i / (rays - 1)) * Math.PI;
            const sw = Math.sin(phase * 0.6 + i * 0.4) * 3.2;
            const ex = Math.cos(ang) * rad + sw;
            const ey = -12 + Math.sin(ang) * (rad * 0.82);
            ctx.strokeStyle = i % 2 === 0 ? p.feather1 : p.feather2;
            ctx.lineWidth = 2.5;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(0, -10);
            ctx.quadraticCurveTo(ex * 0.5, ey * 0.6 - 6, ex, ey);
            ctx.stroke();
          }
          ctx.fillStyle = p.core;
          ctx.beginPath();
          ctx.arc(0, -11, 3.6, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (speciesId === 'sea_pen') {
        const glow = light && (light.id === 'actinic' || light.id === 'moonlight' || light.id === 'off');
        const swayX = Math.sin(phase * 0.5) * 5;
        const h = 42 + gRatio * 24;
        ctx.strokeStyle = glow ? p.glow : p.stem;
        ctx.lineWidth = 3.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(0, 16);
        ctx.quadraticCurveTo(swayX * 0.4, -h * 0.4, swayX, -h);
        ctx.stroke();
        const leaves = Math.round(7 + gRatio * 5);
        for (let i = 1; i <= leaves; i++) {
          const frac = i / (leaves + 1);
          const by = 6 - frac * h;
          const bx = swayX * frac;
          const span = Math.sin(frac * Math.PI) * (15 + gRatio * 6);
          ctx.strokeStyle = glow ? p.glow : p.plume;
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx - span, by - 5);
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + span, by - 5);
          ctx.stroke();
        }
      } else if (speciesId === 'moorish_idol') {
        ctx.strokeStyle = p.white;
        ctx.lineWidth = 2.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(2, -13);
        ctx.bezierCurveTo(-6, -28, -22, -26 + sway * 24, -36, -12 + sway * 32);
        ctx.stroke();
        ctx.fillStyle = p.black;
        ctx.beginPath();
        ctx.moveTo(-13, 0);
        ctx.lineTo(-24, -8 + sway * 16);
        ctx.lineTo(-20, 0);
        ctx.lineTo(-24, 8 + sway * 16);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.white;
        ctx.beginPath();
        ctx.ellipse(0, 0, 15, 14.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.gold;
        ctx.beginPath();
        ctx.ellipse(-5, 0, 7, 13, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.black;
        ctx.fillRect(3, -13.5, 6.2, 27);
        ctx.fillRect(-12, -10.5, 5.2, 21);
        ctx.fillStyle = p.white;
        ctx.beginPath();
        ctx.moveTo(12, -4);
        ctx.lineTo(22, 0);
        ctx.lineTo(12, 4);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.snout;
        ctx.beginPath();
        ctx.ellipse(15.5, -1, 3.2, 1.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(8.5, -4, 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0c1218';
        ctx.beginPath();
        ctx.arc(9, -4, 1.0, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'ribbon_eel') {
        const pts = [];
        for (let i = 0; i < 9; i++) {
          const px = 20 - i * 8.2;
          const py = Math.sin(phase * 1.1 + i * 0.72) * (3.5 + i * 1.05);
          pts.push([px, py]);
        }
        ctx.strokeStyle = p.fin;
        ctx.lineWidth = 6.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1] - 3.5);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1] - 3.2);
        ctx.stroke();
        ctx.strokeStyle = p.body;
        ctx.lineWidth = 7.5;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.stroke();
        ctx.fillStyle = p.jaw;
        ctx.beginPath();
        ctx.ellipse(pts[0][0] + 6, pts[0][1] + 1, 4.5, 2.2, 0.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#121820';
        ctx.beginPath();
        ctx.arc(pts[0][0] + 2, pts[0][1] - 2, 1.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'nudi_chromodoris') {
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(0, 2, 15, 7.2 + Math.sin(phase) * 0.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.rim;
        ctx.lineWidth = 2.0;
        ctx.stroke();
        ctx.strokeStyle = p.stripe;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(-10, 1);
        ctx.quadraticCurveTo(0, -2, 10, 1);
        ctx.moveTo(-8, 4.5);
        ctx.quadraticCurveTo(0, 6.5, 8, 4.5);
        ctx.stroke();
        ctx.strokeStyle = p.gill;
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(9, -1);
        ctx.lineTo(13, -7);
        ctx.moveTo(7, -1);
        ctx.lineTo(9.5, -7.5);
        ctx.stroke();
        ctx.fillStyle = p.gill;
        for (let i = -1; i <= 1; i++) {
          ctx.beginPath();
          ctx.arc(-9 + i * 2.4, -3.5 + Math.abs(i), 2.3, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (speciesId === 'leafy_seadragon') {
        ctx.strokeStyle = p.body;
        ctx.lineWidth = 4.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(14, -10);
        ctx.bezierCurveTo(6, -16, -2, -2, -10, 4);
        ctx.bezierCurveTo(-18, 10, -24, 6, -28, 12);
        ctx.stroke();
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(14, -10);
        ctx.lineTo(25, -11);
        ctx.stroke();
        const fronds = [
          [6, -12, -0.7], [-2, -4, -1.1], [-10, 4, 0.9], [-18, 8, 1.3], [2, 2, 1.1], [-14, -2, -0.9]
        ];
        ctx.fillStyle = p.leaf;
        for (let i = 0; i < fronds.length; i++) {
          const [fx, fy, fa] = fronds[i];
          ctx.save();
          ctx.translate(fx, fy);
          ctx.rotate(fa + Math.sin(phase * 0.8 + i) * 0.25);
          ctx.beginPath();
          ctx.ellipse(7, 0, 8, 3.2, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        ctx.fillStyle = '#181e18';
        ctx.beginPath();
        ctx.arc(15.5, -11, 1.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'comb_jelly') {
        const pulse = 1 + Math.sin(phase) * 0.08;
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(0, 0, 12 * pulse, 17 / pulse, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(210, 248, 255, 0.55)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        const hueBase = (phase * 45) % 360;
        [-6, 0, 6].forEach((cx, idx) => {
          ctx.strokeStyle = `hsl(${(hueBase + idx * 65) % 360}, 95%, 70%)`;
          ctx.lineWidth = 2.2;
          ctx.setLineDash([2.5, 2.5]);
          ctx.beginPath();
          ctx.moveTo(cx, -12);
          ctx.quadraticCurveTo(cx * 1.4, 0, cx, 12);
          ctx.stroke();
        });
        ctx.setLineDash([]);
      } else if (speciesId === 'harlequin_shrimp') {
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(-2, 1, 13, 6.2, -0.08, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(13, -3 + sway * 10, 7.5, 4.4, -0.35, 0, Math.PI * 2);
        ctx.ellipse(12, 5 - sway * 10, 7.2, 4.2, 0.35, 0, Math.PI * 2);
        ctx.fill();
        [[-8, 0], [-1, -2], [3, 2], [13, -3 + sway * 10], [12, 5 - sway * 10]].forEach(([sx, sy]) => {
          ctx.fillStyle = p.spot;
          ctx.beginPath();
          ctx.arc(sx, sy, 2.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = p.rim;
          ctx.lineWidth = 0.9;
          ctx.stroke();
        });
        ctx.fillStyle = '#141820';
        ctx.beginPath();
        ctx.arc(7, -3.5, 1.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'royal_gramma') {
        ctx.fillStyle = p.back;
        ctx.beginPath();
        ctx.moveTo(-12, 0);
        ctx.lineTo(-22, -7 + sway * 16);
        ctx.lineTo(-22, 7 + sway * 16);
        ctx.closePath();
        ctx.fill();
        const grad = ctx.createLinearGradient(-14, 0, 14, 0);
        grad.addColorStop(0, p.back);
        grad.addColorStop(0.45, p.back);
        grad.addColorStop(0.6, p.front);
        grad.addColorStop(1, p.front);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(0, 0, 15, 7.6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.stripe;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(13, 0);
        ctx.lineTo(6, -6);
        ctx.stroke();
        ctx.fillStyle = '#0e141c';
        ctx.beginPath();
        ctx.arc(9.5, -2, 1.7, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'frogfish') {
        const isLuring = creature && creature.state === 'stalking';
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(0, 2, 16, 13, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.patch;
        ctx.beginPath();
        ctx.ellipse(-6, -2, 6, 5, 0.3, 0, Math.PI * 2);
        ctx.ellipse(5, 4, 5.5, 4.5, -0.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.wart;
        ctx.beginPath();
        ctx.ellipse(4, 13, 6.5, 3.2, 0.35 + Math.sin(phase) * 0.25, 0, Math.PI * 2);
        ctx.fill();
        const lx = 19 + Math.sin(phase * (isLuring ? 4 : 1.2)) * 4;
        const ly = -12 + Math.cos(phase * (isLuring ? 4 : 1.2)) * 3;
        ctx.strokeStyle = p.body;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(11, -8);
        ctx.quadraticCurveTo(16, -20, lx, ly);
        ctx.stroke();
        ctx.fillStyle = p.lure;
        ctx.beginPath();
        ctx.arc(lx, ly, isLuring ? 4.2 : 2.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#181410';
        ctx.beginPath();
        ctx.arc(10, -2, 1.8, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'barracuda_juv') {
        const tailSwing = sway * 20;
        ctx.fillStyle = p.back;
        ctx.beginPath();
        ctx.moveTo(-22, 0);
        ctx.lineTo(-34, -9 + tailSwing);
        ctx.lineTo(-29, 0);
        ctx.lineTo(-34, 9 + tailSwing);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(2, 0, 26, 5.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.back;
        ctx.beginPath();
        ctx.ellipse(2, -2.6, 23, 2.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.belly;
        ctx.beginPath();
        ctx.ellipse(3, 2.4, 21, 2.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.stripe;
        ctx.lineWidth = 1.6;
        [-12, -5, 2, 9].forEach(bx => {
          ctx.beginPath();
          ctx.moveTo(bx, -4.5);
          ctx.lineTo(bx - 1.5, 0.5);
          ctx.stroke();
        });
        ctx.fillStyle = '#0e161d';
        ctx.beginPath();
        ctx.arc(19, -1.2, 1.8, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'sun_coral') {
        const isBloom = !light || light.id !== 'day';
        ctx.fillStyle = p.base;
        ctx.beginPath();
        ctx.ellipse(0, 12, 22, 8.5, 0, 0, Math.PI * 2);
        ctx.fill();
        const cups = [[-13, 4], [-5, -3], [5, -4], [13, 4], [0, 6]];
        const vis = Math.max(3, Math.round(3 + gRatio * 2));
        for (let i = 0; i < vis; i++) {
          const [cx, cy] = cups[i];
          ctx.fillStyle = p.base;
          ctx.beginPath();
          ctx.arc(cx, cy, 5.4, 0, Math.PI * 2);
          ctx.fill();
          const petalLen = isBloom ? (8 + gRatio * 3.5) : 3.5;
          const petals = 8;
          ctx.strokeStyle = isBloom ? p.petal : p.base;
          ctx.lineWidth = isBloom ? 2.2 : 1.6;
          ctx.lineCap = 'round';
          for (let k = 0; k < petals; k++) {
            const ang = (k / petals) * Math.PI * 2 + Math.sin(phase * 0.6 + i) * 0.12;
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + Math.cos(ang) * petalLen, cy + Math.sin(ang) * petalLen);
            ctx.stroke();
          }
          ctx.fillStyle = p.center;
          ctx.beginPath();
          ctx.arc(cx, cy, isBloom ? 3.2 : 2.0, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (speciesId === 'flame_scallop') {
        ctx.fillStyle = p.shell;
        ctx.beginPath();
        ctx.ellipse(0, 7, 17, 10, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#a89f90';
        ctx.beginPath();
        ctx.ellipse(0, 2, 16, 7.5, 0, Math.PI, 0);
        ctx.fill();
        ctx.fillStyle = p.mantle;
        ctx.beginPath();
        ctx.ellipse(0, 4, 13, 4.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.mantle;
        ctx.lineWidth = 2.0;
        ctx.lineCap = 'round';
        for (let i = -4; i <= 4; i++) {
          const tx = i * 3.2;
          const sw = Math.sin(phase * 1.2 + i * 0.7) * 4;
          ctx.beginPath();
          ctx.moveTo(tx, 3);
          ctx.quadraticCurveTo(tx + sw * 0.6, -5, tx + sw, -10 - (i % 2) * 3);
          ctx.stroke();
        }
        const sparkOn = Math.sin(phase * 3.2) > 0.35;
        if (sparkOn) {
          ctx.strokeStyle = p.spark;
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.moveTo(-10, 4);
          ctx.quadraticCurveTo(0, 1 + Math.sin(phase * 8) * 1.8, 10, 4);
          ctx.stroke();
        }
      } else if (speciesId === 'feather_star') {
        const arms = Math.round(7 + gRatio * 4);
        ctx.lineCap = 'round';
        for (let i = 0; i < arms; i++) {
          const ang = -Math.PI + 0.15 + (i / Math.max(1, arms - 1)) * (Math.PI - 0.3);
          const len = 24 + gRatio * 14 + (i % 2) * 5;
          const sw = Math.sin(phase * 0.55 + i * 0.6) * 6;
          const ex = Math.cos(ang) * len + sw;
          const ey = 8 + Math.sin(ang) * len;
          ctx.strokeStyle = i % 2 === 0 ? p.arm : p.feather;
          ctx.lineWidth = 2.8;
          ctx.beginPath();
          ctx.moveTo(0, 10);
          ctx.quadraticCurveTo(ex * 0.45, ey * 0.5, ex, ey);
          ctx.stroke();
          ctx.fillStyle = p.tip;
          ctx.beginPath();
          ctx.arc(ex, ey, 2.0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = p.arm;
        ctx.beginPath();
        ctx.arc(0, 10, 5, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'yellow_tang') {
        ctx.fillStyle = p.fin;
        ctx.beginPath();
        ctx.moveTo(-14, 0);
        ctx.lineTo(-24, -8 + sway * 16);
        ctx.lineTo(-21, 0);
        ctx.lineTo(-24, 8 + sway * 16);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(19, 1);
        ctx.quadraticCurveTo(4, -15, -14, -4);
        ctx.lineTo(-14, 4);
        ctx.quadraticCurveTo(4, 15, 19, 1);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = p.spine;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(-14, 0);
        ctx.lineTo(-9, 0);
        ctx.stroke();
        ctx.fillStyle = '#121820';
        ctx.beginPath();
        ctx.arc(10.5, -2.5, 1.9, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'cleaner_wrasse') {
        ctx.fillStyle = p.tail;
        ctx.beginPath();
        ctx.moveTo(-12, 0);
        ctx.lineTo(-21, -5.5 + sway * 14);
        ctx.lineTo(-21, 5.5 + sway * 14);
        ctx.closePath();
        ctx.fill();
        const grad = ctx.createLinearGradient(-13, 0, 14, 0);
        grad.addColorStop(0, p.tail);
        grad.addColorStop(0.55, p.body);
        grad.addColorStop(1, p.body);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(0, 0, 14, 5.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.stripe;
        ctx.beginPath();
        ctx.moveTo(12, -1);
        ctx.lineTo(-15, -3.5);
        ctx.lineTo(-15, 3.5);
        ctx.lineTo(12, 1.2);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#0c1620';
        ctx.beginPath();
        ctx.arc(9.5, -1.2, 1.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'garden_eel') {
        ctx.fillStyle = 'rgba(205, 192, 164, 0.72)';
        ctx.beginPath();
        ctx.ellipse(0, 12, 10, 3.6, 0, 0, Math.PI * 2);
        ctx.fill();
        const retracted = creature && creature.retractTimer > 0;
        const height = retracted ? 5 : (28 + gRatio * 20);
        const leanX = retracted ? 0 : (7 + Math.sin(phase * 0.7) * 4.5);
        ctx.strokeStyle = p.body;
        ctx.lineWidth = 5.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(0, 11);
        ctx.quadraticCurveTo(leanX * 0.4, 11 - height * 0.55, leanX, 11 - height);
        ctx.stroke();
        if (!retracted) {
          ctx.fillStyle = p.spot;
          for (let i = 1; i <= 4; i++) {
            const frac = i / 5;
            const sx = leanX * frac;
            const sy = 11 - height * frac;
            ctx.beginPath();
            ctx.arc(sx, sy, 1.2, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.fillStyle = p.ring;
          ctx.beginPath();
          ctx.arc(leanX * 0.65, 11 - height * 0.65, 2.3, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = p.body;
          ctx.beginPath();
          ctx.ellipse(leanX + 2.5, 11 - height, 4.2, 2.8, 0.1, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#141820';
          ctx.beginPath();
          ctx.arc(leanX + 4.2, 11 - height - 0.8, 1.2, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (speciesId === 'cowfish') {
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(-12, 0);
        ctx.lineTo(-24, -6 + sway * 16);
        ctx.lineTo(-24, 6 + sway * 16);
        ctx.closePath();
        ctx.fill();
        roundRectPath(ctx, -13, -9, 25, 18, 6);
        ctx.fill();
        ctx.strokeStyle = p.horn;
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(10, -7);
        ctx.lineTo(19, -11);
        ctx.moveTo(10, -4);
        ctx.lineTo(18, -7);
        ctx.moveTo(-11, 7);
        ctx.lineTo(-17, 10);
        ctx.stroke();
        ctx.fillStyle = p.spot;
        [[-5, -4], [1, -4], [-2, 3], [5, 2], [-8, 1]].forEach(([sx, sy]) => {
          ctx.beginPath();
          ctx.arc(sx, sy, 1.7, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.fillStyle = '#121820';
        ctx.beginPath();
        ctx.arc(8.5, -2.5, 2.0, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'blue_glaucus') {
        const flap = Math.sin(phase * 1.1) * 0.22;
        const wingPairs = [[8, 13], [0, 11], [-8, 8.5]];
        ctx.strokeStyle = p.wing;
        ctx.lineCap = 'round';
        wingPairs.forEach(([wx, len]) => {
          [-1, 1].forEach(side => {
            for (let r = -1; r <= 1; r++) {
              const ang = side * (Math.PI * 0.45 + r * 0.25 + flap);
              ctx.lineWidth = 2.1;
              ctx.beginPath();
              ctx.moveTo(wx, 0);
              ctx.lineTo(wx + Math.cos(ang) * len * 0.65, Math.sin(ang) * len);
              ctx.stroke();
            }
          });
        });
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(15, 0);
        ctx.quadraticCurveTo(4, -5.5, -18, 0);
        ctx.quadraticCurveTo(4, 5.5, 15, 0);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = p.stripe;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(11, 0);
        ctx.lineTo(-14, 0);
        ctx.stroke();
      } else if (speciesId === 'giant_isopod') {
        ctx.strokeStyle = p.segment;
        ctx.lineWidth = 1.6;
        for (let i = -2; i <= 2; i++) {
          ctx.beginPath();
          ctx.moveTo(i * 5, 5);
          ctx.lineTo(i * 5 + 2, 11 + Math.sin(phase + i) * 1.6);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.moveTo(13, 1);
        ctx.quadraticCurveTo(21, -5, 25, -2);
        ctx.stroke();
        ctx.fillStyle = p.shell;
        ctx.beginPath();
        ctx.ellipse(0, 0, 17, 8.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.segment;
        ctx.lineWidth = 1.7;
        [-10, -5, 0, 5, 10].forEach(sx => {
          ctx.beginPath();
          ctx.moveTo(sx, -7.5);
          ctx.quadraticCurveTo(sx - 2, 0, sx, 7.5);
          ctx.stroke();
        });
        ctx.fillStyle = p.eye;
        ctx.beginPath();
        ctx.ellipse(12.5, -2, 2.2, 1.5, -0.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'flame_angel') {
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(-12, 0);
        ctx.lineTo(-21, -7.5 + sway * 15);
        ctx.lineTo(-21, 7.5 + sway * 15);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(0, 0, 15.5, 11.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.rim;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(-2, 0, 11.8, -Math.PI * 0.72, -Math.PI * 0.28);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(-2, 0, 11.8, Math.PI * 0.28, Math.PI * 0.72);
        ctx.stroke();
        ctx.strokeStyle = p.stripe;
        ctx.lineWidth = 2.6;
        [-6, -1, 4].forEach(bx => {
          ctx.beginPath();
          ctx.moveTo(bx, -8.5);
          ctx.lineTo(bx - 1, 8.5);
          ctx.stroke();
        });
        ctx.fillStyle = '#0e141c';
        ctx.beginPath();
        ctx.arc(9.5, -2.2, 1.8, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'dottyback') {
        ctx.fillStyle = p.bottom;
        ctx.beginPath();
        ctx.moveTo(-11, 0);
        ctx.lineTo(-19, -6 + sway * 15);
        ctx.lineTo(-19, 6 + sway * 15);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(0, 0, 13.5, 6.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.top;
        ctx.beginPath();
        ctx.ellipse(0, -1, 13.4, 5.8, 0, Math.PI, 0);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.eye;
        ctx.beginPath();
        ctx.arc(8.5, -1.6, 1.6, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'blue_ring_octo') {
        const alert = (creature && (creature.state === 'stalking' || creature.state === 'lunging' || creature.toxinTimer > 0))
          || (light && light.glowAlpha > 0.5);
        const baseCol = alert ? p.alert : p.body;
        ctx.strokeStyle = baseCol;
        ctx.lineWidth = 3.6;
        ctx.lineCap = 'round';
        for (let i = -3; i <= 3; i++) {
          const bx = i * 3.2;
          const tipX = bx * 2.1 + Math.sin(phase + i * 0.9) * 7;
          const tipY = 18 + Math.cos(phase + i) * 3.5;
          ctx.beginPath();
          ctx.moveTo(bx, 3);
          ctx.quadraticCurveTo(bx * 1.4, 11, tipX, tipY);
          ctx.stroke();
        }
        ctx.fillStyle = baseCol;
        ctx.beginPath();
        ctx.ellipse(-1, -5, 12, 10.5, -0.2, 0, Math.PI * 2);
        ctx.fill();
        const ringPos = [[-6, -8], [2, -9], [-2, -2], [-9, 8], [7, 9]];
        ringPos.forEach(([rx, ry]) => {
          ctx.strokeStyle = alert ? p.ring : p.dark;
          ctx.lineWidth = alert ? 2.0 : 1.3;
          ctx.beginPath();
          ctx.arc(rx, ry, 2.5, 0, Math.PI * 2);
          ctx.stroke();
        });
        ctx.fillStyle = '#14191e';
        ctx.beginPath();
        ctx.arc(5, -2.5, 1.8, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'vampire_squid') {
        const flap = Math.sin(phase * 1.1) * 0.38;
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(-10, -10, 7.5, 3.6, -0.4 + flap, 0, Math.PI * 2);
        ctx.ellipse(10, -10, 7.5, 3.6, 0.4 - flap, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.cloak;
        ctx.beginPath();
        ctx.arc(0, -3, 14, Math.PI, 0);
        ctx.quadraticCurveTo(18, 12, 11, 15);
        ctx.quadraticCurveTo(5, 9, 0, 15);
        ctx.quadraticCurveTo(-5, 9, -11, 15);
        ctx.quadraticCurveTo(-18, 12, -14, -3);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(0, -6, 11, 8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.eye;
        ctx.beginPath();
        ctx.arc(-4.2, -3, 2.2, 0, Math.PI * 2);
        ctx.arc(4.2, -3, 2.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.glow;
        [[-11, 14], [0, 14], [11, 14]].forEach(([gx, gy]) => {
          ctx.beginPath();
          ctx.arc(gx, gy, 1.6, 0, Math.PI * 2);
          ctx.fill();
        });
      } else if (speciesId === 'zebra_shark_juv') {
        const isAdult = gVal >= 60;
        const tailSwing = sway * 24;
        const mainCol = isAdult ? p.adultBody : p.juvDark;
        ctx.fillStyle = mainCol;
        ctx.beginPath();
        ctx.moveTo(-18, 0);
        ctx.quadraticCurveTo(-32, -8 + tailSwing * 0.7, -42, -5 + tailSwing);
        ctx.lineTo(-34, 4 + tailSwing * 0.6);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(-4, -6);
        ctx.lineTo(1, -15);
        ctx.lineTo(7, -6);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(2, 0, 23, 7.6, 0, 0, Math.PI * 2);
        ctx.fill();
        if (!isAdult) {
          ctx.strokeStyle = p.juvLight;
          ctx.lineWidth = 2.4;
          [-14, -7, 0, 7, 14].forEach(bx => {
            ctx.beginPath();
            ctx.moveTo(bx, -6.5);
            ctx.lineTo(bx - 1, 6.5);
            ctx.stroke();
          });
        } else {
          ctx.fillStyle = p.spot;
          [[-12, -2], [-6, 2], [-2, -3], [4, 2], [9, -2], [14, 1], [-18, 0]].forEach(([sx, sy]) => {
            ctx.beginPath();
            ctx.arc(sx, sy, 1.9, 0, Math.PI * 2);
            ctx.fill();
          });
        }
        ctx.fillStyle = mainCol;
        ctx.beginPath();
        ctx.moveTo(8, 3);
        ctx.lineTo(-1, 13);
        ctx.lineTo(13, 5);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = isAdult ? '#181410' : '#f2ead8';
        ctx.beginPath();
        ctx.arc(18, -1.8, 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    _drawGlowPass(ctx, tank, t, light) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const ga = light.glowAlpha;

      for (const c of tank.creatures) {
        if (c.speciesId === 'staghorn_coral' || c.speciesId === 'brain_coral' || c.speciesId === 'bubble_coral') {
          const g = ctx.createRadialGradient(c.x, c.y - 12, 4, c.x, c.y - 12, 62 * c.scale);
          g.addColorStop(0, `rgba(76, 245, 199, ${0.34 * ga})`);
          g.addColorStop(1, 'rgba(76, 245, 199, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(c.x, c.y - 12, 62 * c.scale, 0, Math.PI * 2);
          ctx.fill();
        } else if (c.speciesId === 'sun_coral') {
          const g = ctx.createRadialGradient(c.x, c.y, 3, c.x, c.y, 52 * c.scale);
          g.addColorStop(0, `rgba(255, 184, 77, ${0.42 * ga})`);
          g.addColorStop(1, 'rgba(255, 184, 77, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(c.x, c.y, 52 * c.scale, 0, Math.PI * 2);
          ctx.fill();
        } else if (c.speciesId === 'flame_scallop') {
          const pulse = 0.55 + 0.45 * Math.sin(t * 7 + (c.seed || 0));
          const g = ctx.createRadialGradient(c.x, c.y + 2, 2, c.x, c.y + 2, 48 * c.scale);
          g.addColorStop(0, `rgba(124, 246, 255, ${0.48 * ga * pulse})`);
          g.addColorStop(0.55, `rgba(230, 59, 46, ${0.18 * ga})`);
          g.addColorStop(1, 'rgba(124, 246, 255, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(c.x, c.y + 2, 48 * c.scale, 0, Math.PI * 2);
          ctx.fill();
        } else if (c.speciesId === 'sea_pen') {
          const g = ctx.createRadialGradient(c.x, c.y - 18, 3, c.x, c.y - 18, 56 * c.scale);
          g.addColorStop(0, `rgba(128, 226, 255, ${0.42 * ga})`);
          g.addColorStop(0.5, `rgba(154, 126, 230, ${0.22 * ga})`);
          g.addColorStop(1, 'rgba(154, 126, 230, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(c.x, c.y - 18, 56 * c.scale, 0, Math.PI * 2);
          ctx.fill();
        } else if (c.speciesId === 'comb_jelly') {
          const hue = (t * 60 + c.seed * 20) % 360;
          const g = ctx.createRadialGradient(c.x, c.y, 2, c.x, c.y, 44 * c.scale);
          g.addColorStop(0, `hsla(${hue}, 95%, 72%, ${0.38 * ga})`);
          g.addColorStop(1, `hsla(${hue}, 95%, 72%, 0)`);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(c.x, c.y, 44 * c.scale, 0, Math.PI * 2);
          ctx.fill();
        } else if (c.speciesId === 'moon_jelly') {
          const g = ctx.createRadialGradient(c.x, c.y, 2, c.x, c.y, 44 * c.scale);
          g.addColorStop(0, `rgba(130, 224, 248, ${0.28 * ga})`);
          g.addColorStop(1, 'rgba(130, 224, 248, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(c.x, c.y, 44 * c.scale, 0, Math.PI * 2);
          ctx.fill();
        } else if (c.speciesId === 'dumbo_octopus') {
          const g = ctx.createRadialGradient(c.x, c.y, 2, c.x, c.y, 40 * c.scale);
          g.addColorStop(0, `rgba(255, 214, 229, ${0.24 * ga})`);
          g.addColorStop(1, 'rgba(255, 214, 229, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(c.x, c.y, 40 * c.scale, 0, Math.PI * 2);
          ctx.fill();
        } else if (c.speciesId === 'blue_ring_octo') {
          const alertBoost = (c.state === 'stalking' || c.state === 'lunging' || c.toxinTimer > 0) ? 1.5 : 0.85;
          const g = ctx.createRadialGradient(c.x, c.y, 2, c.x, c.y, 42 * c.scale * alertBoost);
          g.addColorStop(0, `rgba(46, 230, 255, ${Math.min(0.85, 0.36 * ga * alertBoost)})`);
          g.addColorStop(1, 'rgba(46, 230, 255, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(c.x, c.y, 42 * c.scale * alertBoost, 0, Math.PI * 2);
          ctx.fill();
        } else if (c.speciesId === 'vampire_squid') {
          const g = ctx.createRadialGradient(c.x, c.y + 4, 2, c.x, c.y + 4, 46 * c.scale);
          g.addColorStop(0, `rgba(115, 242, 255, ${0.36 * ga})`);
          g.addColorStop(1, 'rgba(115, 242, 255, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(c.x, c.y + 4, 46 * c.scale, 0, Math.PI * 2);
          ctx.fill();
        } else if (c.speciesId === 'anglerfish') {
          const lx = c.x + (c.dir || 1) * 26 * c.scale;
          const ly = c.y - 12 * c.scale;
          const boost = c.state === 'stalking' ? 1.45 : 1.0;
          const g = ctx.createRadialGradient(lx, ly, 2, lx, ly, 58 * c.scale * boost);
          g.addColorStop(0, `rgba(125, 249, 232, ${Math.min(0.85, 0.48 * ga * boost)})`);
          g.addColorStop(1, 'rgba(125, 249, 232, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(lx, ly, 58 * c.scale * boost, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      for (const h of tank.hardscapes) {
        if (h.type === 'hydro_vent') {
          const g = ctx.createRadialGradient(h.x, h.y - 42, 3, h.x, h.y - 42, 54);
          g.addColorStop(0, `rgba(245, 130, 62, ${0.26 * ga})`);
          g.addColorStop(1, 'rgba(245, 130, 62, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(h.x, h.y - 42, 54, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.restore();
    }

    _drawToolOverlay(ctx, tank, surfaceY, t) {
      const p = this.pointerState;
      if (!p.active) return;

      if (p.tool === 'scrape') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.fillStyle = 'rgba(220, 234, 242, 0.85)';
        ctx.strokeStyle = '#1d3c4e';
        ctx.lineWidth = 2;
        roundRectPath(ctx, -20, -14, 40, 28, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#3fb2c4';
        ctx.fillRect(-13, -6, 26, 12);
        ctx.restore();
      } else if (p.tool === 'topoff') {
        ctx.save();
        const streamGrad = ctx.createLinearGradient(p.x, 0, p.x, surfaceY + 8);
        streamGrad.addColorStop(0, 'rgba(200, 246, 255, 0.25)');
        streamGrad.addColorStop(1, 'rgba(180, 244, 255, 0.82)');
        ctx.strokeStyle = streamGrad;
        ctx.lineWidth = 6 + Math.sin(t * 14) * 1.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p.x, 0);
        ctx.lineTo(p.x, surfaceY + 4);
        ctx.stroke();
        ctx.restore();
      }
    }

    getThumbnailDataURL(speciesId) {
      if (this._thumbCache.has(speciesId)) {
        return this._thumbCache.get(speciesId);
      }
      const off = document.createElement('canvas');
      off.width = 108;
      off.height = 88;
      this.renderThumbnail(off, speciesId);
      const url = off.toDataURL('image/png');
      this._thumbCache.set(speciesId, url);
      return url;
    }

    renderThumbnail(canvas, speciesId) {
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const bg = ctx.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, '#164d6d');
      bg.addColorStop(1, '#092436');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      ctx.save();
      const yOffset = speciesId === 'giant_kelp' ? 28
        : speciesId === 'sea_fan' || speciesId === 'sea_pen' ? 20
        : speciesId === 'tube_worm' || speciesId === 'feather_duster' || speciesId === 'garden_eel' || speciesId === 'feather_star' ? 14 : 2;
      ctx.translate(w / 2, h / 2 + yOffset);
      const scale = speciesId === 'giant_kelp' ? 0.34
        : speciesId === 'sea_fan' || speciesId === 'sea_pen' ? 0.72
        : speciesId === 'reef_shark' || speciesId === 'barracuda_juv' || speciesId === 'zebra_shark_juv' ? 0.74
        : speciesId === 'lionfish' || speciesId === 'moray_eel' || speciesId === 'ribbon_eel' || speciesId === 'green_turtle' || speciesId === 'leafy_seadragon' || speciesId === 'feather_star' ? 0.84
        : 1.08;
      ctx.scale(scale, scale);
      this.drawSpeciesShape(ctx, speciesId, 0.8, { id: 'actinic', glowAlpha: 0.7 }, 1);
      ctx.restore();
    }

    capturePostcard(tank, slotName) {
      const off = document.createElement('canvas');
      off.width = D.LOGICAL_WIDTH;
      off.height = D.LOGICAL_HEIGHT + 58;
      const ctx = off.getContext('2d');

      ctx.fillStyle = '#f6f2e9';
      ctx.fillRect(0, 0, off.width, off.height);

      this._renderScene(ctx, tank, null);

      ctx.fillStyle = '#f6f2e9';
      ctx.fillRect(0, D.LOGICAL_HEIGHT, off.width, 58);

      const bio = D.getBiotope(tank.biotope);
      const dateStr = new Date().toLocaleDateString('zh-CN');
      ctx.fillStyle = '#182c38';
      ctx.font = 'bold 18px sans-serif';
      ctx.fillText(`潮汐海缸 · ${slotName}（${bio.name}）`, 22, D.LOGICAL_HEIGHT + 35);

      ctx.fillStyle = '#536773';
      ctx.font = '14px sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(`${dateStr} · 水温 ${tank.temp.toFixed(1)}°C · 比重 ${tank.salinity.toFixed(3)} · 生态指数 ${tank.harmony}`, off.width - 22, D.LOGICAL_HEIGHT + 35);

      return off.toDataURL('image/png');
    }
  }

  global.AquariumRenderer = AquariumRenderer;
})(window);
