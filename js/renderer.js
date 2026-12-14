(function (global) {
  'use strict';

  const D = global.AquariumData;
  const E = global.AquariumEcology;

  class AquariumRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.dpr = Math.min(global.devicePixelRatio || 1, 2);

      // 1D Water surface waves (64 nodes across 960px)
      this.waveN = 64;
      this.waveY = new Float32Array(this.waveN);
      this.waveV = new Float32Array(this.waveN);

      // Cached substrate canvas
      this._subCanvas = document.createElement('canvas');
      this._subCanvas.width = D.LOGICAL_WIDTH;
      this._subCanvas.height = D.LOGICAL_HEIGHT - D.SAND_TOP_Y + 30;
      this._cachedSubId = null;

      // Active tool pointer feedback
      this.pointerState = {
        active: false,
        x: D.LOGICAL_WIDTH / 2,
        y: D.LOGICAL_HEIGHT / 2,
        tool: 'observe'
      };

      // Visual particle effects (ripples, hearts, sparkles, shockwave rings, ink clouds)
      this.fx = [];
      this.rings = [];
      this.inkClouds = [];
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      this.dpr = Math.min(global.devicePixelRatio || 1, 2);
      const targetW = Math.round(rect.width * this.dpr);
      const targetH = Math.round(rect.height * this.dpr);
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }
    }

    toLogicalCoords(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const nx = (clientX - rect.left) / rect.width;
      const ny = (clientY - rect.top) / rect.height;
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
      if (this.fx.length > 40) this.fx.shift();
      this.fx.push({ x, y, kind, text: text || '', life: 1.0, maxLife: 1.0 });
    }

    spawnRing(x, y, color, maxR) {
      if (this.rings.length > 18) this.rings.shift();
      this.rings.push({ x, y, color: color || '#3fb6c9', r: 8, maxR: maxR || 46, life: 1.0 });
    }

    spawnInk(x, y) {
      if (this.inkClouds.length > 12) this.inkClouds.shift();
      this.inkClouds.push({ x, y, r: 12, maxR: 56, life: 1.0 });
    }

    stepVisuals(tank, dt) {
      // Update 1D wave physics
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
      // Ambient wavemaker ripple from right-side wavemaker
      const waveDrive = Math.sin(tank.simTime * (2.4 + tank.flow * 0.9)) * flowInfo.waveAmp * 0.35;
      this.waveV[this.waveN - 2] += waveDrive * dt * 16;

      // Update FX particles
      for (let i = this.fx.length - 1; i >= 0; i--) {
        const p = this.fx[i];
        p.life -= dt * 1.1;
        p.y -= 22 * dt;
        if (p.life <= 0) this.fx.splice(i, 1);
      }

      // Update shockwave/clash rings
      for (let i = this.rings.length - 1; i >= 0; i--) {
        const r = this.rings[i];
        r.life -= dt * 1.8;
        r.r += (r.maxR - r.r) * Math.min(1, 6 * dt);
        if (r.life <= 0) this.rings.splice(i, 1);
      }

      // Update octopus ink clouds
      for (let i = this.inkClouds.length - 1; i >= 0; i--) {
        const c = this.inkClouds[i];
        c.life -= dt * 0.45;
        c.r += (c.maxR - c.r) * Math.min(1, 1.8 * dt);
        c.y -= 5 * dt;
        if (c.life <= 0) this.inkClouds.splice(i, 1);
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

      // Sand ridge curve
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

      // Deterministic sand grains / pebbles
      let seed = 42;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return seed / 4294967296;
      };
      const count = substrateId === 'pebble_sand' ? 520 : 880;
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
      this.resize();
      const ctx = this.ctx;
      const cw = this.canvas.width;
      const ch = this.canvas.height;
      if (cw === 0 || ch === 0) return;

      ctx.save();
      ctx.scale(cw / D.LOGICAL_WIDTH, ch / D.LOGICAL_HEIGHT);
      this._renderScene(ctx, tank, selection);
      ctx.restore();
    }

    _renderScene(ctx, tank, selection) {
      const W = D.LOGICAL_WIDTH;
      const H = D.LOGICAL_HEIGHT;
      const light = D.getLight(tank.light);
      const surfaceY = E.getWaterSurfaceY(tank);
      const t = tank.simTime;

      // 1. Air gap above water surface (rimless glass upper space)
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

      // Clip interior water effects
      ctx.save();
      ctx.clip();

      // 3. Volumetric Caustic Light Rays
      if (light.id !== 'off') {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        const rayCount = 7;
        for (let i = 0; i < rayCount; i++) {
          const rx = 80 + i * 135 + Math.sin(t * 0.45 + i * 1.3) * 28;
          const rw = 46 + (i % 3) * 24;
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

      // Subtle nitrate water tint if nitrate is high (> 25)
      if (tank.nitrate > 20) {
        const haze = Math.min(0.18, (tank.nitrate - 20) * 0.004);
        ctx.fillStyle = `rgba(110, 165, 90, ${haze})`;
        ctx.fillRect(0, surfaceY, W, H - surfaceY);
      }

      // 5. Right-side Protein Skimmer & Wavemaker silhouettes
      this._drawEquipment(ctx, tank, surfaceY, t);

      // 6. Substrate Floor (offscreen cached)
      this._ensureSubstrateCache(tank.substrate);
      ctx.drawImage(this._subCanvas, 0, D.SAND_TOP_Y - 16);

      // 7. Hardscapes (back layer)
      for (const h of tank.hardscapes) {
        this._drawHardscape(ctx, h, t, light, selection && selection.hardscapeId === h.id);
      }

      // 8. Sessile Organisms (Kelp, Coral, Anemone)
      for (const c of tank.creatures) {
        if (D.getSpecies(c.speciesId).locomotion === 'sessile') {
          this._drawCreature(ctx, c, t, light, selection && selection.creatureId === c.id);
        }
      }

      // 9. Floating / Sunken Food Particles
      for (const f of tank.foods) {
        this._drawFood(ctx, f);
      }

      // 10. Mobile Creatures (sorted roughly by y / size so bottom crawlers & swimmers layer naturally)
      const mobile = tank.creatures
        .filter(c => D.getSpecies(c.speciesId).locomotion !== 'sessile')
        .sort((a, b) => a.y - b.y);

      // Subtle dashed stalk line when a predator is actively hunting a prey
      for (const c of mobile) {
        if (c.state === 'hunting' && c.targetId) {
          const prey = tank.creatures.find(o => o.id === c.targetId);
          if (prey) {
            ctx.save();
            ctx.strokeStyle = 'rgba(229, 131, 89, 0.48)';
            ctx.lineWidth = 1.6;
            ctx.setLineDash([5, 5]);
            ctx.beginPath();
            ctx.moveTo(c.x, c.y);
            ctx.lineTo(prey.x, prey.y);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
          }
        }
      }

      // Octopus ink clouds behind creatures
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

      // 11. O2 & Skimmer Bubbles
      for (const b of tank.bubbles) {
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(215, 248, 255, ${b.alpha})`;
        ctx.lineWidth = 1.1;
        ctx.stroke();
        ctx.fillStyle = `rgba(235, 252, 255, ${b.alpha * 0.35})`;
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

      // 14. Active Tool Overlays (Magnetic Scraper / RO Pour Stream)
      this._drawToolOverlay(ctx, tank, surfaceY, t);

      // 15. FX floating texts & hearts
      for (const p of this.fx) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.font = '600 14px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = p.kind === 'warn' ? '#ffb38a' : '#eef9ff';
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
      // Wavemaker puck on upper-right wall
      ctx.save();
      ctx.fillStyle = 'rgba(20, 32, 42, 0.65)';
      ctx.beginPath();
      ctx.roundRect(W - 34, surfaceY + 42, 26, 28, 6);
      ctx.fill();
      // Flow spin indicator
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

      // Protein Skimmer vertical tube on right corner
      if (tank.skimmerOn) {
        ctx.fillStyle = 'rgba(170, 225, 240, 0.12)';
        ctx.strokeStyle = 'rgba(180, 230, 245, 0.28)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.roundRect(W - 38, surfaceY + 86, 26, 220, 6);
        ctx.fill();
        ctx.stroke();

        // Collection cup foam height based on skimmerLoad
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
        // Multi-lobed porous reef limestone
        ctx.fillStyle = '#6c686e';
        ctx.beginPath();
        ctx.moveTo(-58, 38);
        ctx.bezierCurveTo(-64, -8, -32, -46, -2, -42);
        ctx.bezierCurveTo(28, -48, 60, -14, 58, 38);
        ctx.closePath();
        ctx.fill();

        // Highlight ridge
        ctx.fillStyle = '#878189';
        ctx.beginPath();
        ctx.ellipse(-10, -22, 28, 12, -0.2, 0, Math.PI * 2);
        ctx.fill();

        // Coralline crust patches
        ctx.fillStyle = '#8a5270';
        ctx.beginPath();
        ctx.ellipse(24, -10, 14, 8, 0.3, 0, Math.PI * 2);
        ctx.fill();

        // Dark refuge hollows
        ctx.fillStyle = '#25262e';
        ctx.beginPath();
        ctx.ellipse(-18, 14, 15, 12, 0.1, 0, Math.PI * 2);
        ctx.ellipse(22, 18, 11, 9, -0.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (h.type === 'reef_arch') {
        // Natural limestone sea arch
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

        // Shadow underside & coralline patches
        ctx.fillStyle = '#877f7b';
        ctx.beginPath();
        ctx.ellipse(-14, -42, 34, 9, -0.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#8d5370';
        ctx.beginPath();
        ctx.ellipse(38, -24, 16, 8, 0.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (h.type === 'sunken_wood') {
        // Weathered sunken timber rib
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

        // Curved hull ribs
        ctx.strokeStyle = '#695140';
        ctx.lineWidth = 8;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-18, 36);
        ctx.quadraticCurveTo(-8, -16, 12, -44);
        ctx.moveTo(22, 36);
        ctx.quadraticCurveTo(32, -8, 48, -32);
        ctx.stroke();

        // Sea moss accents
        ctx.fillStyle = '#3f6e52';
        ctx.beginPath();
        ctx.ellipse(10, -40, 10, 5, 0.2, 0, Math.PI * 2);
        ctx.ellipse(-42, -22, 12, 6, -0.3, 0, Math.PI * 2);
        ctx.fill();
      } else if (h.type === 'giant_clam') {
        // Fluted Tridacna shell
        ctx.fillStyle = '#d9d0be';
        ctx.beginPath();
        ctx.moveTo(-48, 22);
        ctx.quadraticCurveTo(0, -28, 48, 22);
        ctx.quadraticCurveTo(0, 32, -48, 22);
        ctx.fill();
        // Ridges
        ctx.strokeStyle = '#afa38d';
        ctx.lineWidth = 2;
        for (let r = -3; r <= 3; r++) {
          ctx.beginPath();
          ctx.moveTo(0, 26);
          ctx.lineTo(r * 13, 4 + Math.abs(r) * 3);
          ctx.stroke();
        }
        // Subtle blue-teal clam mantle lip
        ctx.fillStyle = '#258a99';
        ctx.beginPath();
        ctx.ellipse(0, 15, 28, 5, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (h.type === 'hydro_vent') {
        // Dark volcanic chimney
        ctx.fillStyle = '#2d3138';
        ctx.beginPath();
        ctx.moveTo(-48, 50);
        ctx.lineTo(-26, -42);
        ctx.lineTo(18, -46);
        ctx.lineTo(48, 50);
        ctx.closePath();
        ctx.fill();

        // Secondary spire
        ctx.fillStyle = '#3c424b';
        ctx.beginPath();
        ctx.moveTo(10, 50);
        ctx.lineTo(22, -16);
        ctx.lineTo(38, -12);
        ctx.lineTo(50, 50);
        ctx.closePath();
        ctx.fill();

        // Warm mineral glow at chimney throat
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
        ctx.beginPath();
        ctx.roundRect(-4.5, -3.5, 9, 7, 2.5);
        ctx.fill();
      }
      ctx.restore();
    }

    _drawCreature(ctx, c, t, light, isSelected) {
      ctx.save();
      ctx.translate(c.x, c.y);

      if ((c.growth || 0) >= 100) {
        const g = ctx.createRadialGradient(0, 0, 4, 0, 0, 32 * c.scale);
        g.addColorStop(0, 'rgba(63, 182, 201, 0.22)');
        g.addColorStop(1, 'rgba(63, 182, 201, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, 32 * c.scale, 0, Math.PI * 2);
        ctx.fill();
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

      ctx.scale((c.dir || 1) * c.scale, c.scale);
      this.drawSpeciesShape(ctx, c.speciesId, c.phase || t * 4, light, c.seed || 0, c);
      ctx.restore();

      // Status icon above creature if hunting, chasing, or stressed
      if (c.state === 'hunting') {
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
      const gRatio = creature && typeof creature.growth === 'number' ? E.clamp(creature.growth / 100, 0, 1) : 0.8;

      if (speciesId === 'sea_anemone') {
        // Column base
        ctx.fillStyle = p.base;
        ctx.beginPath();
        ctx.ellipse(0, 12, 24, 10, 0, 0, Math.PI * 2);
        ctx.fill();
        // Tentacles grow fuller with maturity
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
          // Pneumatocyst air bladders
          ctx.fillStyle = p.bladder;
          for (let y = 32; y < height - 15; y += 38) {
            const wx = bx + Math.sin(phase * 0.4 + y * 0.03 + b) * (8 + y * 0.06);
            ctx.beginPath();
            ctx.arc(wx + 5, 12 - y, 3.2, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (speciesId === 'clownfish') {
        // Tail
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(-13, 0);
        ctx.lineTo(-22, -8 + sway * 16);
        ctx.lineTo(-22, 8 + sway * 16);
        ctx.closePath();
        ctx.fill();
        // Body
        ctx.beginPath();
        ctx.ellipse(0, 0, 15, 9.5, 0, 0, Math.PI * 2);
        ctx.fill();
        // Dorsal fin
        ctx.beginPath();
        ctx.ellipse(-2, -9, 7, 3.2, -0.2, 0, Math.PI * 2);
        ctx.fill();
        // Three white bars with dark edge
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
        // Eye
        ctx.fillStyle = '#0e161d';
        ctx.beginPath();
        ctx.arc(9.5, -2, 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(10, -2.5, 0.7, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'blue_tang') {
        // Yellow wedge tail
        ctx.fillStyle = p.tail;
        ctx.beginPath();
        ctx.moveTo(-16, 0);
        ctx.lineTo(-28, -9 + sway * 18);
        ctx.lineTo(-25, 0);
        ctx.lineTo(-28, 9 + sway * 18);
        ctx.closePath();
        ctx.fill();
        // Royal blue body
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(0, 0, 19, 12, 0, 0, Math.PI * 2);
        ctx.fill();
        // Black palette marking
        ctx.fillStyle = p.mark;
        ctx.beginPath();
        ctx.moveTo(-14, -4);
        ctx.quadraticCurveTo(2, -11, 8, -3);
        ctx.quadraticCurveTo(0, 3, -14, 3);
        ctx.closePath();
        ctx.fill();
        // Yellow pectoral fin
        ctx.fillStyle = p.tail;
        ctx.beginPath();
        ctx.ellipse(2, 3, 5, 2.6, 0.3 + sway, 0, Math.PI * 2);
        ctx.fill();
        // Eye
        ctx.fillStyle = '#0c1622';
        ctx.beginPath();
        ctx.arc(12, -2.5, 2, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'moon_jelly') {
        const pulse = Math.sin(phase) * 0.16;
        const rx = 18 * (1 + pulse);
        const ry = 13 * (1 - pulse * 0.6);
        // Trailing translucent tentacles
        ctx.strokeStyle = p.tentacle;
        ctx.lineWidth = 1.4;
        ctx.globalAlpha = 0.65;
        for (let i = -3; i <= 3; i++) {
          ctx.beginPath();
          ctx.moveTo(i * 4, 2);
          ctx.quadraticCurveTo(i * 5 + Math.sin(phase + i) * 7, 18, i * 4.5 + Math.cos(phase + i) * 6, 33);
          ctx.stroke();
        }
        // Bell
        ctx.globalAlpha = 0.55;
        ctx.fillStyle = p.bell;
        ctx.beginPath();
        ctx.ellipse(0, -2, rx, ry, 0, Math.PI, 0);
        ctx.quadraticCurveTo(rx, 4, 0, 3);
        ctx.quadraticCurveTo(-rx, 4, -rx, -2);
        ctx.fill();
        // Clover gonads
        ctx.globalAlpha = 0.8;
        ctx.strokeStyle = p.core;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(-4, -5, 2.6, 0, Math.PI * 2);
        ctx.arc(4, -5, 2.6, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (speciesId === 'seahorse') {
        // Coiled tail & upright S-body
        ctx.strokeStyle = p.body;
        ctx.lineWidth = 5.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(2, -16);
        ctx.bezierCurveTo(10, -6, 10, 6, 0, 14);
        ctx.bezierCurveTo(-8, 22, -6, 29, 1, 26);
        ctx.stroke();
        // Belly
        ctx.fillStyle = p.belly;
        ctx.beginPath();
        ctx.ellipse(4, 1, 5.5, 9, 0.1, 0, Math.PI * 2);
        ctx.fill();
        // Head & Snout
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.arc(2, -18, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillRect(6, -19.5, 9, 3);
        // Fluttering dorsal fin
        ctx.fillStyle = p.fin;
        ctx.beginPath();
        ctx.ellipse(-4, -2 + Math.sin(phase * 3) * 1.5, 4, 5.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#181c22';
        ctx.beginPath();
        ctx.arc(4, -19, 1.3, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'cleaner_shrimp') {
        // Long white sweeping antennae
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(10, -2);
        ctx.quadraticCurveTo(22, -14 + sway * 14, 30, -18);
        ctx.moveTo(10, 0);
        ctx.quadraticCurveTo(24, 6 - sway * 12, 32, 2);
        ctx.stroke();
        // Walking legs
        ctx.strokeStyle = p.leg;
        ctx.lineWidth = 1.4;
        for (let i = -2; i <= 2; i++) {
          ctx.beginPath();
          ctx.moveTo(i * 4, 3);
          ctx.lineTo(i * 4 - 2, 11 + Math.sin(phase + i) * 2);
          ctx.stroke();
        }
        // Red & white striped carapace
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
      } else if (speciesId === 'hermit_crab') {
        // Blue legs
        ctx.strokeStyle = p.leg;
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        for (let i = -1; i <= 2; i++) {
          ctx.beginPath();
          ctx.moveTo(i * 4 + 2, 4);
          ctx.lineTo(i * 6 + 6, 11 + Math.sin(phase + i * 1.4) * 2);
          ctx.stroke();
        }
        // Spiral shell
        ctx.fillStyle = p.shell;
        ctx.beginPath();
        ctx.ellipse(-3, -2, 13, 9.5, -0.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.shellStripe;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(-5, -3, 6, 0.2, Math.PI * 1.6);
        ctx.stroke();
        // Eye stalks
        ctx.fillStyle = '#16202a';
        ctx.beginPath();
        ctx.arc(10, 0, 1.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'sea_urchin') {
        // Radiating spines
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
        // Rear orange half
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
        // Front indigo head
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
        // Fanned dorsal & pectoral fin spines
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
        // Lower pectoral feathers
        for (let i = -2; i <= 2; i++) {
          ctx.beginPath();
          ctx.moveTo(4, 4);
          ctx.lineTo(4 + i * 6, 22 + Math.sin(phase + i) * 3);
          ctx.stroke();
        }
        // Zebra body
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
      } else if (speciesId === 'moray_eel') {
        // Sinuous multi-node eel body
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

        // Snowflake spots along spine
        ctx.fillStyle = p.spot;
        for (let i = 0; i < pts.length - 1; i++) {
          ctx.beginPath();
          ctx.arc(pts[i][0] - 2, pts[i][1] + (i % 2 === 0 ? -2 : 2), 2.8, 0, Math.PI * 2);
          ctx.fill();
        }
        // Head mouth & eye
        ctx.fillStyle = p.nose;
        ctx.beginPath();
        ctx.arc(pts[0][0] + 5, pts[0][1] - 1, 1.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#14191e';
        ctx.beginPath();
        ctx.arc(pts[0][0] + 1, pts[0][1] - 2.5, 1.6, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'anglerfish') {
        const glow = light ? Math.max(0.45, light.glowAlpha) : 0.8;
        // Translucent tail & fins
        ctx.fillStyle = 'rgba(130, 145, 165, 0.55)';
        ctx.beginPath();
        ctx.moveTo(-16, 0);
        ctx.lineTo(-27, -8 + sway * 12);
        ctx.lineTo(-27, 8 + sway * 12);
        ctx.closePath();
        ctx.fill();

        // Plump dark body
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(-1, 1, 19, 14, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.belly;
        ctx.beginPath();
        ctx.ellipse(-2, 6, 13, 7, 0, 0, Math.PI * 2);
        ctx.fill();

        // Tooth-lined underbite jaw
        ctx.strokeStyle = p.tooth;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(8, 4);
        ctx.lineTo(19, 1);
        ctx.stroke();

        // Illicium rod & glowing esca lure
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
        ctx.arc(lx, ly, 4.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#c8d6e0';
        ctx.beginPath();
        ctx.arc(10, -4, 1.6, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'mandarinfish') {
        // Broad blue-rimmed tail & dorsal fin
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
        // Teal base body with psychedelic orange swirls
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
        // Pectoral wing fin & bright eye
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
        // Whip tail
        ctx.strokeStyle = p.body;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(-14, 1);
        ctx.quadraticCurveTo(-28, 3 + sway * 12, -38, 0);
        ctx.stroke();
        // Diamond gliding disc
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(20, 0);
        ctx.quadraticCurveTo(4, -14 - flap, -15, -3);
        ctx.quadraticCurveTo(-18, 1, -15, 5);
        ctx.quadraticCurveTo(4, 15 + flap * 0.8, 20, 0);
        ctx.closePath();
        ctx.fill();
        // Luminous blue spots on dorsal disc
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
        // Trailing soft tentacles
        ctx.strokeStyle = p.tentacle;
        ctx.lineWidth = 1.6;
        for (let i = -3; i <= 3; i++) {
          ctx.beginPath();
          ctx.moveTo(8, i * 2 + 2);
          ctx.quadraticCurveTo(17, i * 3 + Math.sin(phase + i) * 3, 24, i * 3.2 + 2);
          ctx.stroke();
        }
        // Chambered spiral shell
        ctx.fillStyle = p.shell;
        ctx.beginPath();
        ctx.arc(-2, -1, 15, 0, Math.PI * 2);
        ctx.fill();
        // Tiger stripes radiating across shell
        ctx.strokeStyle = p.stripe;
        ctx.lineWidth = 2.4;
        for (let i = 0; i < 6; i++) {
          const ang = -Math.PI * 0.85 + i * 0.36;
          ctx.beginPath();
          ctx.moveTo(-2, -1);
          ctx.lineTo(-2 + Math.cos(ang) * 14, -1 + Math.sin(ang) * 14);
          ctx.stroke();
        }
        // Inner spiral & pinhole eye
        ctx.fillStyle = '#2d241e';
        ctx.beginPath();
        ctx.arc(-2, -1, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#11161c';
        ctx.beginPath();
        ctx.arc(9, -2, 2.0, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'mantis_shrimp') {
        // Tail fan
        ctx.fillStyle = p.tail;
        ctx.beginPath();
        ctx.ellipse(-18, 2, 7, 4.5, -0.2, 0, Math.PI * 2);
        ctx.fill();
        // Vibrant crimson walking legs & smasher clubs
        ctx.strokeStyle = p.leg;
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        for (let i = -2; i <= 2; i++) {
          ctx.beginPath();
          ctx.moveTo(i * 4.5, 4);
          ctx.lineTo(i * 4.5 + 3, 12 + Math.sin(phase + i) * 2.2);
          ctx.stroke();
        }
        // Raptorial punching clubs up front
        ctx.fillStyle = p.leg;
        ctx.beginPath();
        ctx.arc(14, 5, 4.2, 0, Math.PI * 2);
        ctx.fill();
        // Segmented peacock-green armor body
        ctx.fillStyle = p.body;
        for (let s = -2; s <= 2; s++) {
          ctx.beginPath();
          ctx.ellipse(s * 5.2, Math.abs(s) * 0.4, 6.2, 5.2, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        // Prominent stalked compound eyes
        ctx.fillStyle = '#3fb6c9';
        ctx.beginPath();
        ctx.arc(14, -5, 2.5, 0, Math.PI * 2);
        ctx.arc(10, -6, 2.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (speciesId === 'pufferfish') {
        const puffed = creature && creature.puffedTimer > 0;
        const rx = puffed ? 22 : 15;
        const ry = puffed ? 21 : 11;
        // Small fluttering tail
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.moveTo(-rx + 2, 0);
        ctx.lineTo(-rx - 9, -6 + sway * 16);
        ctx.lineTo(-rx - 9, 6 + sway * 16);
        ctx.closePath();
        ctx.fill();
        // Spines when puffed!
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
        // Round body & cream belly
        ctx.fillStyle = p.body;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.belly;
        ctx.beginPath();
        ctx.ellipse(1, ry * 0.36, rx * 0.78, ry * 0.52, 0, 0, Math.PI * 2);
        ctx.fill();
        // Cute speckles & big glossy eye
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
        // Subtle camouflage shift when hiding/hunting near sandbed
        const camou = creature && (creature.state === 'hunting' || creature.state === 'hiding');
        const mainColor = camou ? p.camo : p.body;
        // 8 undulating arms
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
        // Bulbous mantle dome
        ctx.fillStyle = mainColor;
        ctx.beginPath();
        ctx.ellipse(-2, -6, 13, 12, -0.25, 0, Math.PI * 2);
        ctx.fill();
        // Expressive horizontal-pupil eyes
        ctx.fillStyle = p.sucker;
        ctx.beginPath();
        ctx.arc(5, -2, 3.0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#14191e';
        ctx.fillRect(3.5, -2.7, 3.2, 1.4);
      }
    }

    _drawGlowPass(ctx, tank, t, light) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const ga = light.glowAlpha;

      for (const c of tank.creatures) {
        if (c.speciesId === 'staghorn_coral') {
          const g = ctx.createRadialGradient(c.x, c.y - 18, 4, c.x, c.y - 18, 62 * c.scale);
          g.addColorStop(0, `rgba(76, 245, 199, ${0.34 * ga})`);
          g.addColorStop(1, 'rgba(76, 245, 199, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(c.x, c.y - 18, 62 * c.scale, 0, Math.PI * 2);
          ctx.fill();
        } else if (c.speciesId === 'moon_jelly') {
          const g = ctx.createRadialGradient(c.x, c.y, 2, c.x, c.y, 44 * c.scale);
          g.addColorStop(0, `rgba(130, 224, 248, ${0.28 * ga})`);
          g.addColorStop(1, 'rgba(130, 224, 248, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(c.x, c.y, 44 * c.scale, 0, Math.PI * 2);
          ctx.fill();
        } else if (c.speciesId === 'anglerfish') {
          const lx = c.x + (c.dir || 1) * 26 * c.scale;
          const ly = c.y - 12 * c.scale;
          const g = ctx.createRadialGradient(lx, ly, 2, lx, ly, 58 * c.scale);
          g.addColorStop(0, `rgba(125, 249, 232, ${0.48 * ga})`);
          g.addColorStop(1, 'rgba(125, 249, 232, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(lx, ly, 58 * c.scale, 0, Math.PI * 2);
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
        ctx.beginPath();
        ctx.roundRect(-20, -14, 40, 28, 6);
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
      ctx.translate(w / 2, h / 2 + (speciesId === 'giant_kelp' ? 28 : 2));
      const scale = speciesId === 'giant_kelp' ? 0.34 : speciesId === 'lionfish' || speciesId === 'moray_eel' ? 0.85 : 1.08;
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
