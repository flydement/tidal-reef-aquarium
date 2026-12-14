(function (global) {
  'use strict';

  const D = global.AquariumData;

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function dist(ax, ay, bx, by) {
    return Math.hypot(ax - bx, ay - by);
  }

  function uid(prefix) {
    return prefix + '_' + Math.random().toString(36).slice(2, 9);
  }

  function formatTimeLabel() {
    const now = new Date();
    const h = String(now.getHours()).padStart(2, '0');
    const m = String(now.getMinutes()).padStart(2, '0');
    return h + ':' + m;
  }

  function pushLog(tank, message, type) {
    if (!tank.ecologyLog) tank.ecologyLog = [];
    // Avoid spamming identical consecutive message within 12s
    const top = tank.ecologyLog[0];
    if (top && top.message === message && (Date.now() - (top.ts || 0)) < 12000) {
      return;
    }
    tank.ecologyLog.unshift({
      id: uid('log'),
      time: formatTimeLabel(),
      ts: Date.now(),
      message,
      type: type || 'info'
    });
    if (tank.ecologyLog.length > 30) {
      tank.ecologyLog.length = 30;
    }
  }

  function getWaterSurfaceY(tank) {
    // At 100% waterLevel, surface is y=46; at 80%, surface drops to y=90
    const lvl = clamp(tank.waterLevel, 80, 100);
    return 46 + (100 - lvl) * 2.2;
  }

  function getShelterScore(tank) {
    let score = 0;
    for (const h of tank.hardscapes) {
      const def = D.getHardscape(h.type);
      score += def.shelter || 0;
    }
    for (const c of tank.creatures) {
      if (c.speciesId === 'giant_kelp') score += 0.6;
      if (c.speciesId === 'staghorn_coral') score += 0.3;
    }
    return Math.round(score * 10) / 10;
  }

  function getNitrificationPower(tank) {
    let power = 0.25; // baseline glass & sand film bacteria
    for (const h of tank.hardscapes) {
      const def = D.getHardscape(h.type);
      power += def.nitrification || 0;
    }
    if (tank.skimmerOn) {
      const eff = tank.skimmerLoad < 95 ? 1.0 : 0.25;
      power += 0.45 * eff;
    }
    return power;
  }

  function stepWaterChemistry(tank, dt, hooks) {
    const surfaceY = getWaterSurfaceY(tank);
    const light = D.getLight(tank.light);
    const substrate = D.getSubstrate(tank.substrate);

    // 1. Temperature slews smoothly toward heater target
    const tempDiff = tank.targetTemp - tank.temp;
    tank.temp += clamp(tempDiff * 0.28 * dt, -1.2 * dt, 1.2 * dt);

    // 2. Evaporation & salinity concentration
    const evapRate = (0.018 + Math.max(0, tank.temp - 20) * 0.0012 + tank.flow * 0.004) * dt;
    tank.waterLevel = clamp(tank.waterLevel - evapRate, 80, 100);
    // Keep total salt mass constant as water evaporates
    tank.salinity = +(1 + (tank.baseSaltMass - 1) * (100 / tank.waterLevel)).toFixed(4);

    // 3. Food sinking, drifting & decaying
    let decayingLoad = 0;
    for (let i = tank.foods.length - 1; i >= 0; i--) {
      const f = tank.foods[i];
      const fDef = D.getFood(f.type);
      f.age += dt;

      if (f.y < D.SAND_TOP_Y + 4) {
        const flowSpeed = D.getFlow(tank.flow).current;
        const sway = Math.sin(tank.simTime * 2.1 + f.seed) * 14 * fDef.drift;
        f.vx = flowSpeed * 18 * Math.sin(tank.simTime * 0.8 + f.seed) + sway;
        f.x = clamp(f.x + f.vx * dt, 24, D.LOGICAL_WIDTH - 24);
        f.y = Math.min(D.SAND_TOP_Y + 4, f.y + fDef.sinkSpeed * dt);
      } else {
        f.settledTime = (f.settledTime || 0) + dt;
        decayingLoad += fDef.decayRate * (1 + f.settledTime * 0.05);
      }

      if (f.age > 75 || (f.settledTime || 0) > 45) {
        tank.ammonia = clamp(tank.ammonia + 0.012, 0, 2.0);
        tank.foods.splice(i, 1);
      }
    }

    // 4. Bioload, Skimmer & Nitrogen cycle
    let totalBioload = 0;
    let nitrateAbsorption = 0;
    for (const c of tank.creatures) {
      const sp = D.getSpecies(c.speciesId);
      if (sp.bioload > 0) {
        totalBioload += sp.bioload * c.scale;
      } else {
        nitrateAbsorption += Math.abs(sp.bioload) * light.photoBoost * c.scale;
      }
      if (c.speciesId === 'staghorn_coral') {
        nitrateAbsorption += 0.14 * light.photoBoost * c.scale;
      }
    }

    const rawAmmoniaIn = (totalBioload * 0.00042 + decayingLoad * 0.0055) * dt;
    const skimmerIntercept = tank.skimmerOn ? (tank.skimmerLoad < 95 ? 0.42 : 0.1) : 0;
    if (tank.skimmerOn) {
      tank.skimmerLoad = clamp(tank.skimmerLoad + (0.045 + totalBioload * 0.014) * dt, 0, 100);
    }

    const netAmmoniaIn = rawAmmoniaIn * (1 - skimmerIntercept);
    const nitrifyPower = getNitrificationPower(tank);
    const oxidized = Math.min(tank.ammonia + netAmmoniaIn, nitrifyPower * 0.0032 * dt);

    tank.ammonia = clamp(tank.ammonia + netAmmoniaIn - oxidized, 0, 2.0);
    tank.nitrate = clamp(tank.nitrate + oxidized * 16 - nitrateAbsorption * 0.032 * dt, 0, 80);

    // 5. pH buffering from coral sand & live rocks vs organic acids
    let rockBuffer = 0;
    for (const h of tank.hardscapes) {
      rockBuffer += D.getHardscape(h.type).phBuffer || 0;
    }
    const targetPh = clamp(8.08 + substrate.phBuffer + rockBuffer - tank.nitrate * 0.004 - tank.ammonia * 0.18, 7.5, 8.45);
    tank.ph += (targetPh - tank.ph) * 0.06 * dt;

    // 6. Glass algae growth
    tank._algaeTimer = (tank._algaeTimer || 0) + dt;
    if (tank._algaeTimer > 4.2) {
      tank._algaeTimer = 0;
      const algaeDrive = (tank.nitrate / 25 + 0.15) * (0.25 + light.algaeBoost);
      if (tank.glassAlgae.length < 28 && Math.random() < algaeDrive * 0.28) {
        tank.glassAlgae.push({
          id: uid('alg'),
          x: 45 + Math.random() * (D.LOGICAL_WIDTH - 90),
          y: surfaceY + 28 + Math.random() * (D.SAND_TOP_Y - surfaceY - 52),
          r: 13 + Math.random() * 18,
          alpha: 0.24 + Math.random() * 0.22,
          seed: Math.random() * Math.PI * 2
        });
      } else if (tank.glassAlgae.length > 0 && Math.random() < algaeDrive * 0.35) {
        const spot = tank.glassAlgae[Math.floor(Math.random() * tank.glassAlgae.length)];
        spot.alpha = clamp(spot.alpha + 0.06, 0.2, 0.72);
        spot.r = clamp(spot.r + 1.5, 12, 34);
      }
    }

    // 7. Ambient O2 bubbles from giant kelp & hydro vents
    tank._bubbleTimer = (tank._bubbleTimer || 0) + dt;
    if (tank._bubbleTimer > 0.28) {
      tank._bubbleTimer = 0;
      if (tank.bubbles.length < 75) {
        // Skimmer microbubbles on right side if skimmer on
        if (tank.skimmerOn && Math.random() < 0.45) {
          tank.bubbles.push({
            x: D.LOGICAL_WIDTH - 24 + (Math.random() - 0.5) * 14,
            y: D.SAND_TOP_Y - 120 - Math.random() * 80,
            r: 1.5 + Math.random() * 1.8,
            vy: 38 + Math.random() * 24,
            alpha: 0.45
          });
        }
        // Hydrothermal vents emit warm bubble plumes
        for (const h of tank.hardscapes) {
          if (h.type === 'hydro_vent' && Math.random() < 0.75) {
            tank.bubbles.push({
              x: h.x + (Math.random() - 0.5) * 16,
              y: h.y - 44,
              r: 2.2 + Math.random() * 2.5,
              vy: 42 + Math.random() * 28,
              alpha: 0.6
            });
          }
        }
        // Giant kelp photosynthesis O2 bubbles
        if (light.photoBoost > 0.4) {
          for (const c of tank.creatures) {
            if (c.speciesId === 'giant_kelp' && Math.random() < 0.4) {
              tank.bubbles.push({
                x: c.x + (Math.random() - 0.5) * 24,
                y: c.y - 70 - Math.random() * 140,
                r: 1.6 + Math.random() * 1.8,
                vy: 30 + Math.random() * 20,
                alpha: 0.55
              });
            }
          }
        }
      }
    }

    for (let i = tank.bubbles.length - 1; i >= 0; i--) {
      const b = tank.bubbles[i];
      b.y -= b.vy * dt;
      b.x += Math.sin(tank.simTime * 3 + b.y * 0.05) * 9 * dt + D.getFlow(tank.flow).current * 6 * dt;
      if (b.y <= surfaceY + 4) {
        tank.bubbles.splice(i, 1);
      }
    }

    // 8. Check Algae Crew badge
    if (tank.nitrate < 10 && tank.glassAlgae.length <= 2 && tank.creatures.some(c => c.speciesId === 'blue_tang' || c.speciesId === 'sea_urchin')) {
      hooks && hooks.unlockBadge && hooks.unlockBadge('b_algae_crew');
    }
  }

  function stepCreatures(tank, dt, hooks) {
    const surfaceY = getWaterSurfaceY(tank);
    const flowInfo = D.getFlow(tank.flow);
    const shelterScore = getShelterScore(tank);
    const light = D.getLight(tank.light);

    const anemones = tank.creatures.filter(c => c.speciesId === 'sea_anemone');
    const kelpOrCorals = tank.creatures.filter(c => c.speciesId === 'giant_kelp' || c.speciesId === 'staghorn_coral');
    const cleanerShrimps = tank.creatures.filter(c => c.speciesId === 'cleaner_shrimp');
    const territorialFish = tank.creatures.filter(c => D.getSpecies(c.speciesId).guild === 'territorial');
    const predators = tank.creatures.filter(c => D.getSpecies(c.speciesId).guild === 'predator');

    const territorialPressure = territorialFish.length > shelterScore;
    if (!territorialPressure && territorialFish.length >= 1 && shelterScore >= territorialFish.length + 1) {
      hooks && hooks.unlockBadge && hooks.unlockBadge('b_peace_caves');
    }

    // Check predator coexistence timer for badge
    const hasPredator = predators.length > 0;
    const hasSmallFish = tank.creatures.some(c => D.getSpecies(c.speciesId).sizeTier === 1 && D.getSpecies(c.speciesId).locomotion === 'swim');
    if (hasPredator && hasSmallFish && predators.every(p => p.hunger >= 45)) {
      tank._coexistTimer = (tank._coexistTimer || 0) + dt;
      if (tank._coexistTimer >= 120) {
        hooks && hooks.unlockBadge && hooks.unlockBadge('b_predator_tamed');
      }
    } else {
      tank._coexistTimer = Math.max(0, (tank._coexistTimer || 0) - dt * 0.5);
    }

    let totalComfort = 0;

    for (let idx = tank.creatures.length - 1; idx >= 0; idx--) {
      const c = tank.creatures[idx];
      if (!c) continue;
      const sp = D.getSpecies(c.speciesId);

      // Cooldowns & age
      c.age = (c.age || 0) + dt;
      c.stateTimer = Math.max(0, (c.stateTimer || 0) - dt);
      c.spawnCooldown = Math.max(0, (c.spawnCooldown || 0) - dt);
      c.puffedTimer = Math.max(0, (c.puffedTimer || 0) - dt);
      c.punchCooldown = Math.max(0, (c.punchCooldown || 0) - dt);
      c.phase = (c.phase || 0) + dt * (sp.locomotion === 'pulse' ? 2.8 : sp.locomotion === 'glide' ? 3.2 : 4.6);

      // Initialize growth if loading older save
      if (typeof c.growth !== 'number') {
        c.growth = c.scale < sp.baseScale * 0.8 ? 18 : 78;
      }

      // Environmental suitability check
      const warnings = [];
      let comfortTarget = 98;
      if (tank.temp < sp.tempRange[0] || tank.temp > sp.tempRange[1]) {
        const diff = tank.temp < sp.tempRange[0] ? sp.tempRange[0] - tank.temp : tank.temp - sp.tempRange[1];
        comfortTarget -= Math.min(48, diff * 11);
        warnings.push(tank.temp < sp.tempRange[0] ? '水温偏低' : '水温偏高');
      }
      if (tank.salinity < sp.salinityRange[0] || tank.salinity > sp.salinityRange[1]) {
        const sDiff = tank.salinity < sp.salinityRange[0] ? (sp.salinityRange[0] - tank.salinity) : (tank.salinity - sp.salinityRange[1]);
        comfortTarget -= Math.min(44, sDiff * 12000);
        warnings.push(tank.salinity > sp.salinityRange[1] ? '盐度偏高需补淡水' : '盐度偏低');
      }
      if (tank.flow < sp.flowRange[0] || tank.flow > sp.flowRange[1]) {
        comfortTarget -= 24;
        warnings.push(tank.flow > sp.flowRange[1] ? '水流过强' : '水流过弱');
      }
      if (tank.ammonia > 0.15) {
        comfortTarget -= Math.min(45, tank.ammonia * 48);
        warnings.push('氨氮偏高');
      }
      if (tank.nitrate > 30) {
        comfortTarget -= Math.min(24, (tank.nitrate - 30) * 0.6);
        warnings.push('硝酸盐偏高');
      }

      // Hunger decay
      if (sp.id === 'giant_kelp') {
        c.hunger = clamp(light.photoBoost > 0.25 ? c.hunger + 3.5 * dt : c.hunger - 0.35 * dt, 20, 100);
      } else {
        const hungerDrain = (sp.locomotion === 'sessile' ? 0.18 : sp.guild === 'predator' ? 0.36 : 0.34) * dt;
        c.hunger = clamp(c.hunger - hungerDrain, 0, 100);
      }
      if (c.hunger < 25) {
        comfortTarget -= (25 - c.hunger) * 1.1;
        warnings.push('饥饿寻食中');
      }

      // Mandarinfish niche bonus: grazes micro-copepods on mature live rocks
      if (c.speciesId === 'mandarinfish' && tank.hardscapes.some(h => h.type === 'live_rock')) {
        c.hunger = clamp(c.hunger + 0.18 * dt, 0, 100);
      }

      // Sessile Cnidarian Space Competition (Sea Anemone vs Staghorn Coral < 55px)
      if (c.speciesId === 'sea_anemone' || c.speciesId === 'staghorn_coral') {
        let crowded = false;
        for (const other of tank.creatures) {
          if (other === c) continue;
          if ((other.speciesId === 'sea_anemone' || other.speciesId === 'staghorn_coral') && dist(c.x, c.y, other.x, other.y) < 55) {
            crowded = true;
            break;
          }
        }
        if (crowded) {
          comfortTarget -= 26;
          warnings.push('触手过近相互灼伤');
          if (Math.random() < 0.04 * dt) {
            pushLog(tank, `${sp.name} 与邻近珊瑚/海葵间距过近，发生刺细胞空间竞争`, 'warn');
          }
        }
      }

      c.warnings = warnings;
      c.comfort = clamp(c.comfort + (comfortTarget - c.comfort) * 0.25 * dt, 0, 100);

      // === BIOLOGICAL GROWTH SIMULATION ===
      const prevStage = D.getGrowthStage(c.growth);
      if (c.comfort >= 60 && c.hunger >= 35 && c.growth < 100) {
        const speedMult = c.growth < 35 ? 0.9 : c.growth < 75 ? 0.6 : 0.35;
        const qualityMult = (c.comfort / 100) * (0.7 + (c.hunger / 100) * 0.6);
        c.growth = clamp(c.growth + speedMult * qualityMult * dt, 0, 100);
      }
      const nextStage = D.getGrowthStage(c.growth);
      if (nextStage.id !== prevStage.id) {
        const cm = D.getCreatureLengthCm(c.speciesId, c.growth);
        pushLog(tank, `🌱 成长蜕变：${c.customName || sp.name} 长大至 ${cm} cm，步入【${nextStage.name}】！`, 'good');
        hooks && hooks.unlockBadge && hooks.unlockBadge('b_growth');
        hooks && hooks.spawnRing && hooks.spawnRing(c.x, c.y, '#3fb6c9', 40);
        hooks && hooks.spawnFx && hooks.spawnFx(c.x, c.y - 24, 'good', `🌱 ${nextStage.name}`);
        hooks && hooks.playSound && hooks.playSound('chime');
      }
      // Smoothly map growth 0..100 to visible physical scale (0.46x tiny juvenile -> 1.18x elder)
      const targetScale = sp.baseScale * (0.46 + (c.growth / 100) * 0.72);
      c.scale += (targetScale - c.scale) * Math.min(1, 3.5 * dt);

      // Health recovery or gentle decline under severe stress (never instant sudden death)
      if (c.comfort >= 60 && c.hunger >= 25) {
        c.health = clamp(c.health + 1.2 * dt, 0, 100);
      } else if (c.comfort < 25 || c.hunger <= 3) {
        c.health = clamp(c.health - 0.65 * dt, 10, 100);
      }

      totalComfort += c.comfort;

      // Helper for food-driven growth boost
      const applyMealGrowth = (amount) => {
        c.mealsEaten = (c.mealsEaten || 0) + 1;
        if (c.growth < 100) {
          c.growth = clamp(c.growth + amount, 0, 100);
          hooks && hooks.spawnFx && hooks.spawnFx(c.x, c.y - 18, 'good', `+成长`);
        }
      };

      // === SESSILE LOCOMOTION ===
      if (sp.locomotion === 'sessile') {
        if (c.speciesId !== 'giant_kelp') {
          for (let fi = tank.foods.length - 1; fi >= 0; fi--) {
            const f = tank.foods[fi];
            if (sp.diet.includes(f.type) && dist(c.x, c.y, f.x, f.y) < 34) {
              c.hunger = clamp(c.hunger + D.getFood(f.type).nutrition, 0, 100);
              applyMealGrowth(5.5);
              c.state = 'symbiosis';
              c.stateText = '触手捕获浮游饵料并缓慢生长';
              tank.foods.splice(fi, 1);
              break;
            }
          }
        }
        if (c.speciesId === 'sea_anemone') {
          const hosted = tank.creatures.some(o => o.speciesId === 'clownfish' && dist(o.x, o.y, c.x, c.y) < 62);
          if (hosted) {
            c.comfort = clamp(c.comfort + 4 * dt, 0, 100);
            c.state = 'symbiosis';
            c.stateText = '与小丑鱼互利共生中';
          } else {
            c.state = 'idle';
            c.stateText = '触手随潮汐轻摆';
          }
        } else if (c.speciesId === 'staghorn_coral') {
          c.state = light.id === 'actinic' || light.id === 'moonlight' ? 'symbiosis' : 'idle';
          c.stateText = c.state === 'symbiosis' ? '在蓝光下释放萤光蛋白' : '虫黄藻进行光合作用';
        } else {
          c.state = 'idle';
          c.stateText = light.photoBoost > 0.3 ? '吸收硝酸盐并释放氧气泡' : '随浪摇曳休憩';
        }
        continue;
      }

      // === MOBILE CREATURE AI ===
      let targetX = c.tx ?? c.x;
      let targetY = c.ty ?? c.y;
      let moveSpeed = sp.speed * (0.85 + (c.growth / 100) * 0.25);

      const minY = sp.locomotion === 'bottom' ? D.SAND_TOP_Y + 4
        : sp.locomotion === 'glide' ? D.SAND_TOP_Y - 125
        : sp.locomotion === 'bottom_glass' ? surfaceY + 40
        : surfaceY + 30;
      const maxY = sp.locomotion === 'bottom' ? D.SAND_TOP_Y + 26
        : sp.locomotion === 'glide' ? D.SAND_TOP_Y - 22
        : sp.locomotion === 'bottom_glass' ? D.SAND_TOP_Y + 20
        : D.SAND_TOP_Y - 16;

      // 1. Check if fleeing from a stalking predator
      let activeThreat = null;
      if (sp.id !== 'sea_urchin' && sp.id !== 'red_starfish') {
        for (const p of predators) {
          if (p !== c && p.state === 'hunting' && p.targetId === c.id && dist(c.x, c.y, p.x, p.y) < 210) {
            activeThreat = p;
            break;
          }
        }
      }

      // Pufferfish inflates to deter threats!
      if (activeThreat && c.speciesId === 'pufferfish') {
        c.puffedTimer = 5.5;
        c.state = 'chasing';
        c.stateText = '鼓气成圆球逼退掠食者！';
        activeThreat.state = 'idle';
        activeThreat.targetId = null;
        hooks && hooks.unlockBadge && hooks.unlockBadge('b_puffer');
        hooks && hooks.spawnRing && hooks.spawnRing(c.x, c.y, '#e58359', 48);
        pushLog(tank, `🐡 防御反制：狗头河豚鼓气成带刺圆球，成功吓退了 ${D.getSpecies(activeThreat.speciesId).name}`, 'good');
        activeThreat = null;
      }

      if (activeThreat) {
        c.state = 'fleeing';
        c.stateText = `躲避 ${D.getSpecies(activeThreat.speciesId).name} 追击`;
        moveSpeed = sp.speed * 1.52;
        let refuge = null;
        if (c.speciesId === 'clownfish' && anemones.length > 0) {
          refuge = anemones[0];
        } else if (kelpOrCorals.length > 0) {
          refuge = kelpOrCorals[0];
        } else if (tank.hardscapes.length > 0) {
          refuge = tank.hardscapes[0];
        }
        if (refuge) {
          targetX = refuge.x;
          targetY = Math.min(maxY, refuge.y - 24);
        } else {
          targetX = c.x < activeThreat.x ? 70 : D.LOGICAL_WIDTH - 70;
          targetY = surfaceY + 50;
        }
      } else {
        // 2. Predator hunting & ambush logic
        let handled = false;
        if (sp.guild === 'predator' || c.speciesId === 'mantis_shrimp') {
          const isNightOrDim = light.id === 'moonlight' || light.id === 'off' || light.id === 'actinic' || light.id === 'sunset';
          const meat = tank.foods.find(f => sp.diet.includes(f.type));
          if (meat && c.hunger < 86) {
            c.state = 'foraging';
            c.stateText = '循着肉香游向鲜虾肉';
            targetX = meat.x;
            targetY = clamp(meat.y, minY, maxY);
            moveSpeed = sp.speed * 1.38;
            handled = true;
          } else if (c.hunger < 54 && c.growth >= 35) {
            // Predator selects species-appropriate prey
            const prey = tank.creatures.find(o => {
              if (o === c) return false;
              const osp = D.getSpecies(o.speciesId);
              if (osp.locomotion === 'sessile' || o.speciesId === 'sea_urchin' || o.speciesId === 'red_starfish') return false;
              if (o.speciesId === 'pufferfish' && o.puffedTimer > 0) return false;

              // Niche-specific prey matching
              const isCrustaceanHunter = c.speciesId === 'octopus' || c.speciesId === 'mantis_shrimp' || c.speciesId === 'pufferfish';
              if (isCrustaceanHunter) {
                if (o.speciesId !== 'hermit_crab' && o.speciesId !== 'cleaner_shrimp') return false;
              } else {
                if (osp.sizeTier !== 1) return false;
                if (o.speciesId === 'hermit_crab') return false;
              }

              // Refuge protection checks
              if (o.speciesId === 'clownfish' && anemones.some(a => dist(o.x, o.y, a.x, a.y) < 52)) return false;
              if (kelpOrCorals.some(k => k.speciesId === 'giant_kelp' && dist(o.x, o.y, k.x, k.y) < 42)) return false;
              return true;
            });

            if (prey) {
              c.state = 'hunting';
              c.targetId = prey.id;
              c.stateText = `饥饿潜猎盯上 ${D.getSpecies(prey.speciesId).name}`;
              targetX = prey.x;
              targetY = clamp(prey.y, minY, maxY);
              const dPrey = dist(c.x, c.y, prey.x, prey.y);
              moveSpeed = dPrey < 95 ? sp.speed * 1.55 : sp.speed * 1.22;
              handled = true;

              if (Math.random() < 0.06 * dt) {
                pushLog(tank, `⚠️ 捕食警戒：${sp.name} 正在潜行追逐 ${D.getSpecies(prey.speciesId).name}！投喂虾肉可化解`, 'warn');
              }

              const inRefuge = tank.hardscapes.some(h => dist(prey.x, prey.y, h.x, h.y) < 46)
                || anemones.some(a => dist(prey.x, prey.y, a.x, a.y) < 52)
                || kelpOrCorals.some(k => k.speciesId === 'giant_kelp' && dist(prey.x, prey.y, k.x, k.y) < 44);
              if (c.hunger < 30 && !inRefuge && dPrey < 26) {
                const pIdx = tank.creatures.indexOf(prey);
                if (pIdx !== -1) {
                  const preyName = D.getSpecies(prey.speciesId).name;
                  tank.creatures.splice(pIdx, 1);
                  c.hunger = clamp(c.hunger + 60, 0, 100);
                  applyMealGrowth(9);
                  c.state = 'idle';
                  c.targetId = null;
                  hooks && hooks.spawnRing && hooks.spawnRing(prey.x, prey.y, '#e58359', 42);
                  pushLog(tank, `🦈 自然食物链：饥饿的 ${sp.name} 成功捕食了缺少掩体的 ${preyName}`, 'danger');
                  hooks && hooks.playSound && hooks.playSound('splash');
                  continue;
                }
              }
            }
          }

          // Moray Eel & Octopus rock cave competition!
          if (!handled && (c.speciesId === 'moray_eel' || c.speciesId === 'octopus') && tank.hardscapes.length > 0) {
            const rivalCaveHunter = tank.creatures.find(o => o !== c && (o.speciesId === 'moray_eel' || o.speciesId === 'octopus') && dist(c.x, c.y, o.x, o.y) < 70);
            if (rivalCaveHunter && Math.random() < 0.12 * dt) {
              c.state = 'chasing';
              c.stateText = `与 ${D.getSpecies(rivalCaveHunter.speciesId).name} 争夺礁石洞穴`;
              hooks && hooks.spawnRing && hooks.spawnRing(c.x, c.y, '#3fb6c9', 38);
              if (c.speciesId === 'octopus') {
                hooks && hooks.spawnInk && hooks.spawnInk(c.x, c.y);
              }
              pushLog(tank, `⚔️ 洞穴争夺：${sp.name} 与 ${D.getSpecies(rivalCaveHunter.speciesId).name} 在礁石洞口展开领地对峙`, 'warn');
              handled = true;
            } else if (c.speciesId === 'moray_eel' && !isNightOrDim && c.hunger > 45) {
              const cave = tank.hardscapes[0];
              c.state = 'hiding';
              c.stateText = '白天蛰伏在礁石阴影中';
              targetX = cave.x + Math.sin(tank.simTime * 0.5 + c.seed) * 26;
              targetY = Math.min(maxY, cave.y + 8);
              moveSpeed = sp.speed * 0.65;
              handled = true;
            }
          }
        }

        // 3. Foraging for floating/sunken food
        if (!handled && c.hunger < 88 && tank.foods.length > 0) {
          let bestFood = null;
          let bestD = Infinity;
          for (const f of tank.foods) {
            if (!sp.diet.includes(f.type)) continue;
            if (sp.locomotion === 'bottom' && f.y < D.SAND_TOP_Y - 35) continue;
            const d = dist(c.x, c.y, f.x, f.y);
            if (d < bestD) {
              bestD = d;
              bestFood = f;
            }
          }
          if (bestFood) {
            c.state = 'foraging';
            c.stateText = `追逐${D.getFood(bestFood.type).name}`;
            targetX = bestFood.x;
            targetY = clamp(bestFood.y, minY, maxY);
            moveSpeed = sp.speed * (c.speciesId === 'blue_tang' ? 1.48 : 1.22);
            handled = true;

            if (bestD < 24) {
              const fIdx = tank.foods.indexOf(bestFood);
              if (fIdx !== -1) {
                tank.foods.splice(fIdx, 1);
                c.hunger = clamp(c.hunger + D.getFood(bestFood.type).nutrition, 0, 100);
                applyMealGrowth(6.5);
                c.state = 'idle';
                hooks && hooks.playSound && hooks.playSound('bubble');
              }
            }
          }
        }

        // 4. Algae grazing on glassAlgae spots (Blue Tang, Sea Urchin, Bicolor Blenny)
        if (!handled && sp.diet.includes('glass_algae') && tank.glassAlgae.length > 0 && (c.hunger < 78 || Math.random() < 0.25)) {
          let bestAlgae = null;
          let bestD = Infinity;
          for (const a of tank.glassAlgae) {
            const d = dist(c.x, c.y, a.x, a.y);
            if (d < bestD) {
              bestD = d;
              bestAlgae = a;
            }
          }
          if (bestAlgae) {
            c.state = 'foraging';
            c.stateText = '正在啃食缸壁绿藻';
            targetX = bestAlgae.x;
            targetY = clamp(bestAlgae.y, minY, maxY);
            moveSpeed = sp.speed * 0.95;
            handled = true;
            if (bestD < 24) {
              bestAlgae.alpha -= 0.28 * dt;
              c.hunger = clamp(c.hunger + 16 * dt, 0, 100);
              if (bestAlgae.alpha <= 0.08) {
                const aIdx = tank.glassAlgae.indexOf(bestAlgae);
                if (aIdx !== -1) tank.glassAlgae.splice(aIdx, 1);
                applyMealGrowth(4.5);
                pushLog(tank, `🌿 ${sp.name} 啃干净了一处缸壁绿藻斑`, 'good');
              }
            }
          }
        }

        // 5. Clownfish symbiosis with Sea Anemone
        if (!handled && c.speciesId === 'clownfish' && anemones.length > 0) {
          const host = anemones[idx % anemones.length];
          if (c.state === 'symbiosis' || Math.random() < 0.015) {
            c.state = 'symbiosis';
            c.stateText = '在海葵触手间欢快穿梭';
            targetX = host.x + Math.sin(tank.simTime * 1.4 + c.seed) * 38;
            targetY = clamp(host.y - 28 + Math.cos(tank.simTime * 1.8 + c.seed) * 20, minY, maxY);
            if (dist(c.x, c.y, host.x, host.y) < 55) {
              hooks && hooks.unlockBadge && hooks.unlockBadge('b_symbiosis');
              if (!tank._loggedSymbiosis) {
                tank._loggedSymbiosis = true;
                pushLog(tank, '🧡 公子小丑鱼与紫点海葵建立了互利共生关系', 'good');
              }
            }
            handled = true;
          }
        }

        // 6. Seahorse anchoring on Giant Kelp or Staghorn Coral
        if (!handled && c.speciesId === 'seahorse' && kelpOrCorals.length > 0) {
          const anchor = kelpOrCorals[idx % kelpOrCorals.length];
          c.state = 'anchoring';
          c.stateText = `卷尾攀附在${D.getSpecies(anchor.speciesId).name}上`;
          const anchorY = anchor.speciesId === 'giant_kelp' ? anchor.y - 125 : anchor.y - 42;
          targetX = anchor.x + Math.sin(c.seed) * 16;
          targetY = clamp(anchorY + Math.sin(tank.simTime + c.seed) * 10, minY, maxY);
          if (dist(c.x, c.y, targetX, targetY) < 28) {
            hooks && hooks.unlockBadge && hooks.unlockBadge('b_seahorse');
          }
          handled = true;
        }

        // 7. Cleaner Shrimp cleaning station
        if (!handled && c.speciesId === 'cleaner_shrimp') {
          const stationRock = tank.hardscapes[0];
          const sx = stationRock ? stationRock.x : 580;
          const sy = stationRock ? clamp(stationRock.y - 10, minY, maxY) : D.SAND_TOP_Y - 18;
          const patient = tank.creatures.find(o => o !== c && (D.getSpecies(o.speciesId).locomotion === 'swim' || D.getSpecies(o.speciesId).locomotion === 'hover') && dist(c.x, c.y, o.x, o.y) < 50);
          if (patient) {
            c.state = 'cleaning';
            c.stateText = `正在为 ${D.getSpecies(patient.speciesId).name} 清洁体表`;
            patient.health = clamp(patient.health + 4 * dt, 0, 100);
            patient.comfort = clamp(patient.comfort + 5 * dt, 0, 100);
            hooks && hooks.unlockBadge && hooks.unlockBadge('b_cleaner');
            if (!tank._loggedClean) {
              tank._loggedClean = true;
              pushLog(tank, `🦐 红白医生虾设立的清洁站正在为 ${D.getSpecies(patient.speciesId).name} 梳理寄生虫`, 'good');
            }
          } else {
            c.state = 'idle';
            c.stateText = '在礁石旁挥动触须等待鱼儿';
          }
          targetX = sx + Math.sin(tank.simTime * 0.6 + c.seed) * 28;
          targetY = sy;
          handled = true;
        }

        // 8. Visiting cleaner station when stressed
        if (!handled && sp.locomotion === 'swim' && cleanerShrimps.length > 0 && c.comfort < 74 && Math.random() < 0.025) {
          const shrimp = cleanerShrimps[0];
          c.state = 'cleaning';
          c.stateText = '前往医生虾清洁站减压';
          targetX = shrimp.x + (Math.random() - 0.5) * 24;
          targetY = clamp(shrimp.y - 16, minY, maxY);
          handled = true;
        }

        // 9. Mantis Shrimp Sonic Punch & Territorial Defense
        if (!handled && c.speciesId === 'mantis_shrimp' && c.punchCooldown <= 0) {
          const intruder = tank.creatures.find(o => o !== c && (o.y > D.SAND_TOP_Y - 55) && D.getSpecies(o.speciesId).locomotion !== 'sessile' && dist(c.x, c.y, o.x, o.y) < 62);
          if (intruder) {
            c.punchCooldown = 6.5;
            c.state = 'chasing';
            c.stateText = `打出音爆拳驱离 ${D.getSpecies(intruder.speciesId).name}！`;
            intruder.comfort = clamp(intruder.comfort - 8, 0, 100);
            intruder.tx = clamp(intruder.x + (intruder.x < c.x ? -90 : 90), 50, D.LOGICAL_WIDTH - 50);
            hooks && hooks.spawnRing && hooks.spawnRing((c.x + intruder.x) * 0.5, (c.y + intruder.y) * 0.5, '#3fb6c9', 54);
            hooks && hooks.spawnFx && hooks.spawnFx(c.x, c.y - 20, 'warn', '💥 音爆拳');
            hooks && hooks.unlockBadge && hooks.unlockBadge('b_puffer');
            hooks && hooks.playSound && hooks.playSound('tap');
            pushLog(tank, `💥 领地冲击：雀尾螳螂虾打出空化音爆拳，震退了靠近岩缝的 ${D.getSpecies(intruder.speciesId).name}`, 'warn');
            handled = true;
          }
        }

        // 10. Territorial competition (Damselfish & Bicolor Blenny)
        if (!handled && sp.guild === 'territorial' && (territorialPressure || c.speciesId === 'damselfish')) {
          const range = territorialPressure ? 135 : 68;
          const rival = tank.creatures.find(o => o !== c && D.getSpecies(o.speciesId).sizeTier === 1 && D.getSpecies(o.speciesId).locomotion !== 'sessile' && dist(c.x, c.y, o.x, o.y) < range);
          if (rival) {
            c.state = 'chasing';
            c.stateText = territorialPressure
              ? `领地庇护不足，驱赶 ${D.getSpecies(rival.speciesId).name}`
              : `巡逻领地，轻啄驱离 ${D.getSpecies(rival.speciesId).name}`;
            targetX = rival.x;
            targetY = rival.y;
            moveSpeed = sp.speed * 1.25;
            rival.comfort = clamp(rival.comfort - 3.5 * dt, 0, 100);
            if (dist(c.x, c.y, rival.x, rival.y) < 30 && Math.random() < 0.25 * dt) {
              hooks && hooks.spawnRing && hooks.spawnRing(rival.x, rival.y, '#e58359', 26);
              pushLog(tank, `⚔️ 领地竞争：${sp.name} 正在驱赶闯入领地的 ${D.getSpecies(rival.speciesId).name}`, 'warn');
            }
            handled = true;
          }
        }

        // 11. Hermit crab tussle on sandbed
        if (!handled && c.speciesId === 'hermit_crab') {
          const otherCrab = tank.creatures.find(o => o !== c && o.speciesId === 'hermit_crab' && dist(c.x, c.y, o.x, o.y) < 38);
          if (otherCrab) {
            c.state = 'chasing';
            c.stateText = '与同伴在底砂狭路碰壳推搡';
            targetX = clamp(c.x + (c.x < otherCrab.x ? -45 : 45), 40, D.LOGICAL_WIDTH - 40);
            targetY = clamp(D.SAND_TOP_Y + 12, minY, maxY);
            if (Math.random() < 0.05 * dt) {
              hooks && hooks.spawnRing && hooks.spawnRing(c.x, c.y, '#d4683f', 22);
              pushLog(tank, '🐚 两只蓝脚寄居蟹在底砂狭路相逢，轻轻碰壳宣示地盘', 'info');
            }
            handled = true;
          }
        }

        // 12. Default relaxed wandering
        if (!handled) {
          c.state = 'idle';
          c.stateText = c.puffedTimer > 0 ? '鼓气防御警戒中'
            : sp.locomotion === 'pulse' ? '随水流舒展律动浮游'
            : sp.locomotion === 'glide' ? '展开翼鳍贴近底砂滑翔'
            : sp.locomotion === 'bottom_glass' ? '贴着玻璃与底砂缓慢爬行'
            : sp.locomotion === 'perch' ? '蹲在礁石平台东张西望'
            : '在海缸中自在巡游';

          if (c.stateTimer <= 0 || dist(c.x, c.y, targetX, targetY) < 18) {
            c.stateTimer = 2.5 + Math.random() * 4.5;
            targetX = 56 + Math.random() * (D.LOGICAL_WIDTH - 112);
            if ((sp.locomotion === 'perch' || c.speciesId === 'mandarinfish') && tank.hardscapes.length > 0 && Math.random() < 0.65) {
              const rock = tank.hardscapes[Math.floor(Math.random() * tank.hardscapes.length)];
              targetX = clamp(rock.x + (Math.random() - 0.5) * 75, 56, D.LOGICAL_WIDTH - 56);
              targetY = clamp(rock.y - 24, minY, maxY);
            } else {
              targetY = minY + Math.random() * Math.max(12, maxY - minY);
            }
          }
        }
      }

      c.tx = targetX;
      c.ty = targetY;

      // Apply movement + subtle current push
      const dx = targetX - c.x;
      const dy = targetY - c.y;
      const d = Math.hypot(dx, dy);
      if (d > 2) {
        const vx = (dx / d) * moveSpeed + flowInfo.current * 8 * Math.sin(tank.simTime * 0.5 + c.seed);
        const vy = (dy / d) * moveSpeed * (sp.locomotion === 'bottom' ? 0.45 : 0.85);
        c.x = clamp(c.x + vx * dt, 34, D.LOGICAL_WIDTH - 34);
        c.y = clamp(c.y + vy * dt, minY, maxY);
        if (Math.abs(dx) > 4) {
          c.dir = dx >= 0 ? 1 : -1;
        }
      } else if (sp.locomotion === 'pulse') {
        c.y = clamp(c.y + Math.sin(c.phase) * 7 * dt, minY, maxY);
      }

      // 13. Natural Spawning Check when harmony >= 82 & both mates are Adult (growth >= 75)
      const maxCap = tank.maxCreatures || 20;
      if (tank.harmony >= 82 && tank.creatures.length < maxCap && c.spawnCooldown <= 0 && c.hunger > 72 && c.comfort > 80 && c.growth >= 75 && sp.guild !== 'predator') {
        const mate = tank.creatures.find(o => o !== c && o.speciesId === c.speciesId && o.spawnCooldown <= 0 && o.hunger > 70 && o.growth >= 75 && dist(c.x, c.y, o.x, o.y) < 60);
        if (mate && Math.random() < 0.008 * dt) {
          c.spawnCooldown = 240;
          mate.spawnCooldown = 240;
          const baby = createCreatureInstance(c.speciesId, c.x + 12, c.y + 8, true);
          tank.creatures.push(baby);
          pushLog(tank, `✨ 生命新芽！稳定的生态孕育出了一只【幼体】${sp.name}`, 'good');
          hooks && hooks.unlockBadge && hooks.unlockBadge('b_spawn');
          hooks && hooks.unlockCodex && hooks.unlockCodex(c.speciesId);
          hooks && hooks.playSound && hooks.playSound('chime');
        }
      }
    }

    // Recompute tank Harmony score (0..100)
    const avgComfort = tank.creatures.length > 0 ? totalComfort / tank.creatures.length : 92;
    const waterPenalty = tank.ammonia * 26 + Math.max(0, tank.nitrate - 18) * 0.7 + (tank.glassAlgae.length > 14 ? (tank.glassAlgae.length - 14) * 1.1 : 0);
    const pressurePenalty = territorialPressure ? 8 : 0;
    const rawHarmony = avgComfort - waterPenalty - pressurePenalty;
    tank.harmony = Math.round(clamp(rawHarmony, 5, 100));
  }

  function createCreatureInstance(speciesId, x, y, isJuvenile, initialGrowth) {
    const sp = D.getSpecies(speciesId);
    const defaultY = sp.locomotion === 'sessile'
      ? D.SAND_TOP_Y - 12
      : sp.locomotion === 'bottom'
      ? D.SAND_TOP_Y + 12
      : sp.locomotion === 'glide'
      ? D.SAND_TOP_Y - 56
      : 190 + Math.random() * 210;

    const growth = typeof initialGrowth === 'number'
      ? initialGrowth
      : isJuvenile
      ? 6
      : 16 + Math.round(Math.random() * 14);
    const scale = sp.baseScale * (0.46 + (growth / 100) * 0.72);

    return {
      id: uid('cr'),
      speciesId,
      customName: '',
      x: x !== undefined ? x : (120 + Math.random() * (D.LOGICAL_WIDTH - 240)),
      y: y !== undefined ? y : defaultY,
      tx: undefined,
      ty: undefined,
      dir: Math.random() < 0.5 ? 1 : -1,
      growth,
      scale,
      mealsEaten: 0,
      hunger: 84,
      comfort: 92,
      health: 98,
      age: 0,
      spawnCooldown: 90,
      puffedTimer: 0,
      punchCooldown: 0,
      phase: Math.random() * Math.PI * 2,
      seed: Math.random() * 100,
      state: 'idle',
      stateText: '刚刚适应海缸水流',
      warnings: [],
      targetId: null
    };
  }

  function nurtureCreature(tank, creature, hooks) {
    if (!creature) return null;
    const sp = D.getSpecies(creature.speciesId);
    const prevStage = D.getGrowthStage(creature.growth || 0);
    creature.hunger = clamp((creature.hunger || 0) + 32, 0, 100);
    creature.health = clamp((creature.health || 0) + 12, 0, 100);
    creature.mealsEaten = (creature.mealsEaten || 0) + 1;
    creature.growth = clamp((creature.growth || 0) + 16, 0, 100);
    const nextStage = D.getGrowthStage(creature.growth);
    const cm = D.getCreatureLengthCm(creature.speciesId, creature.growth);

    hooks && hooks.spawnRing && hooks.spawnRing(creature.x, creature.y, '#3fb6c9', 42);
    if (nextStage.id !== prevStage.id) {
      pushLog(tank, `🌱 营养长大：${creature.customName || sp.name} 长至 ${cm} cm，晋升【${nextStage.name}】！`, 'good');
      hooks && hooks.unlockBadge && hooks.unlockBadge('b_growth');
      hooks && hooks.spawnFx && hooks.spawnFx(creature.x, creature.y - 24, 'good', `🌱 ${nextStage.name}!`);
      hooks && hooks.playSound && hooks.playSound('chime');
    } else {
      hooks && hooks.spawnFx && hooks.spawnFx(creature.x, creature.y - 22, 'good', `🧪 +16% (${cm}cm)`);
      hooks && hooks.playSound && hooks.playSound('bubble');
    }
    return { prevStage, nextStage, cm };
  }

  function doseTankNutrients(tank, hooks) {
    let grownCount = 0;
    let evolvedNames = [];
    for (const c of tank.creatures) {
      const sp = D.getSpecies(c.speciesId);
      const prevStage = D.getGrowthStage(c.growth || 0);
      c.hunger = clamp((c.hunger || 0) + 14, 0, 100);
      c.health = clamp((c.health || 0) + 8, 0, 100);
      if ((c.growth || 0) < 100) {
        c.growth = clamp((c.growth || 0) + 9, 0, 100);
        grownCount++;
        const nextStage = D.getGrowthStage(c.growth);
        if (nextStage.id !== prevStage.id) {
          evolvedNames.push(`${c.customName || sp.name}→${nextStage.name}`);
          hooks && hooks.unlockBadge && hooks.unlockBadge('b_growth');
        }
        hooks && hooks.spawnFx && hooks.spawnFx(c.x, c.y - 20, 'good', '🧪 +成长');
      }
    }
    // Spawn sparkling nutrient bubbles
    for (let i = 0; i < 16; i++) {
      if (tank.bubbles.length < 90) {
        tank.bubbles.push({
          x: 80 + Math.random() * (D.LOGICAL_WIDTH - 160),
          y: D.SAND_TOP_Y - 10 - Math.random() * 140,
          r: 2 + Math.random() * 2.4,
          vy: 36 + Math.random() * 26,
          alpha: 0.72
        });
      }
    }
    if (evolvedNames.length > 0) {
      pushLog(tank, `🧪 滴加全缸成长营养液：${evolvedNames.join('、')} 完成成长蜕变！`, 'good');
      hooks && hooks.playSound && hooks.playSound('chime');
    } else {
      pushLog(tank, `🧪 滴加了全缸成长营养液，${grownCount} 只海洋生物茁壮成长`, 'good');
      hooks && hooks.playSound && hooks.playSound('splash');
    }
    return grownCount;
  }

  function createHardscapeInstance(type, x, y, flipped) {
    return {
      id: uid('hs'),
      type,
      x: x !== undefined ? x : (200 + Math.random() * (D.LOGICAL_WIDTH - 400)),
      y: y !== undefined ? y : D.SAND_TOP_Y - 36,
      flipped: !!flipped
    };
  }

  function topOffROWater(tank, amount) {
    const prev = tank.waterLevel;
    tank.waterLevel = clamp(tank.waterLevel + (amount || 6), 80, 100);
    tank.salinity = +(1 + (tank.baseSaltMass - 1) * (100 / tank.waterLevel)).toFixed(4);
    return tank.waterLevel - prev;
  }

  function siphonWaterChange(tank) {
    tank.waterLevel = 100;
    tank.baseSaltMass = +(tank.baseSaltMass + (1.025 - tank.baseSaltMass) * 0.5).toFixed(4);
    tank.salinity = 1.025;
    tank.ammonia = +(tank.ammonia * 0.45).toFixed(3);
    tank.nitrate = +(tank.nitrate * 0.55).toFixed(2);
    tank.ph = +(tank.ph + (8.2 - tank.ph) * 0.55).toFixed(2);
    // Siphon settled food/detritus
    tank.foods = tank.foods.filter(f => f.y < D.SAND_TOP_Y - 10);
    pushLog(tank, '🪣 完成 35% 虹吸换水，底砂残饵已吸除，氨氮与硝酸盐大幅下降', 'good');
  }

  function getEcoBreakdown(tank) {
    const shelter = getShelterScore(tank);
    const territorial = tank.creatures.filter(c => D.getSpecies(c.speciesId).guild === 'territorial').length;
    const nitrify = getNitrificationPower(tank);
    const hasClown = tank.creatures.some(c => c.speciesId === 'clownfish');
    const hasAnemone = tank.creatures.some(c => c.speciesId === 'sea_anemone');
    const hasCleaner = tank.creatures.some(c => c.speciesId === 'cleaner_shrimp');
    const hasKelp = tank.creatures.some(c => c.speciesId === 'giant_kelp');
    const hungryPredators = tank.creatures.filter(c => D.getSpecies(c.speciesId).guild === 'predator' && c.hunger < 45);

    const rows = [
      {
        label: '硝化过滤能力',
        value: nitrify >= 0.85 ? '充沛' : nitrify >= 0.55 ? '良好' : '偏弱（建议加活石）',
        tone: nitrify >= 0.55 ? 'good' : 'warn'
      },
      {
        label: '岩洞庇护 vs 领地压力',
        value: `${shelter} 庇护 / ${territorial} 领地鱼`,
        tone: territorial > shelter ? 'warn' : 'good'
      },
      {
        label: '生物共生网络',
        value: [
          hasClown && hasAnemone ? '小丑鱼×海葵' : null,
          hasCleaner ? '医生虾清洁站' : null,
          hasKelp ? '巨藻氧吧' : null
        ].filter(Boolean).join(' · ') || '尚未形成显著共生',
        tone: (hasClown && hasAnemone) || hasCleaner ? 'good' : 'info'
      },
      {
        label: '食物链警戒',
        value: hungryPredators.length > 0
          ? `${hungryPredators.map(p => D.getSpecies(p.speciesId).name).join('、')} 饥饿觅食中`
          : '和平共存',
        tone: hungryPredators.length > 0 ? 'danger' : 'good'
      }
    ];
    return rows;
  }

  global.AquariumEcology = {
    clamp,
    dist,
    uid,
    pushLog,
    getWaterSurfaceY,
    getShelterScore,
    getNitrificationPower,
    stepWaterChemistry,
    stepCreatures,
    createCreatureInstance,
    nurtureCreature,
    doseTankNutrients,
    createHardscapeInstance,
    topOffROWater,
    siphonWaterChange,
    getEcoBreakdown
  };
})(window);
