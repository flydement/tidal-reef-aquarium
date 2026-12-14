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
    if (tank.ecologyLog.length > 35) {
      tank.ecologyLog.length = 35;
    }
  }

  function getWaterSurfaceY(tank) {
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
      else if (c.speciesId === 'sea_fan') score += 0.5;
      else if (c.speciesId === 'staghorn_coral' || c.speciesId === 'brain_coral' || c.speciesId === 'bubble_coral') score += 0.35;
    }
    return Math.round(score * 10) / 10;
  }

  function getNitrificationPower(tank) {
    let power = 0.25;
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

  function isCreatureInRefuge(tank, prey, anemones, anchors) {
    if (prey.speciesId === 'clownfish' && anemones.some(a => dist(prey.x, prey.y, a.x, a.y) < 56)) {
      return true;
    }
    if (anchors.some(k => (k.speciesId === 'giant_kelp' || k.speciesId === 'sea_fan') && dist(prey.x, prey.y, k.x, k.y) < 48)) {
      return true;
    }
    if (tank.hardscapes.some(h => dist(prey.x, prey.y, h.x, h.y) < 48)) {
      return true;
    }
    return false;
  }

  function canPredatorTarget(predator, predatorSp, prey, preySp) {
    if (prey === predator) return false;
    if (preySp.locomotion === 'sessile' || preySp.locomotion === 'burrow') return false;
    if (preySp.defense === 'spines' || prey.speciesId === 'red_starfish' || prey.speciesId === 'green_turtle') return false;
    if (prey.speciesId === 'pufferfish' && prey.puffedTimer > 0) return false;
    if (preySp.defense === 'toxin' && prey.toxinTimer > 0) return false;

    // Size-ratio rule: predator must be meaningfully larger than prey
    const predPower = predatorSp.sizeTier * 40 + (predator.growth || 50) * 0.65;
    const preyPower = preySp.sizeTier * 40 + (prey.growth || 50) * 0.65;
    if (predPower < preyPower + 22) return false;

    const group = predatorSp.preyGroup || (predatorSp.id === 'octopus' || predatorSp.id === 'mantis_shrimp' || predatorSp.id === 'pufferfish' ? 'crustacean' : 'small_fish');
    if (group === 'crustacean') {
      return prey.speciesId === 'hermit_crab' || prey.speciesId === 'cleaner_shrimp' || prey.speciesId === 'pistol_shrimp';
    }
    return preySp.sizeTier === 1 && prey.speciesId !== 'hermit_crab' && prey.speciesId !== 'pistol_shrimp';
  }

  function interruptPredatorsNear(tank, x, y, radius) {
    const r = radius || 180;
    for (const c of tank.creatures) {
      if ((c.state === 'stalking' || c.state === 'lunging') && dist(c.x, c.y, x, y) < r) {
        c.state = 'idle';
        c.targetId = null;
        c.huntCharge = 0;
        c.lungeTimer = 0;
        c.huntCooldown = Math.max(c.huntCooldown || 0, 8);
      }
    }
  }

  function stepWaterChemistry(tank, dt, hooks) {
    // Optional natural circadian light cycle (Day -> Sunset -> Moonlight -> Actinic -> Day)
    if (tank.autoLightCycle) {
      tank._cycleTimer = (tank._cycleTimer || 0) + dt;
      const order = ['day', 'sunset', 'moonlight', 'actinic'];
      if (tank._cycleTimer >= 75) {
        tank._cycleTimer = 0;
        const idx = order.indexOf(tank.light);
        const nextId = order[(idx + 1) % order.length];
        tank.light = nextId;
        const nextL = D.getLight(nextId);
        pushLog(tank, `🌗 昼夜节律切换：海缸光照自然过渡为【${nextL.name}】`, 'info');
        hooks && hooks.onLightChange && hooks.onLightChange(nextId);
      }
    }

    const surfaceY = getWaterSurfaceY(tank);
    const light = D.getLight(tank.light);
    const substrate = D.getSubstrate(tank.substrate);

    // 1. Temperature slews smoothly toward heater target
    const tempDiff = tank.targetTemp - tank.temp;
    tank.temp += clamp(tempDiff * 0.28 * dt, -1.2 * dt, 1.2 * dt);

    // 2. Evaporation & salinity concentration
    const evapRate = (0.018 + Math.max(0, tank.temp - 20) * 0.0012 + tank.flow * 0.004) * dt;
    tank.waterLevel = clamp(tank.waterLevel - evapRate, 80, 100);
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
      if (c.speciesId === 'staghorn_coral' || c.speciesId === 'brain_coral' || c.speciesId === 'bubble_coral') {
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
    tank.nitrate = clamp(tank.nitrate + oxidized * 16 - nitrateAbsorption * 0.034 * dt, 0, 80);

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
        if (tank.skimmerOn && Math.random() < 0.45) {
          tank.bubbles.push({
            x: D.LOGICAL_WIDTH - 24 + (Math.random() - 0.5) * 14,
            y: D.SAND_TOP_Y - 120 - Math.random() * 80,
            r: 1.5 + Math.random() * 1.8,
            vy: 38 + Math.random() * 24,
            alpha: 0.45
          });
        }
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
    if (tank.nitrate < 10 && tank.glassAlgae.length <= 2 && tank.creatures.some(c => c.speciesId === 'blue_tang' || c.speciesId === 'sea_urchin' || c.speciesId === 'green_turtle')) {
      hooks && hooks.unlockBadge && hooks.unlockBadge('b_algae_crew');
    }
  }

  function stepCreatures(tank, dt, hooks) {
    const surfaceY = getWaterSurfaceY(tank);
    const flowInfo = D.getFlow(tank.flow);
    const shelterScore = getShelterScore(tank);
    const light = D.getLight(tank.light);

    const anemones = tank.creatures.filter(c => c.speciesId === 'sea_anemone');
    const anchors = tank.creatures.filter(c => c.speciesId === 'giant_kelp' || c.speciesId === 'staghorn_coral' || c.speciesId === 'sea_fan');
    const cleanerShrimps = tank.creatures.filter(c => c.speciesId === 'cleaner_shrimp');
    const territorialFish = tank.creatures.filter(c => D.getSpecies(c.speciesId).guild === 'territorial');
    const predators = tank.creatures.filter(c => {
      const sp = D.getSpecies(c.speciesId);
      return sp.guild === 'predator' || c.speciesId === 'mantis_shrimp';
    });
    const chromisSchool = tank.creatures.filter(c => c.speciesId === 'blue_chromis');
    const hasBlenny = tank.creatures.some(c => c.speciesId === 'bicolor_blenny');
    const hasPistol = tank.creatures.some(c => c.speciesId === 'pistol_shrimp');
    const hasKelp = tank.creatures.some(c => c.speciesId === 'giant_kelp');

    if (chromisSchool.length >= 3) {
      hooks && hooks.unlockBadge && hooks.unlockBadge('b_schooling');
    }
    if (hasKelp && tank.creatures.some(c => c.speciesId === 'leafy_seadragon')) {
      hooks && hooks.unlockBadge && hooks.unlockBadge('b_kelp_dragon');
    }
    if (tank.creatures.some(c => c.speciesId === 'moorish_idol') && tank.creatures.some(c => c.speciesId === 'emperor_angel') && tank.creatures.some(c => c.speciesId === 'royal_gramma')) {
      hooks && hooks.unlockBadge && hooks.unlockBadge('b_reef_royalty');
    }
    if (light.id === 'actinic' || light.id === 'moonlight' || light.id === 'off') {
      const biolumCount = tank.creatures.filter(c => {
        const sp = D.getSpecies(c.speciesId);
        return sp.biolum || c.speciesId === 'anglerfish' || c.speciesId === 'moon_jelly';
      }).length;
      if (biolumCount >= 2) {
        hooks && hooks.unlockBadge && hooks.unlockBadge('b_biolum');
      }
      if (tank.creatures.some(c => c.speciesId === 'flame_scallop') && tank.creatures.some(c => c.speciesId === 'sun_coral')) {
        hooks && hooks.unlockBadge && hooks.unlockBadge('b_electric_reef');
      }
    }

    // Compute Chromis school centroid for smooth schooling steering
    let schoolCx = D.LOGICAL_WIDTH * 0.5;
    let schoolCy = 220;
    if (chromisSchool.length >= 2) {
      schoolCx = chromisSchool.reduce((s, o) => s + o.x, 0) / chromisSchool.length;
      schoolCy = chromisSchool.reduce((s, o) => s + o.y, 0) / chromisSchool.length;
    }

    const territorialPressure = territorialFish.length > shelterScore;
    if (!territorialPressure && territorialFish.length >= 1 && shelterScore >= territorialFish.length + 1) {
      hooks && hooks.unlockBadge && hooks.unlockBadge('b_peace_caves');
    }

    // Check predator coexistence timer for badge
    const truePredators = tank.creatures.filter(c => D.getSpecies(c.speciesId).guild === 'predator');
    const hasSmallFish = tank.creatures.some(c => D.getSpecies(c.speciesId).sizeTier === 1 && D.getSpecies(c.speciesId).locomotion === 'swim');
    if (truePredators.length > 0 && hasSmallFish && truePredators.every(p => p.hunger >= 48)) {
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

      // Timers & phase
      c.age = (c.age || 0) + dt;
      c.stateTimer = Math.max(0, (c.stateTimer || 0) - dt);
      c.spawnCooldown = Math.max(0, (c.spawnCooldown || 0) - dt);
      c.puffedTimer = Math.max(0, (c.puffedTimer || 0) - dt);
      c.toxinTimer = Math.max(0, (c.toxinTimer || 0) - dt);
      c.punchCooldown = Math.max(0, (c.punchCooldown || 0) - dt);
      c.huntCooldown = Math.max(0, (c.huntCooldown || 0) - dt);
      c.digestTimer = Math.max(0, (c.digestTimer || 0) - dt);
      c.lungeTimer = Math.max(0, (c.lungeTimer || 0) - dt);
      c.retractTimer = Math.max(0, (c.retractTimer || 0) - dt);
      c.breathTimer = (c.breathTimer || 0) + dt;
      c.growthPulse = Math.max(0, (c.growthPulse || 0) - dt * 2.2);

      const phaseSpeed = sp.locomotion === 'pulse' ? 2.8
        : sp.locomotion === 'glide' ? 3.2
        : c.state === 'lunging' || c.state === 'fleeing' ? 8.5
        : c.state === 'stalking' ? 2.4
        : 4.6;
      c.phase = (c.phase || 0) + dt * phaseSpeed;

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

      // Hunger decay (hatchlings metabolize slightly faster; digesting predators drain slower)
      if (sp.id === 'giant_kelp') {
        c.hunger = clamp(light.photoBoost > 0.25 ? c.hunger + 3.5 * dt : c.hunger - 0.35 * dt, 20, 100);
      } else {
        const stageDrain = c.growth < 15 ? 1.2 : c.digestTimer > 0 ? 0.35 : 1.0;
        const hungerDrain = (sp.locomotion === 'sessile' ? 0.18 : sp.guild === 'predator' ? 0.36 : 0.33) * stageDrain * dt;
        c.hunger = clamp(c.hunger - hungerDrain, 0, 100);
      }
      if (c.hunger < 25) {
        comfortTarget -= (25 - c.hunger) * 1.1;
        warnings.push('饥饿寻食中');
      }

      // Enrichment & Symbiosis Bonuses
      let enrichmentMult = 1.0;
      let enrichmentTag = '';
      if (c.speciesId === 'mandarinfish' && tank.hardscapes.some(h => h.type === 'live_rock')) {
        c.hunger = clamp(c.hunger + 0.18 * dt, 0, 100);
        enrichmentMult = 1.25;
        enrichmentTag = '活石微虫加成';
      } else if (c.speciesId === 'clownfish' && anemones.some(a => dist(c.x, c.y, a.x, a.y) < 75)) {
        comfortTarget = Math.min(100, comfortTarget + 6);
        enrichmentMult = 1.3;
        enrichmentTag = '海葵共生加成';
      } else if (c.speciesId === 'seahorse' && anchors.some(a => dist(c.x, c.y, a.x, a.y) < 60)) {
        enrichmentMult = 1.25;
        enrichmentTag = '攀附舒心加成';
      } else if (c.speciesId === 'blue_chromis' && chromisSchool.length >= 3) {
        comfortTarget = Math.min(100, comfortTarget + 5);
        enrichmentMult = 1.3;
        enrichmentTag = '群游安心加成';
      } else if ((c.speciesId === 'pistol_shrimp' && hasBlenny) || (c.speciesId === 'bicolor_blenny' && hasPistol)) {
        comfortTarget = Math.min(100, comfortTarget + 5);
        enrichmentMult = 1.25;
        enrichmentTag = '虾虎枪虾共生';
      } else if (c.speciesId === 'leafy_seadragon' && hasKelp) {
        comfortTarget = Math.min(100, comfortTarget + 6);
        enrichmentMult = 1.32;
        enrichmentTag = '巨藻拟态加成';
      } else if ((c.speciesId === 'staghorn_coral' || c.speciesId === 'brain_coral' || c.speciesId === 'bubble_coral') && light.photoBoost >= 1.0 && tank.nitrate < 12) {
        enrichmentMult = 1.35;
        enrichmentTag = '蓝光钙化加速';
      }

      // Sessile Cnidarian Space Competition (Sea Anemone vs Coral < 55px)
      if (c.speciesId === 'sea_anemone' || c.speciesId === 'staghorn_coral' || c.speciesId === 'brain_coral' || c.speciesId === 'bubble_coral') {
        let crowded = false;
        for (const other of tank.creatures) {
          if (other === c) continue;
          if ((other.speciesId === 'sea_anemone' || other.speciesId === 'staghorn_coral' || other.speciesId === 'brain_coral' || other.speciesId === 'bubble_coral') && dist(c.x, c.y, other.x, other.y) < 55) {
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

      // === UPGRADED 5-STAGE BIOLOGICAL GROWTH SIMULATION ===
      const prevGrowth = c.growth;
      const prevStage = D.getGrowthStage(prevGrowth);
      if (c.growth >= 100) {
        c.growthStatus = '已达盛期霸主';
      } else if (c.comfort >= 55 && c.hunger >= 32) {
        const stageRate = prevStage.speedMult || 0.4;
        const harmonyBoost = (tank.harmony >= 80 && c.comfort >= 80) ? 1.35 : 1.0;
        const qualityMult = (c.comfort / 100) * (0.68 + (c.hunger / 100) * 0.65);
        const totalMult = stageRate * qualityMult * harmonyBoost * enrichmentMult;
        c.growth = clamp(c.growth + totalMult * dt, 0, 100);
        c.growthStatus = enrichmentTag
          ? `${enrichmentTag}（加速）`
          : harmonyBoost > 1 ? '黄金水质加速成长' : '平稳成长中';
      } else {
        c.growthStatus = c.hunger < 32 ? '饥饿停滞（请投喂）' : '环境不适（成长放缓）';
      }

      // Check Juvenile -> Adult Color Metamorphosis (Emperor Angelfish @55, Zebra Shark @60)
      if (sp.metamorphosisAt && prevGrowth < sp.metamorphosisAt && c.growth >= sp.metamorphosisAt) {
        const morphMsg = c.speciesId === 'zebra_shark_juv'
          ? `🦋 变身奇迹：${c.customName || sp.name} 褪去黑白斑马条纹，华丽蜕变为金棕豹纹斑点！`
          : `🦋 变身奇迹：${c.customName || sp.name} 褪去幼体同心圆纹，华丽蜕变为成年金蓝条纹！`;
        pushLog(tank, morphMsg, 'good');
        hooks && hooks.unlockBadge && hooks.unlockBadge('b_metamorphosis');
        hooks && hooks.spawnRing && hooks.spawnRing(c.x, c.y, '#f2c84b', 52);
        hooks && hooks.spawnBurst && hooks.spawnBurst(c.x, c.y, '#7ce2f5', 10);
        hooks && hooks.spawnFx && hooks.spawnFx(c.x, c.y - 26, 'good', '🦋 华丽变身!');
        hooks && hooks.playSound && hooks.playSound('chime');
        c.growthPulse = 1.0;
      }

      const nextStage = D.getGrowthStage(c.growth);
      if (nextStage.id !== prevStage.id) {
        const cm = D.getCreatureLengthCm(c.speciesId, c.growth);
        pushLog(tank, `🌱 成长蜕变：${c.customName || sp.name} 长大至 ${cm} cm，步入【${nextStage.name}】！`, 'good');
        hooks && hooks.unlockBadge && hooks.unlockBadge('b_growth');
        hooks && hooks.spawnRing && hooks.spawnRing(c.x, c.y, '#3fb6c9', 44);
        hooks && hooks.spawnBurst && hooks.spawnBurst(c.x, c.y, '#7ce2f5', 8);
        hooks && hooks.spawnFx && hooks.spawnFx(c.x, c.y - 24, 'good', `🌱 ${nextStage.name}`);
        hooks && hooks.playSound && hooks.playSound('chime');
        c.growthPulse = 1.0;
      }

      // Smoothly map growth 0..100 to visible physical scale (0.42x hatchling -> 1.18x elder)
      const pulseBoost = c.growthPulse > 0 ? Math.sin(c.growthPulse * Math.PI) * 0.14 : 0;
      const targetScale = sp.baseScale * (0.42 + (c.growth / 100) * 0.76 + pulseBoost);
      c.scale += (targetScale - c.scale) * Math.min(1, 4.0 * dt);

      // Health recovery or gentle decline under severe stress
      if (c.comfort >= 60 && c.hunger >= 25) {
        c.health = clamp(c.health + 1.2 * dt, 0, 100);
      } else if (c.comfort < 25 || c.hunger <= 3) {
        c.health = clamp(c.health - 0.65 * dt, 10, 100);
      }

      totalComfort += c.comfort;

      // Helper for food-driven growth boost
      const applyMealGrowth = (baseAmount, isPreferred) => {
        c.mealsEaten = (c.mealsEaten || 0) + 1;
        if (c.growth < 100) {
          const boost = baseAmount * (isPreferred ? 1.35 : 1.0);
          c.growth = clamp(c.growth + boost, 0, 100);
          c.growthPulse = 0.65;
          hooks && hooks.spawnFx && hooks.spawnFx(c.x, c.y - 18, 'good', isPreferred ? '✨ +成长' : '+成长');
        }
      };

      // === SESSILE & BURROWING LOCOMOTION & BUDDING ===
      if (sp.locomotion === 'sessile' || sp.locomotion === 'burrow') {
        // Tube worm, Feather duster & Garden eel shy retraction when predator/fast fish passes close
        if (c.speciesId === 'tube_worm' || c.speciesId === 'feather_duster' || c.speciesId === 'garden_eel') {
          const radius = c.speciesId === 'garden_eel' ? 76 : 58;
          const nearThreat = tank.creatures.some(o => o !== c && D.getSpecies(o.speciesId).locomotion !== 'sessile' && D.getSpecies(o.speciesId).locomotion !== 'burrow' && (o.state === 'lunging' || o.state === 'chasing' || D.getSpecies(o.speciesId).sizeTier >= 3) && dist(c.x, c.y, o.x, o.y) < radius);
          if (nearThreat && c.retractTimer <= 0) {
            c.retractTimer = 5.5;
            c.state = 'hiding';
            c.stateText = c.speciesId === 'garden_eel' ? '受惊「嗖」地缩回沙洞中躲藏！' : '受惊瞬间缩回管鞘自保！';
            hooks && hooks.spawnFx && hooks.spawnFx(c.x, c.y - 18, 'info', c.speciesId === 'garden_eel' ? '🕳️ 缩沙' : '🫣 缩回');
            hooks && hooks.unlockBadge && hooks.unlockBadge(c.speciesId === 'garden_eel' ? 'b_garden_shy' : 'b_tube_shy');
          } else if (c.retractTimer > 0) {
            c.state = 'hiding';
            c.stateText = c.speciesId === 'garden_eel' ? '藏在珊瑚砂洞中悄悄张望…' : '躲在管鞘中观察动静…';
            continue;
          }
        }

        if (c.speciesId !== 'giant_kelp') {
          for (let fi = tank.foods.length - 1; fi >= 0; fi--) {
            const f = tank.foods[fi];
            const eatDist = c.speciesId === 'garden_eel' ? 54 : 36;
            if (sp.diet.includes(f.type) && dist(c.x, c.y, f.x, f.y) < eatDist) {
              c.hunger = clamp(c.hunger + D.getFood(f.type).nutrition, 0, 100);
              applyMealGrowth(5.2, f.type === sp.diet[0]);
              c.state = 'symbiosis';
              c.stateText = c.speciesId === 'garden_eel' ? '探出半身精准啄食飘过的丰年虾' : '触手/鳃冠捕获浮游饵料茁壮生长';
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
        } else if (c.speciesId === 'staghorn_coral' || c.speciesId === 'brain_coral') {
          c.state = light.id === 'actinic' || light.id === 'moonlight' ? 'symbiosis' : 'idle';
          c.stateText = c.state === 'symbiosis' ? '在蓝光下释放萤光蛋白并加速钙化' : '虫黄藻进行光合作用';
        } else if (c.speciesId === 'bubble_coral') {
          c.state = light.photoBoost >= 0.8 ? 'symbiosis' : 'idle';
          c.stateText = light.photoBoost >= 0.8 ? '珍珠水泡饱满舒展进行光合作用' : '夜色降临，水泡轻柔收缩休憩';
        } else if (c.speciesId === 'sun_coral') {
          c.state = (light.id === 'actinic' || light.id === 'moonlight' || light.id === 'sunset' || light.id === 'off') ? 'symbiosis' : 'idle';
          c.stateText = c.state === 'symbiosis' ? '暗光下绽放耀眼金橙太阳花瓣滤食' : '日光下微微收拢花瓣小憩';
        } else if (c.speciesId === 'flame_scallop') {
          c.state = (light.id === 'actinic' || light.id === 'moonlight' || light.id === 'off') ? 'symbiosis' : 'idle';
          c.stateText = c.state === 'symbiosis' ? '火焰触须摇曳，唇缘划过蓝色生物闪电！' : '鲜红触须随流轻摆滤食微粒';
        } else if (c.speciesId === 'feather_star') {
          c.state = tank.flow >= 2 ? 'symbiosis' : 'idle';
          c.stateText = tank.flow >= 2 ? '展开羽状腕足在涌浪中优雅滤食' : '轻轻舒展羽毛腕足随波摇曳';
        } else if (c.speciesId === 'garden_eel') {
          c.state = 'idle';
          c.stateText = '从沙洞探出半身随流轻摆守候浮游饵';
        } else if (c.speciesId === 'sea_pen') {
          c.state = (light.id === 'actinic' || light.id === 'moonlight' || light.id === 'off') ? 'symbiosis' : 'idle';
          c.stateText = c.state === 'symbiosis' ? '在暗光深水中绽放青紫生物荧光' : '羽状珊瑚虫随缓流轻摇滤食';
        } else if (c.speciesId === 'sea_fan') {
          c.state = tank.flow >= 2 ? 'symbiosis' : 'idle';
          c.stateText = tank.flow >= 2 ? '迎着潮汐水流舒展滤食' : '随水轻摆（偏爱中强水流）';
        } else if (c.speciesId === 'tube_worm' || c.speciesId === 'feather_duster') {
          c.state = 'idle';
          c.stateText = '绽放华丽羽冠滤食浮游微粒';
        } else {
          c.state = 'idle';
          c.stateText = light.photoBoost > 0.3 ? '吸收硝酸盐并释放氧气泡' : '随浪摇曳休憩';
        }

        // Sessile Coral/Anemone natural asexual budding at Adult+ in high harmony
        const maxCap = tank.maxCreatures || 20;
        if ((c.speciesId === 'staghorn_coral' || c.speciesId === 'brain_coral' || c.speciesId === 'bubble_coral' || c.speciesId === 'sea_anemone') && tank.harmony >= 86 && tank.creatures.length < maxCap && c.growth >= 88 && c.spawnCooldown <= 0 && Math.random() < 0.0025 * dt) {
          c.spawnCooldown = 300;
          const bx = clamp(c.x + (Math.random() < 0.5 ? -68 : 68), 64, D.LOGICAL_WIDTH - 64);
          const baby = createCreatureInstance(c.speciesId, bx, c.y, true, 5);
          tank.creatures.push(baby);
          pushLog(tank, `🪸 无性出芽：盛期的 ${sp.name} 在旁侧分裂出了一株【稚苗】！`, 'good');
          hooks && hooks.unlockBadge && hooks.unlockBadge('b_spawn');
          hooks && hooks.spawnRing && hooks.spawnRing(bx, c.y, '#5bf7b0', 36);
          hooks && hooks.playSound && hooks.playSound('chime');
        }
        continue;
      }

      // === MOBILE CREATURE AI ===
      let targetX = c.tx ?? c.x;
      let targetY = c.ty ?? c.y;
      let moveSpeed = sp.speed * (0.84 + (c.growth / 100) * 0.24);

      const minY = sp.locomotion === 'bottom' ? D.SAND_TOP_Y + 4
        : sp.locomotion === 'glide' && c.speciesId !== 'green_turtle' ? D.SAND_TOP_Y - 125
        : sp.locomotion === 'bottom_glass' ? surfaceY + 40
        : surfaceY + 30;
      const maxY = sp.locomotion === 'bottom' ? D.SAND_TOP_Y + 26
        : sp.locomotion === 'glide' && c.speciesId !== 'green_turtle' ? D.SAND_TOP_Y - 22
        : sp.locomotion === 'bottom_glass' ? D.SAND_TOP_Y + 20
        : D.SAND_TOP_Y - 16;

      // 1. Check if targeted by an active predator (stalking or lunging)
      let activeThreat = null;
      if (sp.defense !== 'spines' && sp.id !== 'red_starfish') {
        for (const p of predators) {
          if (p !== c && (p.state === 'stalking' || p.state === 'lunging') && p.targetId === c.id) {
            const detectRange = p.state === 'lunging' ? 240 : (D.getSpecies(p.speciesId).huntStyle === 'ambush' ? 115 : 165);
            if (dist(c.x, c.y, p.x, p.y) < detectRange) {
              activeThreat = p;
              break;
            }
          }
        }
      }

      // Anglerfish & Frogfish lure pull: stalking lure predators subtly draw small fish closer!
      let luredBy = null;
      if (!activeThreat && sp.sizeTier === 1 && sp.locomotion === 'swim') {
        for (const p of predators) {
          if ((p.speciesId === 'anglerfish' || p.speciesId === 'frogfish') && p.state === 'stalking' && p.targetId === c.id && dist(c.x, c.y, p.x, p.y) < 175 && dist(c.x, c.y, p.x, p.y) > 48) {
            luredBy = p;
            break;
          }
        }
      }

      // Prey Active Defenses against threats!
      if (activeThreat && sp.defense === 'puff') {
        c.puffedTimer = 5.5;
        c.state = 'chasing';
        c.stateText = '鼓气成带刺圆球逼退掠食者！';
        activeThreat.state = 'idle';
        activeThreat.targetId = null;
        activeThreat.huntCharge = 0;
        activeThreat.huntCooldown = 14;
        hooks && hooks.unlockBadge && hooks.unlockBadge('b_puffer');
        hooks && hooks.spawnRing && hooks.spawnRing(c.x, c.y, '#e58359', 50);
        hooks && hooks.spawnFx && hooks.spawnFx(c.x, c.y - 24, 'warn', '🐡 鼓气反制!');
        pushLog(tank, `🐡 防御反制：狗头河豚鼓气成带刺圆球，成功吓退了 ${D.getSpecies(activeThreat.speciesId).name}`, 'good');
        activeThreat = null;
      } else if (activeThreat && sp.defense === 'toxin') {
        c.toxinTimer = 5.0;
        c.state = 'fleeing';
        c.stateText = '释放警戒毒雾光环逼退掠食者！';
        activeThreat.state = 'idle';
        activeThreat.targetId = null;
        activeThreat.huntCharge = 0;
        activeThreat.huntCooldown = 16;
        hooks && hooks.unlockBadge && hooks.unlockBadge('b_puffer');
        hooks && hooks.spawnRing && hooks.spawnRing(c.x, c.y, '#f5cb38', 52);
        hooks && hooks.spawnFx && hooks.spawnFx(c.x, c.y - 24, 'warn', '☣️ 毒雾退敌!');
        pushLog(tank, `🟡 化学防御：粒突箱豚释放防卫粘液光环，令 ${D.getSpecies(activeThreat.speciesId).name} 知难而退`, 'good');
        activeThreat = null;
      } else if (activeThreat && sp.defense === 'ink' && dist(c.x, c.y, activeThreat.x, activeThreat.y) < 95) {
        hooks && hooks.spawnInk && hooks.spawnInk(c.x, c.y);
        activeThreat.state = 'idle';
        activeThreat.targetId = null;
        activeThreat.huntCooldown = 12;
        c.stateText = '喷出浓墨烟雾弹瞬间脱身！';
      }

      if (luredBy) {
        c.state = 'idle';
        c.stateText = '被深海鮟鱇的荧光灯笼吸引靠近…';
        targetX = luredBy.x + (luredBy.dir || 1) * 32;
        targetY = luredBy.y - 8;
        moveSpeed = sp.speed * 0.55;
      } else if (activeThreat) {
        c.state = 'fleeing';
        c.stateText = activeThreat.state === 'lunging'
          ? `全力闪避 ${D.getSpecies(activeThreat.speciesId).name} 突袭！`
          : `察觉 ${D.getSpecies(activeThreat.speciesId).name} 潜伏，急寻掩体`;
        moveSpeed = sp.speed * (activeThreat.state === 'lunging' ? 1.72 : 1.48);

        // Schooling scatter for Blue Chromis
        if (sp.defense === 'school' && activeThreat.state === 'lunging') {
          const scatterAng = Math.atan2(c.y - activeThreat.y, c.x - activeThreat.x) + Math.sin(c.seed) * 0.9;
          targetX = clamp(c.x + Math.cos(scatterAng) * 140, 48, D.LOGICAL_WIDTH - 48);
          targetY = clamp(c.y + Math.sin(scatterAng) * 110, minY, maxY);
        } else {
          // Seek nearest refuge
          let refuge = null;
          let bestRD = Infinity;
          const candidates = [];
          if (c.speciesId === 'clownfish') candidates.push(...anemones);
          candidates.push(...anchors, ...tank.hardscapes);
          for (const ref of candidates) {
            const d = dist(c.x, c.y, ref.x, ref.y);
            if (d < bestRD) {
              bestRD = d;
              refuge = ref;
            }
          }
          if (refuge) {
            targetX = refuge.x;
            targetY = clamp(refuge.y - 22, minY, maxY);
          } else {
            // Zig-zag away from threat
            const awayX = c.x < activeThreat.x ? 64 : D.LOGICAL_WIDTH - 64;
            targetX = awayX;
            targetY = clamp(surfaceY + 55 + Math.sin(tank.simTime * 6 + c.seed) * 65, minY, maxY);
          }
        }
      } else {
        // 2. UPGRADED 4-PHASE PREDATOR HUNTING ENGINE
        let handled = false;
        if (sp.guild === 'predator' || c.speciesId === 'mantis_shrimp') {
          const isNightOrDim = light.id === 'moonlight' || light.id === 'off' || light.id === 'actinic' || light.id === 'sunset';
          const meat = tank.foods.find(f => sp.diet.includes(f.type));

          // Digesting phase: calm & sated after a catch
          if (c.digestTimer > 0) {
            c.state = 'digesting';
            c.stateText = '饱餐消化中，性情温和巡游';
            moveSpeed = sp.speed * 0.65;
            if (c.stateTimer <= 0 || dist(c.x, c.y, targetX, targetY) < 22) {
              c.stateTimer = 3.5 + Math.random() * 3.5;
              targetX = 75 + Math.random() * (D.LOGICAL_WIDTH - 150);
              targetY = minY + Math.random() * Math.max(12, maxY - minY);
            }
            handled = true;
          } else if (meat && c.hunger < 88) {
            // Dropped meat immediately distracts predator away from live prey!
            c.state = 'foraging';
            c.targetId = null;
            c.huntCharge = 0;
            c.lungeTimer = 0;
            c.stateText = '循着鲜香游向投喂的虾肉';
            targetX = meat.x;
            targetY = clamp(meat.y, minY, maxY);
            moveSpeed = sp.speed * 1.42;
            handled = true;
          } else if (c.state === 'lunging') {
            // PHASE 2: HIGH-SPEED LUNGE STRIKE
            const prey = tank.creatures.find(o => o.id === c.targetId);
            if (!prey || c.lungeTimer <= 0) {
              // Missed strike!
              if (prey) {
                hooks && hooks.spawnFx && hooks.spawnFx(prey.x, prey.y - 20, 'good', '💨 险象环生!');
                pushLog(tank, `💨 惊险逃脱：${D.getSpecies(prey.speciesId).name} 躲开了 ${sp.name} 的高速突袭！`, 'info');
              }
              c.state = 'idle';
              c.targetId = null;
              c.huntCharge = 0;
              c.huntCooldown = 12 + Math.random() * 6;
              handled = true;
            } else {
              c.stateText = `⚡ 高速突袭扑向 ${D.getSpecies(prey.speciesId).name}！`;
              targetX = prey.x;
              targetY = clamp(prey.y, minY, maxY);
              moveSpeed = sp.speed * 2.15;
              const dPrey = dist(c.x, c.y, prey.x, prey.y);
              handled = true;

              if (dPrey < 26) {
                const inRefuge = isCreatureInRefuge(tank, prey, anemones, anchors);
                // Escape probability increases if prey is in refuge, schooling, or larger
                const escapeChance = inRefuge ? 0.88 : (D.getSpecies(prey.speciesId).defense === 'school' ? 0.45 : 0.22);
                if (Math.random() < escapeChance) {
                  // Narrow escape!
                  prey.tx = clamp(prey.x + (prey.x < c.x ? -130 : 130), 46, D.LOGICAL_WIDTH - 46);
                  prey.ty = clamp(prey.y - 55, surfaceY + 34, D.SAND_TOP_Y - 24);
                  hooks && hooks.spawnRing && hooks.spawnRing(prey.x, prey.y, '#3fb6c9', 36);
                  hooks && hooks.spawnFx && hooks.spawnFx(prey.x, prey.y - 22, 'good', inRefuge ? '🛡️ 掩体护佑' : '💨 极限闪避');
                  pushLog(tank, `🛡️ 捕食落空：${D.getSpecies(prey.speciesId).name} 借助${inRefuge ? '礁石/海葵掩体' : '灵活走位'}逃脱了 ${sp.name} 的扑击`, 'info');
                  c.state = 'idle';
                  c.targetId = null;
                  c.lungeTimer = 0;
                  c.huntCharge = 0;
                  c.huntCooldown = 14 + Math.random() * 6;
                } else {
                  // Successful capture!
                  const pIdx = tank.creatures.indexOf(prey);
                  if (pIdx !== -1) {
                    const preyName = prey.customName || D.getSpecies(prey.speciesId).name;
                    tank.creatures.splice(pIdx, 1);
                    c.hunger = clamp(c.hunger + 58, 0, 100);
                    applyMealGrowth(11, true);
                    c.digestTimer = 26;
                    c.state = 'digesting';
                    c.targetId = null;
                    c.lungeTimer = 0;
                    c.huntCharge = 0;
                    c.huntCooldown = 28;
                    hooks && hooks.spawnRing && hooks.spawnRing(prey.x, prey.y, '#e58359', 48);
                    hooks && hooks.spawnBurst && hooks.spawnBurst(prey.x, prey.y, '#f5c28b', 12);
                    hooks && hooks.spawnFx && hooks.spawnFx(c.x, c.y - 24, 'warn', '🦈 捕食成功');
                    hooks && hooks.unlockBadge && hooks.unlockBadge('b_predator_hunt');
                    hooks && hooks.playSound && hooks.playSound('splash');
                    pushLog(tank, `🦈 自然食物链：饥饿的 ${sp.name} 潜伏突袭捕食了无掩体的 ${preyName}，现已饱餐消化`, 'danger');
                    continue;
                  }
                }
              }
            }
          } else if (c.hunger < 54 && c.growth >= 32 && c.huntCooldown <= 0) {
            // PHASE 1: STALKING / AMBUSH LOCK-ON
            let prey = c.targetId ? tank.creatures.find(o => o.id === c.targetId) : null;
            if (prey) {
              const psp = D.getSpecies(prey.speciesId);
              if (!canPredatorTarget(c, sp, prey, psp) || isCreatureInRefuge(tank, prey, anemones, anchors)) {
                prey = null;
                c.targetId = null;
                c.huntCharge = 0;
              }
            }
            if (!prey) {
              let bestD = Infinity;
              for (const o of tank.creatures) {
                const osp = D.getSpecies(o.speciesId);
                if (!canPredatorTarget(c, sp, o, osp)) continue;
                if (isCreatureInRefuge(tank, o, anemones, anchors)) continue;
                const d = dist(c.x, c.y, o.x, o.y);
                if (d < bestD) {
                  bestD = d;
                  prey = o;
                }
              }
            }

            if (prey) {
              const style = sp.huntStyle || 'pursuit';
              c.state = 'stalking';
              c.targetId = prey.id;
              const dPrey = dist(c.x, c.y, prey.x, prey.y);
              const strikeRange = style === 'ambush' ? 118 : style === 'lure' ? 95 : style === 'shockwave' ? 90 : 145;

              if (style === 'lure') {
                c.stateText = `点亮荧光灯笼诱捕 ${D.getSpecies(prey.speciesId).name}…`;
                targetX = c.x + (prey.x > c.x ? 12 : -12);
                targetY = clamp(prey.y + 8, minY, maxY);
                moveSpeed = sp.speed * 0.45;
              } else if (style === 'ambush') {
                c.stateText = `拟态潜伏锁定 ${D.getSpecies(prey.speciesId).name}…`;
                targetX = prey.x;
                targetY = clamp(prey.y, minY, maxY);
                moveSpeed = dPrey > strikeRange ? sp.speed * 0.72 : sp.speed * 0.35;
              } else {
                c.stateText = `悄然逼近锁定 ${D.getSpecies(prey.speciesId).name}…`;
                targetX = prey.x;
                targetY = clamp(prey.y, minY, maxY);
                moveSpeed = sp.speed * 0.92;
              }

              // Charge ambush gauge when within approach distance
              if (dPrey < strikeRange + 65) {
                c.huntCharge = clamp((c.huntCharge || 0) + dt * 0.48, 0, 1);
              } else {
                c.huntCharge = clamp((c.huntCharge || 0) - dt * 0.15, 0, 1);
              }

              if (Math.random() < 0.05 * dt) {
                pushLog(tank, `⚠️ 潜伏警戒：${sp.name} 正在锁定 ${D.getSpecies(prey.speciesId).name}！投喂虾肉或轻敲玻璃可打断`, 'warn');
              }

              // Trigger Phase 2 Lunge!
              if (c.huntCharge >= 1.0 && dPrey < strikeRange + 35) {
                c.state = 'lunging';
                c.lungeTimer = 0.82;
                c.huntCharge = 0;
                hooks && hooks.spawnWake && hooks.spawnWake(c.x, c.y, prey.x, prey.y, style === 'shockwave' ? '#3fb6c9' : '#e58359');
                hooks && hooks.unlockBadge && hooks.unlockBadge('b_predator_hunt');
                if (style === 'shockwave') {
                  hooks && hooks.spawnRing && hooks.spawnRing(c.x, c.y, '#3fb6c9', 54);
                  hooks && hooks.playSound && hooks.playSound('snap');
                } else {
                  hooks && hooks.playSound && hooks.playSound('lunge');
                }
              }
              handled = true;
            }
          }

          // Moray Eel & Octopus rock cave competition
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

        // 3. Green Turtle periodic surface breathing!
        if (!handled && sp.airBreather && c.breathTimer > 22) {
          c.state = 'breathing';
          c.stateText = '优雅上浮至水面换气';
          targetX = clamp(c.x + Math.sin(c.seed) * 60, 80, D.LOGICAL_WIDTH - 80);
          targetY = surfaceY + 14;
          moveSpeed = sp.speed * 1.1;
          if (c.y <= surfaceY + 24) {
            c.breathTimer = 0;
            c.comfort = clamp(c.comfort + 5, 0, 100);
            hooks && hooks.spawnRing && hooks.spawnRing(c.x, surfaceY + 4, '#8ce0e6', 28);
            hooks && hooks.playSound && hooks.playSound('bubble');
            if (tank.bubbles.length < 85) {
              for (let bi = 0; bi < 3; bi++) {
                tank.bubbles.push({ x: c.x + (bi - 1) * 6, y: surfaceY + 12, r: 2.2, vy: 28, alpha: 0.65 });
              }
            }
          }
          handled = true;
        }

        // 4. Foraging for floating/sunken food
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
            moveSpeed = sp.speed * (c.speciesId === 'blue_tang' || c.speciesId === 'triggerfish' ? 1.48 : 1.24);
            handled = true;

            if (bestD < 25) {
              const fIdx = tank.foods.indexOf(bestFood);
              if (fIdx !== -1) {
                const foodDef = D.getFood(bestFood.type);
                tank.foods.splice(fIdx, 1);
                c.hunger = clamp(c.hunger + foodDef.nutrition, 0, 100);
                applyMealGrowth(6.2, bestFood.type === sp.diet[0]);
                c.state = 'idle';
                hooks && hooks.playSound && hooks.playSound('bubble');
              }
            }
          }
        }

        // 5. Algae grazing on glassAlgae spots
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
                applyMealGrowth(4.5, true);
                pushLog(tank, `🌿 ${sp.name} 啃干净了一处缸壁绿藻斑`, 'good');
              }
            }
          }
        }

        // 6. Clownfish symbiosis with Sea Anemone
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

        // 7. Seahorse anchoring on Giant Kelp, Sea Fan or Staghorn Coral
        if (!handled && c.speciesId === 'seahorse' && anchors.length > 0) {
          const anchor = anchors[idx % anchors.length];
          c.state = 'anchoring';
          c.stateText = `卷尾攀附在${D.getSpecies(anchor.speciesId).name}上`;
          const anchorY = anchor.speciesId === 'giant_kelp' ? anchor.y - 125 : anchor.y - 44;
          targetX = anchor.x + Math.sin(c.seed) * 16;
          targetY = clamp(anchorY + Math.sin(tank.simTime + c.seed) * 10, minY, maxY);
          if (dist(c.x, c.y, targetX, targetY) < 28) {
            hooks && hooks.unlockBadge && hooks.unlockBadge('b_seahorse');
          }
          handled = true;
        }

        // 8. Cleaner Shrimp cleaning station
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

        // 8b. Cleaner Wrasse active mobile clinic!
        if (!handled && c.speciesId === 'cleaner_wrasse') {
          const patient = tank.creatures.find(o => o !== c && D.getSpecies(o.speciesId).locomotion !== 'sessile' && D.getSpecies(o.speciesId).locomotion !== 'burrow' && (o.comfort < 88 || o.health < 96));
          if (patient) {
            c.state = 'cleaning';
            c.stateText = `主动游向 ${D.getSpecies(patient.speciesId).name} 梳理体表`;
            targetX = patient.x + (patient.dir || 1) * 16;
            targetY = clamp(patient.y - 6, minY, maxY);
            moveSpeed = sp.speed * 1.18;
            if (dist(c.x, c.y, patient.x, patient.y) < 38) {
              patient.health = clamp(patient.health + 5 * dt, 0, 100);
              patient.comfort = clamp(patient.comfort + 6 * dt, 0, 100);
              hooks && hooks.unlockBadge && hooks.unlockBadge('b_mobile_clinic');
              if (!tank._loggedWrasseClinic) {
                tank._loggedWrasseClinic = true;
                pushLog(tank, `💙 移动诊疗所：飘飘医生鱼主动为 ${D.getSpecies(patient.speciesId).name} 完成了体表清洁`, 'good');
              }
            }
            handled = true;
          }
        }

        // 9. Visiting cleaner station when stressed
        if (!handled && sp.locomotion === 'swim' && cleanerShrimps.length > 0 && c.comfort < 74 && Math.random() < 0.025) {
          const shrimp = cleanerShrimps[0];
          c.state = 'cleaning';
          c.stateText = '前往医生虾清洁站减压';
          targetX = shrimp.x + (Math.random() - 0.5) * 24;
          targetY = clamp(shrimp.y - 16, minY, maxY);
          handled = true;
        }

        // 10. Mantis Shrimp & Pistol Shrimp Sonic Punch / Cavitation Snap Defense
        if (!handled && (c.speciesId === 'mantis_shrimp' || c.speciesId === 'pistol_shrimp') && c.punchCooldown <= 0) {
          const intruder = tank.creatures.find(o => {
            if (o === c) return false;
            if (c.speciesId === 'pistol_shrimp' && o.speciesId === 'bicolor_blenny') return false; // symbiotic partner!
            return (o.y > D.SAND_TOP_Y - 58) && D.getSpecies(o.speciesId).locomotion !== 'sessile' && dist(c.x, c.y, o.x, o.y) < 62;
          });
          if (intruder) {
            c.punchCooldown = c.speciesId === 'pistol_shrimp' ? 7.5 : 6.5;
            c.state = 'chasing';
            const moveName = c.speciesId === 'pistol_shrimp' ? '爆响气泡炮' : '音爆拳';
            c.stateText = `击出${moveName}震退 ${D.getSpecies(intruder.speciesId).name}！`;
            intruder.comfort = clamp(intruder.comfort - 7, 0, 100);
            intruder.tx = clamp(intruder.x + (intruder.x < c.x ? -95 : 95), 50, D.LOGICAL_WIDTH - 50);
            hooks && hooks.spawnRing && hooks.spawnRing((c.x + intruder.x) * 0.5, (c.y + intruder.y) * 0.5, '#3fb6c9', 54);
            hooks && hooks.spawnBurst && hooks.spawnBurst((c.x + intruder.x) * 0.5, (c.y + intruder.y) * 0.5, '#b8f4ff', 7);
            hooks && hooks.spawnFx && hooks.spawnFx(c.x, c.y - 20, 'warn', `💥 ${moveName}`);
            hooks && hooks.unlockBadge && hooks.unlockBadge('b_puffer');
            hooks && hooks.playSound && hooks.playSound('snap');
            pushLog(tank, `💥 领地冲击：${sp.name} 击出${moveName}，震退了靠近岩缝的 ${D.getSpecies(intruder.speciesId).name}`, 'warn');
            handled = true;
          }
        }

        // 11. Territorial competition (Damselfish, Bicolor Blenny, Triggerfish)
        if (!handled && sp.guild === 'territorial' && (territorialPressure || c.speciesId === 'damselfish' || c.speciesId === 'triggerfish')) {
          const range = territorialPressure ? 135 : 72;
          const rival = tank.creatures.find(o => o !== c && D.getSpecies(o.speciesId).sizeTier <= sp.sizeTier && D.getSpecies(o.speciesId).locomotion !== 'sessile' && !(c.speciesId === 'bicolor_blenny' && o.speciesId === 'pistol_shrimp') && dist(c.x, c.y, o.x, o.y) < range);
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

        // 12. Hermit crab tussle on sandbed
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

        // 13. Blue Chromis synchronized schooling!
        if (!handled && sp.schooling && chromisSchool.length >= 2) {
          c.state = 'schooling';
          c.stateText = `与 ${chromisSchool.length - 1} 位同伴结阵同步群游`;
          const waveTargetX = 240 + (Math.sin(tank.simTime * 0.28) * 0.5 + 0.5) * (D.LOGICAL_WIDTH - 480);
          const waveTargetY = clamp(surfaceY + 110 + Math.cos(tank.simTime * 0.36) * 75, minY, maxY - 80);
          const offsetX = Math.cos(c.seed * 1.7) * 42;
          const offsetY = Math.sin(c.seed * 2.3) * 26;
          targetX = clamp(waveTargetX * 0.65 + schoolCx * 0.35 + offsetX, 55, D.LOGICAL_WIDTH - 55);
          targetY = clamp(waveTargetY * 0.65 + schoolCy * 0.35 + offsetY, minY, maxY);
          handled = true;
        }

        // 14. Reef Shark, Zebra Shark & Barracuda pelagic patrol
        if (!handled && (c.speciesId === 'reef_shark' || c.speciesId === 'barracuda_juv' || c.speciesId === 'zebra_shark_juv')) {
          c.state = 'idle';
          c.stateText = c.speciesId === 'barracuda_juv' ? '如银色标枪般在中上层悬停巡弋'
            : c.speciesId === 'zebra_shark_juv' ? '摆动修长尾鳍在中下层从容巡航'
            : '在中上层水域优雅匀速巡弋';
          const freq = c.speciesId === 'barracuda_juv' ? 0.24 : c.speciesId === 'zebra_shark_juv' ? 0.3 : 0.35;
          const patrolX = 110 + (Math.sin(tank.simTime * freq + c.seed) * 0.5 + 0.5) * (D.LOGICAL_WIDTH - 220);
          const baseDepth = c.speciesId === 'zebra_shark_juv' ? surfaceY + 210 : surfaceY + 95;
          const patrolY = clamp(baseDepth + Math.sin(tank.simTime * 0.65 + c.seed) * 50, minY + 12, D.SAND_TOP_Y - 60);
          targetX = patrolX;
          targetY = patrolY;
          handled = true;
        }

        // 15. Default relaxed wandering
        if (!handled) {
          c.state = 'idle';
          c.stateText = c.puffedTimer > 0 ? '鼓气防御警戒中'
            : c.toxinTimer > 0 ? '警戒毒雾光环护体中'
            : c.speciesId === 'leaf_scorpion' ? '伪装成枯叶随水流轻晃伏击'
            : sp.locomotion === 'pulse' ? '随水流舒展律动浮游'
            : sp.locomotion === 'glide' ? '展开翼鳍从容滑翔'
            : sp.locomotion === 'bottom_glass' ? '贴着玻璃与底砂缓慢爬行'
            : sp.locomotion === 'perch' ? '蹲在礁石平台东张西望'
            : '在海缸中自在巡游';

          if (c.stateTimer <= 0 || dist(c.x, c.y, targetX, targetY) < 18) {
            c.stateTimer = c.speciesId === 'leaf_scorpion' ? (5.0 + Math.random() * 6.0) : (2.5 + Math.random() * 4.5);
            targetX = 56 + Math.random() * (D.LOGICAL_WIDTH - 112);
            if ((sp.locomotion === 'perch' || c.speciesId === 'mandarinfish') && tank.hardscapes.length > 0 && Math.random() < 0.7) {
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

      // 16. Natural Spawning Check when harmony >= 82 & both mates are Adult (growth >= 75)
      const maxCap = tank.maxCreatures || 20;
      if (tank.harmony >= 82 && tank.creatures.length < maxCap && c.spawnCooldown <= 0 && c.hunger > 72 && c.comfort > 80 && c.growth >= 75 && sp.guild !== 'predator') {
        const mate = tank.creatures.find(o => o !== c && o.speciesId === c.speciesId && o.spawnCooldown <= 0 && o.hunger > 70 && o.growth >= 75 && dist(c.x, c.y, o.x, o.y) < 62);
        if (mate && Math.random() < 0.008 * dt) {
          c.spawnCooldown = 240;
          mate.spawnCooldown = 240;
          const baby = createCreatureInstance(c.speciesId, c.x + 12, c.y + 8, true, 4);
          tank.creatures.push(baby);
          pushLog(tank, `✨ 生命新芽！稳定的生态孕育出了一只【稚苗】${sp.name}`, 'good');
          hooks && hooks.unlockBadge && hooks.unlockBadge('b_spawn');
          hooks && hooks.unlockCodex && hooks.unlockCodex(c.speciesId);
          hooks && hooks.spawnRing && hooks.spawnRing(baby.x, baby.y, '#7ce2f5', 32);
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
      : sp.locomotion === 'burrow'
      ? D.SAND_TOP_Y + 6
      : sp.locomotion === 'bottom'
      ? D.SAND_TOP_Y + 12
      : sp.locomotion === 'glide' && speciesId !== 'green_turtle'
      ? D.SAND_TOP_Y - 56
      : 190 + Math.random() * 210;

    const growth = typeof initialGrowth === 'number'
      ? initialGrowth
      : isJuvenile
      ? 6
      : 16 + Math.round(Math.random() * 14);
    const scale = sp.baseScale * (0.42 + (growth / 100) * 0.76);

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
      growthStatus: '适应成长中',
      growthPulse: 0,
      scale,
      mealsEaten: 0,
      hunger: 84,
      comfort: 92,
      health: 98,
      age: 0,
      spawnCooldown: 90,
      puffedTimer: 0,
      toxinTimer: 0,
      punchCooldown: 0,
      huntCharge: 0,
      huntCooldown: 8,
      digestTimer: 0,
      lungeTimer: 0,
      retractTimer: 0,
      breathTimer: Math.random() * 12,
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
    const prevGrowth = creature.growth || 0;
    const prevStage = D.getGrowthStage(prevGrowth);
    creature.hunger = clamp((creature.hunger || 0) + 32, 0, 100);
    creature.health = clamp((creature.health || 0) + 12, 0, 100);
    creature.mealsEaten = (creature.mealsEaten || 0) + 1;
    creature.growth = clamp(prevGrowth + 16, 0, 100);
    creature.growthPulse = 0.9;
    const nextStage = D.getGrowthStage(creature.growth);
    const cm = D.getCreatureLengthCm(creature.speciesId, creature.growth);

    hooks && hooks.spawnRing && hooks.spawnRing(creature.x, creature.y, '#3fb6c9', 42);
    if (sp.metamorphosisAt && prevGrowth < sp.metamorphosisAt && creature.growth >= sp.metamorphosisAt) {
      pushLog(tank, `🦋 变身奇迹：${creature.customName || sp.name} 在营养滋养下完成幼成花纹蜕变！`, 'good');
      hooks && hooks.unlockBadge && hooks.unlockBadge('b_metamorphosis');
      hooks && hooks.spawnBurst && hooks.spawnBurst(creature.x, creature.y, '#f2c84b', 10);
    }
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
    const evolvedNames = [];
    for (const c of tank.creatures) {
      const sp = D.getSpecies(c.speciesId);
      const prevGrowth = c.growth || 0;
      const prevStage = D.getGrowthStage(prevGrowth);
      c.hunger = clamp((c.hunger || 0) + 14, 0, 100);
      c.health = clamp((c.health || 0) + 8, 0, 100);
      if (prevGrowth < 100) {
        c.growth = clamp(prevGrowth + 9, 0, 100);
        c.growthPulse = 0.7;
        grownCount++;
        if (sp.metamorphosisAt && prevGrowth < sp.metamorphosisAt && c.growth >= sp.metamorphosisAt) {
          hooks && hooks.unlockBadge && hooks.unlockBadge('b_metamorphosis');
          evolvedNames.push(`${c.customName || sp.name}华丽变身`);
        }
        const nextStage = D.getGrowthStage(c.growth);
        if (nextStage.id !== prevStage.id) {
          evolvedNames.push(`${c.customName || sp.name}→${nextStage.name}`);
          hooks && hooks.unlockBadge && hooks.unlockBadge('b_growth');
        }
        hooks && hooks.spawnFx && hooks.spawnFx(c.x, c.y - 20, 'good', '🧪 +成长');
      }
    }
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
      pushLog(tank, `🧪 滴加全缸成长营养液：${evolvedNames.join('、')}！`, 'good');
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
    const chromisCount = tank.creatures.filter(c => c.speciesId === 'blue_chromis').length;
    const hasBlennyPistol = tank.creatures.some(c => c.speciesId === 'bicolor_blenny') && tank.creatures.some(c => c.speciesId === 'pistol_shrimp');

    const stalkingPredators = tank.creatures.filter(c => c.state === 'stalking' || c.state === 'lunging');
    const hungryPredators = tank.creatures.filter(c => D.getSpecies(c.speciesId).guild === 'predator' && c.hunger < 50);

    return [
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
        label: '生物共生与群游网络',
        value: [
          hasClown && hasAnemone ? '小丑鱼×海葵' : null,
          hasBlennyPistol ? '虾虎×枪虾' : null,
          chromisCount >= 3 ? `青魔群游(${chromisCount})` : null,
          hasCleaner ? '医生虾清洁站' : null,
          hasKelp ? '巨藻氧吧' : null
        ].filter(Boolean).join(' · ') || '尚未形成显著共生',
        tone: (hasClown && hasAnemone) || hasCleaner || chromisCount >= 3 || hasBlennyPistol ? 'good' : 'info'
      },
      {
        label: '食物链实时动态',
        value: stalkingPredators.length > 0
          ? `${stalkingPredators.map(p => D.getSpecies(p.speciesId).name).join('、')} 正在潜伏突袭！`
          : hungryPredators.length > 0
          ? `${hungryPredators.map(p => D.getSpecies(p.speciesId).name).join('、')} 饥饿巡猎中`
          : '和平共存',
        tone: stalkingPredators.length > 0 ? 'danger' : hungryPredators.length > 0 ? 'warn' : 'good'
      }
    ];
  }

  function getSmartCareAdvice(tank) {
    const actions = [];
    if (tank.waterLevel < 93 || tank.salinity > 1.027) {
      actions.push({ id: 'topoff', tone: 'warn', text: `水位 ${tank.waterLevel.toFixed(1)}% · 比重偏高，建议补 RO 纯水`, btnLabel: '💧 一键补水' });
    }
    if (tank.ammonia > 0.14 || tank.nitrate > 25) {
      actions.push({ id: 'waterchange', tone: 'danger', text: `氨氮 ${tank.ammonia.toFixed(2)} / 硝酸盐 ${tank.nitrate.toFixed(1)} 偏高`, btnLabel: '🪣 换水 35%' });
    }
    if (tank.skimmerOn && tank.skimmerLoad >= 80) {
      actions.push({ id: 'skimmer', tone: 'warn', text: `蛋白分离器废液杯已达 ${Math.round(tank.skimmerLoad)}%`, btnLabel: '🫧 清洗蛋分' });
    }
    const hungryCount = tank.creatures.filter(c => c.hunger < 45).length;
    if (hungryCount > 0) {
      actions.push({ id: 'feed', tone: 'info', text: `缸内有 ${hungryCount} 只生物处于饥饿状态`, btnLabel: '🪱 快捷撒饵' });
    }
    if (tank.glassAlgae.length >= 6) {
      actions.push({ id: 'scrape', tone: 'info', text: `缸壁已滋生 ${tank.glassAlgae.length} 处绿藻斑`, btnLabel: '🧽 切至刮藻' });
    }
    const avgGrowth = tank.creatures.length > 0
      ? Math.round(tank.creatures.reduce((s, c) => s + (c.growth || 0), 0) / tank.creatures.length)
      : 0;
    const avgHealth = tank.creatures.length > 0
      ? Math.round(tank.creatures.reduce((s, c) => s + (c.health || 0), 0) / tank.creatures.length)
      : 100;
    return { actions, avgGrowth, avgHealth };
  }

  global.AquariumEcology = {
    clamp,
    dist,
    uid,
    pushLog,
    getWaterSurfaceY,
    getShelterScore,
    getNitrificationPower,
    interruptPredatorsNear,
    stepWaterChemistry,
    stepCreatures,
    createCreatureInstance,
    nurtureCreature,
    doseTankNutrients,
    createHardscapeInstance,
    topOffROWater,
    siphonWaterChange,
    getEcoBreakdown,
    getSmartCareAdvice
  };
})(window);
