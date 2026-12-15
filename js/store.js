(function (global) {
  'use strict';

  const D = global.AquariumData;
  const E = global.AquariumEcology;

  const STORAGE_KEY = 'tidal_reef_aquarium_v2';

  function buildTankFromTemplate(slotName, templateId, options) {
    const opts = options || {};
    const isEmpty = templateId === 'empty';
    const bio = D.getBiotope(isEmpty ? 'coral_reef' : templateId);
    const maxCreatures = opts.maxCreatures || 20;
    const plinth = opts.plinth || 'walnut';

    const tank = {
      id: E.uid('tank'),
      name: slotName,
      biotope: bio.id,
      maxCreatures,
      plinth,
      substrate: bio.substrate,
      light: bio.light,
      flow: bio.flow,
      temp: bio.temp,
      targetTemp: bio.temp,
      baseSaltMass: bio.salinity,
      salinity: bio.salinity,
      waterLevel: templateId === 'coral_reef' ? 98.4 : 100,
      ammonia: 0.01,
      nitrate: templateId === 'coral_reef' ? 4.5 : 2.5,
      ph: 8.2,
      skimmerOn: true,
      skimmerLoad: templateId === 'coral_reef' ? 12 : 4,
      autoLightCycle: false,
      harmony: 95,
      simTime: 0,
      hardscapes: [],
      creatures: [],
      foods: [],
      bubbles: [],
      glassAlgae: [],
      ecologyLog: []
    };

    if (!isEmpty) {
      for (const h of bio.starterHardscapes) {
        tank.hardscapes.push(E.createHardscapeInstance(h.type, h.x, h.y, h.flipped));
      }
      for (const s of bio.starterSpecies) {
        tank.creatures.push(E.createCreatureInstance(s.speciesId, s.x, s.y, false, s.growth));
      }
      if (templateId === 'coral_reef') {
        tank.glassAlgae.push(
          { id: E.uid('alg'), x: 165, y: 210, r: 22, alpha: 0.36, seed: 1 },
          { id: E.uid('alg'), x: 485, y: 165, r: 24, alpha: 0.32, seed: 2 },
          { id: E.uid('alg'), x: 785, y: 265, r: 20, alpha: 0.38, seed: 3 }
        );
      }
      E.pushLog(tank, `🌊 已开启「${slotName} · ${bio.name}」，生态运转平稳`, 'good');
    } else {
      E.pushLog(tank, `🫧 「${slotName}」已注满纯净海水，可自由铺砂、造景与引入海洋生物`, 'info');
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
      const tank1 = buildTankFromTemplate('1号礁缸', 'coral_reef', { maxCreatures: 20, plinth: 'walnut' });
      const tank2 = buildTankFromTemplate('2号藻林', 'kelp_forest', { maxCreatures: 20, plinth: 'oak' });

      const codex = {};
      for (const c of tank1.creatures) codex[c.speciesId] = true;
      for (const c of tank2.creatures) codex[c.speciesId] = true;

      return {
        version: 2,
        activeSlot: 0,
        roomTheme: 'light',
        muted: false,
        ambientOn: true,
        speed: 1,
        codex,
        badges: {},
        biotopesVisited: { coral_reef: true, kelp_forest: true },
        quests: pickQuests(),
        tanks: [tank1, tank2],
        lastSavedAt: Date.now()
      };
    }

    _normalizeTanks() {
      if (!Array.isArray(this.state.tanks) || this.state.tanks.length === 0) {
        this.state.tanks = [buildTankFromTemplate('1号礁缸', 'coral_reef')];
      }
      for (const t of this.state.tanks) {
        t.id = t.id || E.uid('tank');
        t.maxCreatures = t.maxCreatures || 20;
        t.plinth = t.plinth || 'walnut';
        t.autoLightCycle = !!t.autoLightCycle;
        t.hardscapes = t.hardscapes || [];
        t.creatures = t.creatures || [];
        t.foods = t.foods || [];
        t.bubbles = t.bubbles || [];
        t.glassAlgae = t.glassAlgae || [];
        t.ecologyLog = t.ecologyLog || [];
      }
      if (this.state.activeSlot < 0 || this.state.activeSlot >= this.state.tanks.length) {
        this.state.activeSlot = 0;
      }
    }

    load() {
      this.lastOfflineSummary = null;
      try {
        const raw = global.localStorage.getItem(STORAGE_KEY) || global.localStorage.getItem('tidal_reef_aquarium_v1');
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.tanks) || parsed.tanks.length === 0) return;
        this.state = Object.assign(this._createDefaultState(), parsed);
        this._normalizeTanks();

        // Gentle offline catch-up (capped at 180s equivalent)
        const rawElapsed = Math.max(0, (Date.now() - (this.state.lastSavedAt || Date.now())) / 1000);
        const elapsedSec = Math.min(180, rawElapsed);
        if (this.state.speed !== 0 && elapsedSec > 5) {
          const tank = this.getActiveTank();
          const steps = Math.min(24, Math.floor(elapsedSec / 5));
          for (let i = 0; i < steps; i++) {
            tank.simTime += 5;
            E.stepWaterChemistry(tank, 5, null);
            E.stepCreatures(tank, 5, null);
          }
          if (rawElapsed >= 30) {
            const mins = Math.max(1, Math.round(rawElapsed / 60));
            this.lastOfflineSummary = `欢迎回来！离线 ${mins} 分钟期间，海缸生态持续平稳呼吸与成长`;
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

    addCustomTank(config) {
      if (this.state.tanks.length >= 8) return null;
      const name = (config.name || '').trim() || `${this.state.tanks.length + 1}号自定义缸`;
      const tpl = config.template || 'empty';
      const tank = buildTankFromTemplate(name, tpl, {
        maxCreatures: Number(config.maxCreatures) || 20,
        plinth: config.plinth || 'walnut'
      });
      for (const c of tank.creatures) this.unlockCodex(c.speciesId);
      if (tpl !== 'empty') this.recordBiotopeVisit(tpl);
      this.state.tanks.push(tank);
      this.state.activeSlot = this.state.tanks.length - 1;
      this.save();
      return tank;
    }

    updateActiveTankConfig(config) {
      const tank = this.getActiveTank();
      if (!tank) return;
      const name = (config.name || '').trim();
      if (name) tank.name = name;
      if (config.maxCreatures) tank.maxCreatures = Number(config.maxCreatures);
      if (config.plinth) tank.plinth = config.plinth;
      this.save();
    }

    deleteActiveTank() {
      if (this.state.tanks.length <= 1) return false;
      this.state.tanks.splice(this.state.activeSlot, 1);
      if (this.state.activeSlot >= this.state.tanks.length) {
        this.state.activeSlot = this.state.tanks.length - 1;
      }
      this.save();
      return true;
    }

    unlockCodex(speciesId) {
      if (!this.state.codex[speciesId]) {
        this.state.codex[speciesId] = true;
        const count = Object.keys(this.state.codex).length;
        if (count >= 24) {
          this.unlockBadge('b_master_keeper');
        }
        if (count >= 40) {
          this.unlockBadge('b_ocean_curator');
        }
        return true;
      }
      return false;
    }

    unlockBadge(badgeId) {
      if (!this.state.badges[badgeId]) {
        this.state.badges[badgeId] = true;
        const b = D.BADGES.find(x => x.id === badgeId);
        if (b) {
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
      if (idx === -1) return false;
      const q = this.state.quests[idx];
      if (q.claimed || q.progress < q.target) return false;
      q.claimed = true;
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
        claimed: false
      };
      this.save();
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
      const tank = this.getActiveTank();
      this.state.tanks[this.state.activeSlot] = buildTankFromTemplate(tank.name, tank.biotope || 'coral_reef', {
        maxCreatures: tank.maxCreatures || 20,
        plinth: tank.plinth || 'walnut'
      });
      this.save();
    }

    exportJSON() {
      return JSON.stringify(this.state, null, 2);
    }

    importJSON(rawText) {
      const parsed = JSON.parse(rawText);
      if (!parsed || !Array.isArray(parsed.tanks) || parsed.tanks.length === 0) {
        throw new Error('无效的海缸存档格式');
      }
      this.state = Object.assign(this._createDefaultState(), parsed);
      this._normalizeTanks();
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
