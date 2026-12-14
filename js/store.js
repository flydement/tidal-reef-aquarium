(function (global) {
  'use strict';

  const D = global.AquariumData;
  const E = global.AquariumEcology;

  const STORAGE_KEY = 'tidal_reef_aquarium_v1';

  function buildTankFromBiotope(slotName, biotopeId, populate) {
    const bio = D.getBiotope(biotopeId);
    const tank = {
      name: slotName,
      biotope: bio.id,
      substrate: bio.substrate,
      light: bio.light,
      flow: bio.flow,
      temp: bio.temp,
      targetTemp: bio.temp,
      baseSaltMass: bio.salinity,
      salinity: bio.salinity,
      waterLevel: biotopeId === 'coral_reef' ? 98.4 : 100,
      ammonia: 0.01,
      nitrate: biotopeId === 'coral_reef' ? 4.5 : 3.0,
      ph: 8.2,
      skimmerOn: true,
      skimmerLoad: biotopeId === 'coral_reef' ? 14 : 6,
      harmony: 94,
      simTime: 0,
      hardscapes: [],
      creatures: [],
      foods: [],
      bubbles: [],
      glassAlgae: [],
      ecologyLog: []
    };

    if (populate) {
      for (const h of bio.starterHardscapes) {
        tank.hardscapes.push(E.createHardscapeInstance(h.type, h.x, h.y, h.flipped));
      }
      for (const s of bio.starterSpecies) {
        tank.creatures.push(E.createCreatureInstance(s.speciesId, s.x, s.y, false, s.growth));
      }
      if (biotopeId === 'coral_reef') {
        tank.glassAlgae.push(
          { id: E.uid('alg'), x: 165, y: 210, r: 22, alpha: 0.36, seed: 1 },
          { id: E.uid('alg'), x: 485, y: 165, r: 24, alpha: 0.32, seed: 2 },
          { id: E.uid('alg'), x: 785, y: 265, r: 20, alpha: 0.38, seed: 3 }
        );
      }
      E.pushLog(tank, `🌊 已开启「${bio.name}」生态群落，系统运转平稳`, 'good');
    } else {
      tank.hardscapes.push(E.createHardscapeInstance('reef_arch', 480, D.SAND_TOP_Y - 50, false));
      E.pushLog(tank, `🪨 「${slotName}」已备好基础岩洞，等待自由引入海洋生物`, 'info');
    }

    return tank;
  }

  function pickQuests() {
    const pool = D.QUEST_TEMPLATES.slice();
    const out = [];
    while (out.length < 3 && pool.length > 0) {
      const idx = Math.floor(Math.random() * pool.length);
      const q = pool.splice(idx, 1)[0];
      out.push({
        id: q.id + '_' + Math.random().toString(36).slice(2, 6),
        templateId: q.id,
        title: q.title,
        desc: q.desc,
        metric: q.metric,
        target: q.target,
        progress: 0,
        reward: q.reward,
        claimed: false
      });
    }
    return out;
  }

  class GameStore {
    constructor() {
      this.state = this._createDefaultState();
      this._listeners = [];
    }

    _createDefaultState() {
      const tank1 = buildTankFromBiotope('1号礁缸', 'coral_reef', true);
      const tank2 = buildTankFromBiotope('2号藻林', 'kelp_forest', true);
      const tank3 = buildTankFromBiotope('3号自由缸', 'rockpool', false);

      const codex = {};
      for (const c of tank1.creatures) codex[c.speciesId] = true;
      for (const c of tank2.creatures) codex[c.speciesId] = true;

      return {
        version: 1,
        activeSlot: 0,
        shells: 220,
        sandboxMode: false,
        roomTheme: 'light',
        muted: false,
        ambientOn: true,
        speed: 1,
        codex,
        badges: {},
        biotopesVisited: { coral_reef: true, kelp_forest: true },
        quests: pickQuests(),
        tanks: [tank1, tank2, tank3],
        lastSavedAt: Date.now()
      };
    }

    load() {
      try {
        const raw = global.localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.tanks) || parsed.tanks.length !== 3) return;
        this.state = Object.assign(this._createDefaultState(), parsed);
        // Ensure arrays exist on each tank
        for (const t of this.state.tanks) {
          t.hardscapes = t.hardscapes || [];
          t.creatures = t.creatures || [];
          t.foods = t.foods || [];
          t.bubbles = t.bubbles || [];
          t.glassAlgae = t.glassAlgae || [];
          t.ecologyLog = t.ecologyLog || [];
        }
        // Gentle offline catch-up (capped at 90s equivalent)
        const elapsedSec = Math.min(90, Math.max(0, (Date.now() - (this.state.lastSavedAt || Date.now())) / 1000));
        if (elapsedSec > 4) {
          const tank = this.getActiveTank();
          const steps = Math.min(18, Math.floor(elapsedSec / 5));
          for (let i = 0; i < steps; i++) {
            tank.simTime += 5;
            E.stepWaterChemistry(tank, 5, null);
            E.stepCreatures(tank, 5, null);
          }
        }
      } catch (e) {
        // Fallback silently to default state
      }
    }

    save() {
      try {
        this.state.lastSavedAt = Date.now();
        global.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
      } catch (e) {
        // Ignore storage quota errors
      }
    }

    getActiveTank() {
      return this.state.tanks[this.state.activeSlot] || this.state.tanks[0];
    }

    unlockCodex(speciesId) {
      if (!this.state.codex[speciesId]) {
        this.state.codex[speciesId] = true;
        return true;
      }
      return false;
    }

    unlockBadge(badgeId) {
      if (!this.state.badges[badgeId]) {
        this.state.badges[badgeId] = true;
        const b = D.BADGES.find(x => x.id === badgeId);
        if (b) {
          this.state.shells += 40;
          this.notify('badge', b);
        }
        return true;
      }
      return false;
    }

    recordBiotopeVisit(biotopeId) {
      this.state.biotopesVisited[biotopeId] = true;
      if (Object.keys(this.state.biotopesVisited).length >= D.BIOTOPES.length) {
        this.unlockBadge('b_all_biotopes');
      }
    }

    incrementQuest(metric, amount) {
      let changed = false;
      for (const q of this.state.quests) {
        if (!q.claimed && q.metric === metric && q.progress < q.target) {
          q.progress = Math.min(q.target, q.progress + (amount || 1));
          changed = true;
        }
      }
      if (changed) this.notify('quests');
    }

    claimQuest(questId) {
      const idx = this.state.quests.findIndex(q => q.id === questId);
      if (idx === -1) return null;
      const q = this.state.quests[idx];
      if (q.claimed || q.progress < q.target) return null;
      q.claimed = true;
      this.state.shells += q.reward;
      // Replace claimed quest with a fresh one after a moment or right away
      const usedTemplates = new Set(this.state.quests.map(x => x.templateId));
      const candidates = D.QUEST_TEMPLATES.filter(t => !usedTemplates.has(t.id));
      const nextT = candidates.length > 0
        ? candidates[Math.floor(Math.random() * candidates.length)]
        : D.QUEST_TEMPLATES[Math.floor(Math.random() * D.QUEST_TEMPLATES.length)];
      this.state.quests[idx] = {
        id: nextT.id + '_' + Math.random().toString(36).slice(2, 6),
        templateId: nextT.id,
        title: nextT.title,
        desc: nextT.desc,
        metric: nextT.metric,
        target: nextT.target,
        progress: 0,
        reward: nextT.reward,
        claimed: false
      };
      this.save();
      return q.reward;
    }

    spendShells(cost) {
      if (this.state.sandboxMode) return true;
      if (this.state.shells < cost) return false;
      this.state.shells -= cost;
      return true;
    }

    applyBiotopePreset(biotopeId, replacePopulation) {
      const tank = this.getActiveTank();
      const bio = D.getBiotope(biotopeId);
      tank.biotope = bio.id;
      tank.targetTemp = bio.temp;
      tank.temp = bio.temp;
      tank.baseSaltMass = bio.salinity;
      tank.salinity = bio.salinity;
      tank.waterLevel = 100;
      tank.flow = bio.flow;
      tank.light = bio.light;
      tank.substrate = bio.substrate;

      if (replacePopulation) {
        tank.hardscapes = [];
        tank.creatures = [];
        tank.foods = [];
        tank.glassAlgae = [];
        for (const h of bio.starterHardscapes) {
          tank.hardscapes.push(E.createHardscapeInstance(h.type, h.x, h.y, h.flipped));
        }
        for (const s of bio.starterSpecies) {
          tank.creatures.push(E.createCreatureInstance(s.speciesId, s.x, s.y, false, s.growth));
          this.unlockCodex(s.speciesId);
        }
      }
      this.recordBiotopeVisit(biotopeId);
      E.pushLog(tank, `🌊 海缸环境已切换为「${bio.name}」（${bio.temp}°C · 比重 ${bio.salinity}）`, 'good');
      this.save();
    }

    resetActiveTank() {
      const idx = this.state.activeSlot;
      const names = ['1号礁缸', '2号藻林', '3号自由缸'];
      const bios = ['coral_reef', 'kelp_forest', 'rockpool'];
      const populate = idx < 2;
      this.state.tanks[idx] = buildTankFromBiotope(names[idx], bios[idx], populate);
      this.save();
    }

    exportJSON() {
      return JSON.stringify(this.state, null, 2);
    }

    importJSON(rawText) {
      const parsed = JSON.parse(rawText);
      if (!parsed || !Array.isArray(parsed.tanks) || parsed.tanks.length !== 3) {
        throw new Error('无效的海缸存档格式');
      }
      this.state = Object.assign(this._createDefaultState(), parsed);
      this.save();
    }

    on(fn) {
      this._listeners.push(fn);
    }

    notify(event, payload) {
      for (const fn of this._listeners) fn(event, payload);
    }
  }

  global.GameStore = GameStore;
})(window);
