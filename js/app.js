(function (global) {
  'use strict';

  const D = global.AquariumData;
  const E = global.AquariumEcology;

  const store = new global.GameStore();
  const sound = new global.SoundEngine();
  let renderer = null;
  let rafId = null;
  let lastTickTs = 0;

  // UI Runtime State
  const ui = {
    activeTab: 'care',
    activeTool: 'observe', // 'observe' | 'feed' | 'scrape' | 'topoff' | 'scenery'
    selectedFood: 'brine_shrimp',
    guildFilter: 'all',
    speciesQuery: '',
    onlyCompat: false,
    introStage: 'juvenile', // 'juvenile' | 'adult'
    selectedCreatureId: null,
    selectedHardscapeId: null,
    draggingItem: null,
    pointerDown: false,
    activePointerId: null,
    isTouchingEcology: false,
    codexTab: 'species',
    codexFilter: 'all',
    tankModalMode: 'create', // 'create' | 'edit'
    tankModalCap: 20,
    tankModalPlinth: 'walnut',
    tankModalTpl: 'empty',
    lastPhotoUrl: '',
    toastTimer: null,
    uiSyncTimer: 0,
    ecoSyncTimer: 0
  };

  function $(id) {
    return document.getElementById(id);
  }

  function showToast(msg) {
    const el = $('tankToast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, 2600);
  }

  // Promise-based In-App Dialog (replaces window.confirm & window.prompt for mobile PWA stability)
  let _dialogResolver = null;

  function closeDialog(result) {
    const modal = $('dialogModal');
    if (modal) modal.classList.add('hidden');
    if (_dialogResolver) {
      const fn = _dialogResolver;
      _dialogResolver = null;
      fn(result);
    }
  }

  function showConfirmDialog(title, message, confirmLabel, cancelLabel) {
    return new Promise((resolve) => {
      if (_dialogResolver) closeDialog(null);
      _dialogResolver = resolve;
      $('dialogTitle').textContent = title || '确认操作';
      $('dialogMessage').textContent = message || '';
      $('dialogInputWrap').classList.add('hidden');
      $('btnDialogConfirm').textContent = confirmLabel || '确定';
      $('btnDialogCancel').textContent = cancelLabel || '取消';
      $('dialogModal').classList.remove('hidden');
    });
  }

  function showPromptDialog(title, message, defaultValue, placeholder) {
    return new Promise((resolve) => {
      if (_dialogResolver) closeDialog(null);
      _dialogResolver = resolve;
      $('dialogTitle').textContent = title || '输入内容';
      $('dialogMessage').textContent = message || '';
      $('dialogInputWrap').classList.remove('hidden');
      const inp = $('dialogInput');
      inp.value = defaultValue || '';
      inp.placeholder = placeholder || '';
      $('btnDialogConfirm').textContent = '保存';
      $('btnDialogCancel').textContent = '取消';
      $('dialogModal').classList.remove('hidden');
      setTimeout(() => inp.focus(), 60);
    });
  }

  function getEcoHooks() {
    return {
      unlockBadge: (id) => store.unlockBadge(id),
      unlockCodex: (id) => store.unlockCodex(id),
      playSound: (name) => sound.play(name),
      spawnFx: (x, y, kind, text) => renderer && renderer.spawnFx(x, y, kind, text),
      spawnRing: (x, y, color, maxR) => renderer && renderer.spawnRing(x, y, color, maxR),
      spawnInk: (x, y) => renderer && renderer.spawnInk(x, y),
      spawnWake: (x1, y1, x2, y2, color) => renderer && renderer.spawnWake(x1, y1, x2, y2, color),
      spawnBurst: (x, y, color, count) => renderer && renderer.spawnBurst(x, y, color, count),
      onLightChange: () => syncTelemetryAndControls()
    };
  }

  function syncPlayback() {
    const { speed, muted } = store.state;
    if (speed > 0) store.state.resumeSpeed = speed;
    $('speedLabel').textContent = speed === 0 ? '暂停' : speed + '×';
    sound.setMuted(muted);
    sound.setAmbient(store.state.ambientOn);
    $('btnSound').textContent = muted ? '🔇' : '🔊';
    $('btnSound').setAttribute('aria-pressed', String(!muted));
  }

  function applyRoomTheme() {
    const theme = store.state.roomTheme === 'dim' ? 'dim' : 'light';
    document.body.setAttribute('data-room', theme);
    const btn = $('btnRoomTheme');
    if (btn) {
      btn.innerHTML = theme === 'dim'
        ? '☀️ <span class="btn-label">晴海白昼</span>'
        : '🌙 <span class="btn-label">深海夜潜</span>';
    }
    const meta = $('metaThemeColor');
    if (meta) {
      meta.setAttribute('content', theme === 'dim' ? '#0c1923' : '#f1ede4');
    }
  }

  function switchTab(tabName) {
    ui.activeTab = tabName;
    document.body.setAttribute('data-active-tab', tabName);
    document.querySelectorAll('.dtab, .mtab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-pane').forEach(pane => {
      pane.classList.toggle('active', pane.dataset.pane === tabName);
    });
    const drawerScroll = document.querySelector('.drawer-scroll');
    if (drawerScroll) drawerScroll.scrollTop = 0;
    renderActivePane();
  }

  function renderActivePane() {
    const tabName = ui.activeTab;
    if (tabName === 'scenery') {
      renderSceneryPane();
    } else if (tabName === 'ecology') {
      renderEcologyPane(true);
    } else if (tabName === 'species') {
      renderSpeciesCatalog();
    }
  }

  function setTool(toolName) {
    ui.activeTool = toolName;
    if (toolName !== 'observe') {
      ui.selectedCreatureId = null;
      $('creatureInspector').classList.add('hidden');
    }
    if (toolName !== 'scenery') {
      ui.selectedHardscapeId = null;
      $('hardscapeInspector').classList.add('hidden');
    }

    document.querySelectorAll('.tool-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.tool === toolName);
    });
    const sceneryBtn = $('btnToggleSceneryDrag');
    if (sceneryBtn) {
      sceneryBtn.classList.toggle('active', toolName === 'scenery');
      sceneryBtn.textContent = toolName === 'scenery' ? '✅ 退出造景拖拽' : '✋ 拖拽造景位置';
    }

    const banner = $('toolBanner');
    const bannerTxt = $('toolBannerText');
    const canvas = $('tankCanvas');
    if (toolName === 'observe') {
      banner.classList.add('hidden');
      canvas.style.cursor = 'pointer';
    } else {
      banner.classList.remove('hidden');
      if (toolName === 'feed') {
        const food = D.getFood(ui.selectedFood);
        bannerTxt.textContent = `🪱 定点投喂（${food.name}）：点击水中投饵`;
        canvas.style.cursor = 'crosshair';
      } else if (toolName === 'scrape') {
        bannerTxt.textContent = '🧽 磁力刮藻：按住拖动擦除绿藻';
        canvas.style.cursor = 'grab';
      } else if (toolName === 'topoff') {
        bannerTxt.textContent = '💧 淡水补水：按住倾倒 RO 纯水';
        canvas.style.cursor = 'cell';
      } else if (toolName === 'scenery') {
        bannerTxt.textContent = '🪨 造景模式：拖拽石材或珊瑚海葵';
        canvas.style.cursor = 'move';
      }
    }
  }

  function renderSlotTabs() {
    const container = $('slotTabs');
    container.innerHTML = '';
    store.state.tanks.forEach((tank, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'slotBtn' + idx;
      btn.className = 'slot-btn' + (store.state.activeSlot === idx ? ' active' : '');
      btn.textContent = tank.name;
      btn.addEventListener('click', () => {
        store.state.activeSlot = idx;
        ui.selectedCreatureId = null;
        ui.selectedHardscapeId = null;
        $('creatureInspector').classList.add('hidden');
        $('hardscapeInspector').classList.add('hidden');
        renderer._cachedSubId = null;
        syncAllUI();
        store.save();
      });
      container.appendChild(btn);
    });
    const addBtn = $('btnAddTank');
    if (addBtn) {
      addBtn.disabled = store.state.tanks.length >= 8;
      addBtn.title = store.state.tanks.length >= 8 ? '最多可同时创建 8 个海缸' : '新建自定义海缸';
    }
  }

  function openTankConfigModal(mode) {
    ui.tankModalMode = mode;
    const modal = $('tankConfigModal');
    const tank = store.getActiveTank();
    const isEdit = mode === 'edit';

    $('tankConfigTitle').textContent = isEdit ? '编辑当前海缸' : '新建自定义海缸';
    $('tankConfigSub').textContent = isEdit
      ? '修改海缸名称、生物容量上限、底座材质，或删除此海缸'
      : '自由命名并配置新海缸的容量、底座材质与初始海域模板';
    $('btnSaveTankConfig').textContent = isEdit ? '保存修改' : '创建海缸';

    $('inputTankName').value = isEdit ? tank.name : `${store.state.tanks.length + 1}号自定义缸`;
    ui.tankModalCap = isEdit ? (tank.maxCreatures || 20) : 20;
    ui.tankModalPlinth = isEdit ? (tank.plinth || 'walnut') : 'walnut';
    ui.tankModalTpl = 'empty';

    $('tankTemplateGroup').classList.toggle('hidden', isEdit);
    const delBtn = $('btnDeleteTank');
    delBtn.classList.toggle('hidden', !isEdit || store.state.tanks.length <= 1);

    syncTankModalChips();
    modal.classList.remove('hidden');
    setTimeout(() => $('inputTankName').focus(), 40);
  }

  function syncTankModalChips() {
    document.querySelectorAll('#tankSizeSelector .seg-btn').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.cap) === ui.tankModalCap);
    });
    document.querySelectorAll('#tankPlinthSelector .seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.plinth === ui.tankModalPlinth);
    });
    document.querySelectorAll('#tankTemplateSelector .seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.tpl === ui.tankModalTpl);
    });
  }

  function renderFoodSelector() {
    const box = $('foodSelector');
    box.innerHTML = '';
    D.FOODS.forEach(f => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'food_' + f.id;
      btn.className = 'food-card' + (ui.selectedFood === f.id ? ' active' : '');
      btn.title = f.desc;
      btn.innerHTML = `<strong>${f.icon} ${f.name}</strong><small>${f.id === 'algae_flake' ? '植食/杂食' : f.id === 'brine_shrimp' ? '小型/滤食' : '掠食/底栖'}</small>`;
      btn.addEventListener('click', () => {
        ui.selectedFood = f.id;
        renderFoodSelector();
        if (ui.activeTool === 'feed') setTool('feed');
      });
      box.appendChild(btn);
    });
  }

  function renderSpeciesCatalog() {
    const list = $('speciesCatalog');
    const tank = store.getActiveTank();
    const maxCap = tank.maxCreatures || 20;
    const shelter = E.getShelterScore(tank);
    $('tankCapacityInfo').textContent = `生物 ${tank.creatures.length}/${maxCap} · 洞穴庇护 ${shelter}`;

    const frag = document.createDocumentFragment();
    const q = (ui.speciesQuery || '').trim().toLowerCase();
    const items = D.SPECIES.filter(sp => {
      if (ui.guildFilter !== 'all' && sp.guild !== ui.guildFilter) return false;
      if (ui.onlyCompat && (tank.targetTemp < sp.tempRange[0] || tank.targetTemp > sp.tempRange[1])) return false;
      if (q) {
        const hay = `${sp.name} ${sp.enName} ${sp.tags.join(' ')} ${sp.ecologyNote}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'species-empty';
      empty.textContent = '没有找到符合当前搜索或水温筛选条件的生物，试试清空关键词或关闭「适温」筛选。';
      frag.appendChild(empty);
    }
    for (const sp of items) {
      const card = document.createElement('div');
      card.className = 'species-card';

      // Cached data-URL img eliminates creating 34 canvases on every filter/temp change
      const thumb = document.createElement('img');
      thumb.className = 'species-thumb';
      thumb.alt = sp.name;
      thumb.width = 54;
      thumb.height = 44;
      thumb.decoding = 'async';
      thumb.src = renderer.getThumbnailDataURL(sp.id);

      const tempOk = tank.targetTemp >= sp.tempRange[0] && tank.targetTemp <= sp.tempRange[1];
      const flowOk = tank.flow >= sp.flowRange[0] && tank.flow <= sp.flowRange[1];
      const warnList = [];
      if (!tempOk) warnList.push(`适宜 ${sp.tempRange[0]}–${sp.tempRange[1]}°C`);
      if (!flowOk) warnList.push(`适宜水流 ${sp.flowRange[0]}–${sp.flowRange[1]}档`);

      const sizeRange = D.SIZE_CM_RANGES[sp.id] || [3, 15];
      const info = document.createElement('div');
      info.className = 'species-info';
      const guildMeta = D.GUILDS[sp.guild];
      info.innerHTML = `
        <h3>${sp.name} <span class="guild-badge">${guildMeta.label}</span></h3>
        <div class="species-meta">${sp.tempRange[0]}–${sp.tempRange[1]}°C · 生长 ${sizeRange[0]}→${sizeRange[1]}cm · ${sp.tags.join(' · ')}</div>
        <div class="species-eco">${sp.ecologyNote}</div>
        ${warnList.length > 0 ? `<div class="species-warn">⚠️ 当前缸况提示：${warnList.join('，')}</div>` : ''}
      `;

      const buyBtn = document.createElement('button');
      buyBtn.type = 'button';
      buyBtn.id = 'buy_' + sp.id;
      buyBtn.className = 'buy-btn';
      const stageLabel = ui.introStage === 'juvenile' ? '引入幼体' : '引入成年';
      buyBtn.textContent = tank.creatures.length >= maxCap ? '已满缸' : stageLabel;
      buyBtn.disabled = tank.creatures.length >= maxCap;

      buyBtn.addEventListener('click', () => {
        if (tank.creatures.length >= maxCap) {
          showToast(`当前海缸已达到 ${maxCap} 只容量上限（可在「✏️ 编辑」扩容）`);
          return;
        }
        const initialGrowth = ui.introStage === 'juvenile' ? (8 + Math.round(Math.random() * 12)) : 80;
        const cr = E.createCreatureInstance(sp.id, undefined, undefined, ui.introStage === 'juvenile', initialGrowth);
        tank.creatures.push(cr);
        const firstUnlock = store.unlockCodex(sp.id);
        const stageName = D.getGrowthStage(cr.growth).name;
        E.pushLog(tank, `🐠 新引入了【${stageName}】${sp.name} 入缸适应水流`, 'good');
        sound.play('splash');
        renderer.splashAt(cr.x, 12);
        renderer.spawnFx(cr.x, cr.y - 18, 'info', firstUnlock ? '📖 图鉴 +1' : `+ ${sp.name}`);
        showToast(`已将【${stageName}】${sp.name} 放入海缸`);
        store.save();
        syncAllUI();
      });

      card.appendChild(thumb);
      card.appendChild(info);
      card.appendChild(buyBtn);
      frag.appendChild(card);
    }

    list.innerHTML = '';
    list.appendChild(frag);
  }

  function renderSceneryPane() {
    const tank = store.getActiveTank();

    const bioBox = $('biotopePresets');
    bioBox.innerHTML = '';
    for (const bio of D.BIOTOPES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'biotope_' + bio.id;
      btn.className = 'biotope-card' + (tank.biotope === bio.id ? ' active' : '');
      btn.innerHTML = `<strong>${bio.name}</strong><small>${bio.subtitle}</small><small>${bio.desc}</small>`;
      btn.addEventListener('click', async () => {
        let replace = tank.creatures.length === 0;
        if (!replace) {
          replace = await showConfirmDialog(
            `切换为「${bio.name}」`,
            '是否同时重置并生成该海域的典型生物群落？点击「仅调环境」将保留现有生物，仅切换温盐流光与底砂。',
            '重置并生成群落',
            '仅调环境'
          );
        }
        if (replace === null) return;
        store.applyBiotopePreset(bio.id, replace);
        renderer._cachedSubId = null;
        sound.play('splash');
        showToast(`已切换为「${bio.name}」环境`);
        syncAllUI();
      });
      bioBox.appendChild(btn);
    }

    const subBox = $('substrateSelector');
    subBox.innerHTML = '';
    for (const sub of D.SUBSTRATES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'sub_' + sub.id;
      btn.className = 'sub-card' + (tank.substrate === sub.id ? ' active' : '');
      btn.innerHTML = `<strong>${sub.name}</strong><small>${sub.desc}</small>`;
      btn.addEventListener('click', () => {
        tank.substrate = sub.id;
        renderer._cachedSubId = null;
        sound.play('bubble');
        showToast(`底砂已更换为 ${sub.name}`);
        renderSceneryPane();
        store.save();
      });
      subBox.appendChild(btn);
    }

    const hsList = $('hardscapeCatalog');
    hsList.innerHTML = '';
    for (const hs of D.HARDSCAPES) {
      const card = document.createElement('div');
      card.className = 'hardscape-card';
      card.innerHTML = `
        <div>
          <h3>${hs.name} <span class="guild-badge">庇护 +${hs.shelter}</span></h3>
          <p>${hs.desc}</p>
        </div>
      `;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'addHs_' + hs.id;
      btn.className = 'buy-btn';
      btn.textContent = tank.hardscapes.length >= 10 ? '已满' : '放入海缸';
      btn.disabled = tank.hardscapes.length >= 10;
      btn.addEventListener('click', () => {
        const item = E.createHardscapeInstance(hs.id);
        tank.hardscapes.push(item);
        store.incrementQuest('sceneryEdits', 1);
        E.pushLog(tank, `🪨 放入了「${hs.name}」（岩洞庇护 +${hs.shelter}）`, 'info');
        sound.play('splash');
        renderer.splashAt(item.x, 14);
        setTool('scenery');
        ui.selectedHardscapeId = item.id;
        showHardscapeInspector(item);
        store.save();
        syncAllUI();
      });
      card.appendChild(btn);
      hsList.appendChild(card);
    }
  }

  function renderEcologyPane(force) {
    // Avoid wiping DOM while user is actively scrolling/tapping inside Ecology tab on mobile
    if (!force && ui.isTouchingEcology) return;

    const tank = store.getActiveTank();

    // Smart Care Assistant Card
    const careBox = $('smartCareBox');
    const careSum = $('smartCareSummary');
    if (careBox && E.getSmartCareAdvice) {
      const advice = E.getSmartCareAdvice(tank);
      if (careSum) {
        careSum.textContent = tank.creatures.length > 0
          ? `均成长 ${advice.avgGrowth}% · 均健康 ${advice.avgHealth}%`
          : '等待引入生物';
      }
      careBox.innerHTML = '';
      if (advice.actions.length === 0) {
        const okDiv = document.createElement('div');
        okDiv.className = 'smart-care-ok';
        okDiv.textContent = '✨ 当前水质、盐度、蛋分与全缸饱食状态非常健康，放心观赏即可。';
        careBox.appendChild(okDiv);
      } else {
        for (const act of advice.actions) {
          const row = document.createElement('div');
          row.className = 'smart-care-row' + (act.tone === 'warn' ? ' warn' : '');
          const txt = document.createElement('span');
          txt.textContent = act.text;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'buy-btn';
          btn.textContent = act.btnLabel;
          btn.addEventListener('click', () => {
            if (act.id === 'topoff') {
              E.topOffROWater(tank, 12);
              sound.play('splash');
              renderer.splashAt(D.LOGICAL_WIDTH * 0.5, 12);
              store.incrementQuest('waterCare', 1);
              showToast('💧 已自动补充 RO 纯水稳定比重');
            } else if (act.id === 'waterchange') {
              $('btnWaterChange').click();
              return;
            } else if (act.id === 'skimmer') {
              $('btnCleanSkimmer').click();
              return;
            } else if (act.id === 'feed') {
              $('btnSprinkleFood').click();
              return;
            } else if (act.id === 'scrape') {
              switchTab('care');
              setTool('scrape');
              showToast('🧽 已切换至磁力刮藻工具，拖动擦除绿藻');
              return;
            }
            syncAllUI();
            store.save();
          });
          row.appendChild(txt);
          row.appendChild(btn);
          careBox.appendChild(row);
        }
      }
    }

    // Growth Roster (preserve scrollTop!)
    const roster = $('growthRoster');
    if (roster) {
      const prevScroll = roster.scrollTop;
      const frag = document.createDocumentFragment();
      if (tank.creatures.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'eco-stat-row';
        empty.innerHTML = '<span>当前海缸还没有生物，前往「引入生物」添加幼体吧</span>';
        frag.appendChild(empty);
      } else {
        for (const c of tank.creatures) {
          const sp = D.getSpecies(c.speciesId);
          const stage = D.getGrowthStage(c.growth || 0);
          const cm = D.getCreatureLengthCm(c.speciesId, c.growth || 0);
          const pct = Math.round(c.growth || 0);

          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'growth-row';
          btn.innerHTML = `
            <div class="growth-row-top">
              <strong>${c.customName || sp.name}</strong>
              <span class="growth-row-meta">${stage.name} · ${cm} cm</span>
            </div>
            <div class="growth-row-bar">
              <div class="meter slim"><i class="bar-secondary" style="width:${pct}%"></i></div>
              <span>${pct}%</span>
            </div>
          `;
          btn.addEventListener('click', () => {
            setTool('observe');
            ui.selectedCreatureId = c.id;
            updateCreatureInspector(c);
            renderer.spawnRing(c.x, c.y, '#3fb6c9', 36);
          });
          frag.appendChild(btn);
        }
      }
      roster.innerHTML = '';
      roster.appendChild(frag);
      roster.scrollTop = prevScroll;
    }

    // Eco Breakdown
    const breakBox = $('ecoBreakdown');
    breakBox.innerHTML = '';
    for (const row of E.getEcoBreakdown(tank)) {
      const div = document.createElement('div');
      div.className = 'eco-stat-row';
      const color = row.tone === 'danger' ? 'var(--danger)'
        : row.tone === 'warn' ? 'var(--accent-amber)'
        : row.tone === 'good' ? 'var(--accent-seafoam)' : 'var(--ink-main)';
      div.innerHTML = `<span>${row.label}</span><strong style="color:${color}">${row.value}</strong>`;
      breakBox.appendChild(div);
    }

    // Daily Care Checklist
    const qBox = $('questList');
    qBox.innerHTML = '';
    for (const q of store.state.quests) {
      const card = document.createElement('div');
      card.className = 'quest-card';
      const done = q.progress >= q.target;
      card.innerHTML = `
        <div>
          <strong>${q.title}（${q.progress}/${q.target}）</strong>
          <small>${q.desc}</small>
        </div>
      `;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'buy-btn';
      btn.textContent = done ? '✅ 打卡换新' : '进行中';
      btn.disabled = !done;
      btn.addEventListener('click', () => {
        if (store.claimQuest(q.id)) {
          sound.play('chime');
          showToast('已完成日常养护打卡！');
          syncAllUI();
        }
      });
      card.appendChild(btn);
      qBox.appendChild(card);
    }

    // Logs
    const logList = $('ecologyLogList');
    logList.innerHTML = '';
    for (const entry of tank.ecologyLog.slice(0, 18)) {
      const li = document.createElement('li');
      li.innerHTML = `<time>${entry.time}</time>${entry.message}`;
      logList.appendChild(li);
    }
  }

  function setTextIfChanged(id, val) {
    const el = $(id);
    if (el && el.textContent !== val) el.textContent = val;
  }

  function setClassIfChanged(id, cls) {
    const el = $(id);
    if (el && el.className !== cls) el.className = cls;
  }

  function syncTelemetryAndControls() {
    const tank = store.getActiveTank();
    const bio = D.getBiotope(tank.biotope);

    setTextIfChanged('biotopeSubtitle', `${bio.name} · ${tank.name}`);
    setTextIfChanged('codexCount', String(Object.keys(store.state.codex).length));
    setTextIfChanged('codexTotal', String(D.SPECIES.length));

    const plinth = $('tankPlinth');
    const plinthVal = tank.plinth || 'walnut';
    if (plinth && plinth.getAttribute('data-plinth') !== plinthVal) {
      plinth.setAttribute('data-plinth', plinthVal);
    }

    setTextIfChanged('valWaterLevel', tank.waterLevel.toFixed(1) + '%');
    setClassIfChanged('teleWater', 'tele-item' + (tank.waterLevel < 90 ? ' warn' : ''));

    setTextIfChanged('valTemp', tank.temp.toFixed(1) + '°C');
    setTextIfChanged('valSalinity', tank.salinity.toFixed(3));
    setClassIfChanged('teleSalinity', 'tele-item' + (tank.salinity > 1.027 || tank.salinity < 1.021 ? ' warn' : ''));

    setTextIfChanged('valAmmonia', tank.ammonia.toFixed(2));
    setClassIfChanged('teleAmmonia', 'tele-item' + (tank.ammonia > 0.25 ? ' danger' : tank.ammonia > 0.1 ? ' warn' : ''));

    setTextIfChanged('valNitrate', tank.nitrate.toFixed(1));
    setClassIfChanged('teleNitrate', 'tele-item' + (tank.nitrate > 35 ? ' danger' : tank.nitrate > 20 ? ' warn' : ''));

    setTextIfChanged('valPh', tank.ph.toFixed(2));
    setTextIfChanged('valHarmony', String(tank.harmony));

    if (tank.ecologyLog && tank.ecologyLog.length > 0) {
      setTextIfChanged('liveTickerText', tank.ecologyLog[0].message);
    }

    // Update live Smart Care alert badge on Desktop & Mobile Ecology tabs
    if (E.getSmartCareAdvice) {
      const alertCount = E.getSmartCareAdvice(tank).actions.length;
      ['mtabEcology', 'dtabEcology'].forEach((tabId) => {
        const btn = $(tabId);
        if (!btn) return;
        btn.classList.toggle('has-alert', alertCount > 0);
        if (alertCount > 0) btn.setAttribute('data-alert-count', String(alertCount));
        else btn.removeAttribute('data-alert-count');
      });
    }

    const skimPct = Math.round(tank.skimmerLoad) + '%';
    const skimBar = $('skimmerCupBar');
    if (skimBar && skimBar.style.width !== skimPct) skimBar.style.width = skimPct;
    setTextIfChanged('skimmerCupText', skimPct);
    const skimBtn = $('btnSkimmerToggle');
    if (skimBtn) {
      skimBtn.classList.toggle('on', tank.skimmerOn);
      const skimTxt = tank.skimmerOn ? '运转中' : '已关闭';
      if (skimBtn.textContent !== skimTxt) skimBtn.textContent = skimTxt;
    }

    const slider = $('sliderTemp');
    if (slider && Number(slider.value) !== tank.targetTemp) slider.value = tank.targetTemp;
    setTextIfChanged('labelTargetTemp', tank.targetTemp.toFixed(1) + '°C');
    const autoCycleBtn = $('btnAutoCycle');
    if (autoCycleBtn) {
      autoCycleBtn.classList.toggle('on', !!tank.autoLightCycle);
      const acTxt = tank.autoLightCycle ? '已开启' : '已关闭';
      if (autoCycleBtn.textContent !== acTxt) autoCycleBtn.textContent = acTxt;
    }
    document.querySelectorAll('#lightSelector .seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.light === tank.light);
    });
    document.querySelectorAll('#flowSelector .seg-btn').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.flow) === tank.flow);
    });

    if (ui.selectedCreatureId) {
      const cr = tank.creatures.find(c => c.id === ui.selectedCreatureId);
      if (cr) {
        updateCreatureInspector(cr);
      } else {
        ui.selectedCreatureId = null;
        $('creatureInspector').classList.add('hidden');
      }
    }
  }

  function syncAllUI() {
    renderSlotTabs();
    renderFoodSelector();
    syncTelemetryAndControls();
    renderActivePane();
  }

  function updateCreatureInspector(c) {
    const sp = D.getSpecies(c.speciesId);
    const stage = D.getGrowthStage(c.growth || 0);
    const nextGoal = D.getNextGrowthThreshold(c.growth || 0);
    const cm = D.getCreatureLengthCm(c.speciesId, c.growth || 0);
    const card = $('creatureInspector');
    card.classList.remove('hidden');
    $('inspName').textContent = c.customName ? `${c.customName}（${sp.name}）` : sp.name;
    $('inspSpecies').textContent = sp.enName;

    const badges = $('inspBadges');
    badges.innerHTML = '';

    const addTag = (txt, isWarn) => {
      const t = document.createElement('span');
      t.className = 'insp-tag' + (isWarn ? ' warn' : '');
      t.textContent = txt;
      badges.appendChild(t);
    };

    addTag(`${stage.name} · ${cm} cm`, false);
    if ((c.mealsEaten || 0) > 0) addTag(`进食 ${c.mealsEaten} 次`, false);
    if (c.state === 'stalking') addTag('潜伏锁定中', true);
    else if (c.state === 'lunging') addTag('⚡ 高速突袭中', true);
    else if (c.state === 'digesting') addTag('饱餐消化中', false);
    else if (c.state === 'schooling') addTag('同步群游', false);
    if (c.puffedTimer > 0) addTag('鼓气防御中', true);
    if (c.toxinTimer > 0) addTag('警戒毒雾护体', true);
    if (c.retractTimer > 0) addTag('缩回管鞘中', false);

    for (const w of (c.warnings || [])) {
      addTag(w, true);
    }

    const growthPct = Math.round(c.growth || 0);
    $('inspGrowthBar').style.width = growthPct + '%';
    $('inspGrowthVal').textContent = growthPct + '%';
    $('inspHungerBar').style.width = Math.round(c.hunger) + '%';
    $('inspHungerVal').textContent = Math.round(c.hunger) + '%';
    $('inspComfortBar').style.width = Math.round(c.comfort) + '%';
    $('inspComfortVal').textContent = Math.round(c.comfort) + '%';
    $('inspHealthBar').style.width = Math.round(c.health) + '%';
    $('inspHealthVal').textContent = Math.round(c.health) + '%';

    const metaEl = $('inspGrowthMeta');
    if (metaEl) {
      const statusText = c.growthStatus || '平稳成长中';
      const goalText = nextGoal ? ` · 距${nextGoal.nextName}还差 ${Math.max(1, Math.round(nextGoal.threshold - (c.growth || 0)))}%` : '';
      metaEl.textContent = `🌱 ${statusText}${goalText}`;
    }

    $('inspNote').textContent = c.stateText || stage.desc;
    $('btnInspMove').disabled = store.state.tanks.length <= 1;
  }

  function showHardscapeInspector(h) {
    const def = D.getHardscape(h.type);
    $('hardscapeInspText').textContent = `${def.name} · 庇护 +${def.shelter} · 硝化 ${Math.round(def.nitrification * 100)}%`;
    $('hardscapeInspector').classList.remove('hidden');
  }

  function dropFoodAt(x, y, count) {
    const tank = store.getActiveTank();
    const surfaceY = E.getWaterSurfaceY(tank);
    const foodDef = D.getFood(ui.selectedFood);
    const n = count || 4;
    for (let i = 0; i < n; i++) {
      if (tank.foods.length > 48) tank.foods.shift();
      tank.foods.push({
        id: E.uid('fd'),
        type: ui.selectedFood,
        x: E.clamp(x + (Math.random() - 0.5) * (n > 1 ? 72 : 14), 30, D.LOGICAL_WIDTH - 30),
        y: Math.max(surfaceY + 4, y + (Math.random() - 0.5) * 14),
        vx: 0,
        age: 0,
        settledTime: 0,
        seed: Math.random() * 10
      });
    }
    // Dropping meat immediately distracts nearby stalking predators!
    if (ui.selectedFood === 'shrimp_meat') {
      E.interruptPredatorsNear(tank, x, y, 260);
    }
    renderer.splashAt(x, 8);
    sound.play('feed');
    store.incrementQuest('feeds', 1);
    E.pushLog(tank, `🪱 投放了 ${foodDef.name}`, 'info');
  }

  function scrapeAt(x, y) {
    const tank = store.getActiveTank();
    let cleaned = 0;
    for (let i = tank.glassAlgae.length - 1; i >= 0; i--) {
      const alg = tank.glassAlgae[i];
      if (E.dist(x, y, alg.x, alg.y) < alg.r + 26) {
        alg.alpha -= 0.25;
        if (alg.alpha <= 0.1) {
          tank.glassAlgae.splice(i, 1);
          cleaned++;
        }
      }
    }
    sound.play('scrape');
    if (cleaned > 0) {
      store.incrementQuest('scrapes', cleaned);
      renderer.spawnFx(x, y, 'good', '✨ 玻璃透亮');
      syncTelemetryAndControls();
    }
  }

  function topOffAt(x) {
    const tank = store.getActiveTank();
    const added = E.topOffROWater(tank, 4.5);
    renderer.splashAt(x, 10);
    sound.play('splash');
    if (added > 0.2) {
      store.incrementQuest('waterCare', 1);
      syncTelemetryAndControls();
    }
  }

  function renderCodexModal() {
    const body = $('codexBody');
    const unlockedCount = Object.keys(store.state.codex).length;
    const badgeCount = Object.keys(store.state.badges).length;
    $('codexSpeciesProgress').textContent = `${unlockedCount}/${D.SPECIES.length}`;
    $('codexBadgeProgress').textContent = `${badgeCount}/${D.BADGES.length}`;

    $('codexTabSpecies').classList.toggle('active', ui.codexTab === 'species');
    $('codexTabBadges').classList.toggle('active', ui.codexTab === 'badges');
    const filterBar = $('codexFilters');
    if (filterBar) {
      filterBar.classList.toggle('hidden', ui.codexTab !== 'species');
      filterBar.querySelectorAll('.seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.cfilter === ui.codexFilter);
      });
    }

    body.innerHTML = '';
    const grid = document.createElement('div');
    grid.className = 'codex-grid';

    if (ui.codexTab === 'species') {
      const list = D.SPECIES.filter(sp => {
        if (ui.codexFilter === 'unlocked') return !!store.state.codex[sp.id];
        if (ui.codexFilter !== 'all') return sp.guild === ui.codexFilter;
        return true;
      });
      for (const sp of list) {
        const unlocked = !!store.state.codex[sp.id];
        const card = document.createElement('div');
        card.className = 'codex-item' + (unlocked ? '' : ' locked');

        const cv = document.createElement('canvas');
        cv.width = 210;
        cv.height = 84;
        renderer.renderThumbnail(cv, sp.id);

        const title = document.createElement('h3');
        title.textContent = unlocked ? `${sp.name} (${sp.enName})` : `??? · ${D.GUILDS[sp.guild].label}`;
        const desc = document.createElement('p');
        desc.textContent = unlocked ? `${sp.desc} ${sp.ecologyNote}` : '将此海洋生物引入海缸即可解锁图鉴条目。';

        card.appendChild(cv);
        card.appendChild(title);
        card.appendChild(desc);
        grid.appendChild(card);
      }
    } else {
      for (const b of D.BADGES) {
        const unlocked = !!store.state.badges[b.id];
        const card = document.createElement('div');
        card.className = 'codex-item' + (unlocked ? '' : ' locked');
        card.innerHTML = `
          <h3>${unlocked ? '🏅 ' : '🔒 '}${b.name}</h3>
          <p>${b.desc}</p>
        `;
        grid.appendChild(card);
      }
    }
    body.appendChild(grid);
  }

  function bindEvents() {
    // Unlock mobile audio on first touch/pointer anywhere
    const firstGestureUnlock = () => {
      sound.unlock();
      document.removeEventListener('pointerdown', firstGestureUnlock);
      document.removeEventListener('touchstart', firstGestureUnlock);
    };
    document.addEventListener('pointerdown', firstGestureUnlock, { passive: true });
    document.addEventListener('touchstart', firstGestureUnlock, { passive: true });

    // Universal Dialog Modal handlers
    $('btnDialogClose').addEventListener('click', () => {
      closeDialog(null);
    });
    $('btnDialogCancel').addEventListener('click', () => {
      closeDialog($('dialogInputWrap').classList.contains('hidden') ? false : null);
    });
    $('btnDialogConfirm').addEventListener('click', () => {
      if ($('dialogInputWrap').classList.contains('hidden')) {
        closeDialog(true);
      } else {
        closeDialog($('dialogInput').value);
      }
    });
    $('dialogInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        closeDialog($('dialogInput').value);
      }
    });

    // Track touch & momentum scroll inside drawer to prevent background Ecology DOM rebuild from jumping scroll
    const drawerScroll = document.querySelector('.drawer-scroll');
    let drawerScrollIdle = null;
    const pauseEcoRebuild = (delayMs) => {
      ui.isTouchingEcology = true;
      clearTimeout(drawerScrollIdle);
      drawerScrollIdle = setTimeout(() => { ui.isTouchingEcology = false; }, delayMs || 650);
    };
    if (drawerScroll) {
      drawerScroll.addEventListener('touchstart', () => { ui.isTouchingEcology = true; clearTimeout(drawerScrollIdle); }, { passive: true });
      drawerScroll.addEventListener('touchend', () => pauseEcoRebuild(700), { passive: true });
      drawerScroll.addEventListener('touchcancel', () => pauseEcoRebuild(300), { passive: true });
      drawerScroll.addEventListener('scroll', () => pauseEcoRebuild(650), { passive: true });
    }

    // Desktop & Mobile Tabs
    document.querySelectorAll('.dtab, .mtab').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Tools
    document.querySelectorAll('.tool-btn').forEach(btn => {
      btn.addEventListener('click', () => setTool(btn.dataset.tool));
    });

    $('btnToolDone').addEventListener('click', () => setTool('observe'));
    $('btnToggleSceneryDrag').addEventListener('click', () => {
      setTool(ui.activeTool === 'scenery' ? 'observe' : 'scenery');
    });

    // Custom Tank Add / Edit Modal
    $('btnAddTank').addEventListener('click', () => openTankConfigModal('create'));
    $('btnEditTank').addEventListener('click', () => openTankConfigModal('edit'));
    $('btnCloseTankConfig').addEventListener('click', () => $('tankConfigModal').classList.add('hidden'));

    document.querySelectorAll('#tankSizeSelector .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.tankModalCap = Number(btn.dataset.cap);
        syncTankModalChips();
      });
    });
    document.querySelectorAll('#tankPlinthSelector .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.tankModalPlinth = btn.dataset.plinth;
        syncTankModalChips();
      });
    });
    document.querySelectorAll('#tankTemplateSelector .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.tankModalTpl = btn.dataset.tpl;
        syncTankModalChips();
      });
    });

    $('btnSaveTankConfig').addEventListener('click', () => {
      const name = $('inputTankName').value.trim();
      if (ui.tankModalMode === 'create') {
        const created = store.addCustomTank({
          name,
          maxCreatures: ui.tankModalCap,
          plinth: ui.tankModalPlinth,
          template: ui.tankModalTpl
        });
        if (!created) {
          showToast('最多可同时管理 8 个海缸');
          return;
        }
        renderer._cachedSubId = null;
        sound.play('splash');
        showToast(`已创建新海缸「${created.name}」`);
      } else {
        store.updateActiveTankConfig({
          name,
          maxCreatures: ui.tankModalCap,
          plinth: ui.tankModalPlinth
        });
        showToast('海缸自定义设置已保存');
      }
      $('tankConfigModal').classList.add('hidden');
      ui.selectedCreatureId = null;
      ui.selectedHardscapeId = null;
      $('creatureInspector').classList.add('hidden');
      $('hardscapeInspector').classList.add('hidden');
      syncAllUI();
    });

    $('btnDeleteTank').addEventListener('click', async () => {
      const tank = store.getActiveTank();
      if (store.state.tanks.length <= 1) {
        showToast('至少需要保留 1 个海缸');
        return;
      }
      const ok = await showConfirmDialog(
        '删除海缸',
        `确定要删除海缸「${tank.name}」及其全部生物与造景吗？此操作无法撤销。`,
        '确认删除',
        '取消'
      );
      if (ok) {
        const deletedName = tank.name;
        if (store.deleteActiveTank()) {
          renderer._cachedSubId = null;
          $('tankConfigModal').classList.add('hidden');
          ui.selectedCreatureId = null;
          ui.selectedHardscapeId = null;
          $('creatureInspector').classList.add('hidden');
          $('hardscapeInspector').classList.add('hidden');
          showToast(`已删除海缸「${deletedName}」`);
          syncAllUI();
        }
      }
    });

    // Intro stage toggle (Juvenile vs Adult)
    document.querySelectorAll('#introStageSelector .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.introStage = btn.dataset.stage;
        document.querySelectorAll('#introStageSelector .seg-btn').forEach(b => {
          b.classList.toggle('active', b === btn);
        });
        renderSpeciesCatalog();
      });
    });

    // Sprinkle food & Tank-wide Growth Nutrients
    $('btnSprinkleFood').addEventListener('click', () => {
      const tank = store.getActiveTank();
      dropFoodAt(D.LOGICAL_WIDTH * (0.28 + Math.random() * 0.44), E.getWaterSurfaceY(tank) + 6, 7);
      syncTelemetryAndControls();
    });

    $('btnNutrientDrop').addEventListener('click', () => {
      const tank = store.getActiveTank();
      const count = E.doseTankNutrients(tank, getEcoHooks());
      renderer.splashAt(D.LOGICAL_WIDTH * 0.5, 12);
      store.incrementQuest('nurtures', 1);
      showToast(count > 0 ? `已滴加全缸成长营养液，${count} 只生物获得成长加成` : '已滴加营养液，全缸生物均已成长至盛期！');
      syncAllUI();
      store.save();
    });

    // Water change & Skimmer
    $('btnWaterChange').addEventListener('click', () => {
      const tank = store.getActiveTank();
      E.siphonWaterChange(tank);
      sound.play('splash');
      renderer.splashAt(D.LOGICAL_WIDTH * 0.5, 18);
      renderer.spawnFx(D.LOGICAL_WIDTH * 0.5, 120, 'good', '💧 完成 35% 换水');
      store.incrementQuest('waterCare', 1);
      showToast('完成 35% 虹吸换水，水质焕然一新');
      syncAllUI();
      store.save();
    });

    $('btnSkimmerToggle').addEventListener('click', () => {
      const tank = store.getActiveTank();
      tank.skimmerOn = !tank.skimmerOn;
      sound.play('bubble');
      syncTelemetryAndControls();
      store.save();
    });

    $('btnCleanSkimmer').addEventListener('click', () => {
      const tank = store.getActiveTank();
      tank.skimmerLoad = 0;
      sound.play('splash');
      showToast('已倒空并清洗蛋白分离器废液杯');
      syncTelemetryAndControls();
      store.save();
    });

    // Light & Circadian Auto-Cycle & Flow & Temp
    const autoCycleBtn = $('btnAutoCycle');
    if (autoCycleBtn) {
      autoCycleBtn.addEventListener('click', () => {
        const tank = store.getActiveTank();
        tank.autoLightCycle = !tank.autoLightCycle;
        sound.play('bubble');
        showToast(tank.autoLightCycle ? '🌅 已开启自动昼夜节律光循环' : '已切换为手动光谱控制');
        syncTelemetryAndControls();
        store.save();
      });
    }

    document.querySelectorAll('#lightSelector .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const tank = store.getActiveTank();
        tank.light = btn.dataset.light;
        if (tank.autoLightCycle) {
          tank.autoLightCycle = false;
          showToast('已手动切换光谱并暂停自动昼夜循环');
        }
        syncTelemetryAndControls();
        store.save();
      });
    });

    document.querySelectorAll('#flowSelector .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const tank = store.getActiveTank();
        tank.flow = Number(btn.dataset.flow);
        renderer.splashAt(D.LOGICAL_WIDTH - 60, 10);
        syncTelemetryAndControls();
        if (ui.activeTab === 'species') renderSpeciesCatalog();
        store.save();
      });
    });

    $('sliderTemp').addEventListener('input', (e) => {
      const tank = store.getActiveTank();
      tank.targetTemp = Number(e.target.value);
      $('labelTargetTemp').textContent = tank.targetTemp.toFixed(1) + '°C';
    });
    $('sliderTemp').addEventListener('change', () => {
      if (ui.activeTab === 'species') renderSpeciesCatalog();
      store.save();
    });

    // Species Search & Compatibility Filter & Guild filters
    const searchInput = $('inputSpeciesSearch');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        ui.speciesQuery = e.target.value || '';
        renderSpeciesCatalog();
      });
    }
    const compatBtn = $('btnFilterCompat');
    if (compatBtn) {
      compatBtn.addEventListener('click', () => {
        ui.onlyCompat = !ui.onlyCompat;
        compatBtn.classList.toggle('active', ui.onlyCompat);
        renderSpeciesCatalog();
      });
    }

    document.querySelectorAll('#guildFilters .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.guildFilter = btn.dataset.guild;
        document.querySelectorAll('#guildFilters .seg-btn').forEach(b => {
          b.classList.toggle('active', b === btn);
        });
        renderSpeciesCatalog();
      });
    });

    // Topbar controls
    $('btnRoomTheme').addEventListener('click', () => {
      store.state.roomTheme = store.state.roomTheme === 'dim' ? 'light' : 'dim';
      applyRoomTheme();
      store.save();
    });

    $('btnSpeed').addEventListener('click', () => {
      const speeds = [1, 2, 4, 0];
      const next = speeds[(speeds.indexOf(store.state.speed) + 1) % speeds.length];
      store.state.speed = next;
      syncPlayback();
      store.save();
    });

    $('btnSound').addEventListener('click', () => {
      store.state.muted = !store.state.muted;
      syncPlayback();
      store.save();
    });

    $('btnZen').addEventListener('click', () => {
      document.body.classList.add('zen-mode');
      $('btnExitZen').classList.remove('hidden');
      setTimeout(() => renderer.resize(), 60);
    });
    $('btnExitZen').addEventListener('click', () => {
      document.body.classList.remove('zen-mode');
      $('btnExitZen').classList.add('hidden');
      setTimeout(() => renderer.resize(), 60);
    });

    // Creature Inspector buttons
    $('btnInspClose').addEventListener('click', () => {
      ui.selectedCreatureId = null;
      $('creatureInspector').classList.add('hidden');
    });

    $('btnInspNurture').addEventListener('click', () => {
      const tank = store.getActiveTank();
      const cr = tank.creatures.find(c => c.id === ui.selectedCreatureId);
      if (!cr) return;
      const res = E.nurtureCreature(tank, cr, getEcoHooks());
      store.incrementQuest('nurtures', 1);
      if (res) {
        updateCreatureInspector(cr);
        if (ui.activeTab === 'ecology') renderEcologyPane(true);
        store.save();
      }
    });

    $('btnInspFeed').addEventListener('click', () => {
      const tank = store.getActiveTank();
      const cr = tank.creatures.find(c => c.id === ui.selectedCreatureId);
      if (!cr) return;
      const sp = D.getSpecies(cr.speciesId);
      const preferred = sp.diet.find(d => d !== 'glass_algae' && d !== 'light') || ui.selectedFood;
      const prevFood = ui.selectedFood;
      ui.selectedFood = preferred;
      dropFoodAt(cr.x, Math.max(E.getWaterSurfaceY(tank) + 8, cr.y - 26), 2);
      ui.selectedFood = prevFood;
      renderFoodSelector();
    });

    $('btnInspRename').addEventListener('click', async () => {
      const tank = store.getActiveTank();
      const cr = tank.creatures.find(c => c.id === ui.selectedCreatureId);
      if (!cr) return;
      const name = await showPromptDialog(
        '生物命名',
        '为这条海洋生物起个专属昵称（留空恢复默认品种名）',
        cr.customName || '',
        '例如：小橘、阿蓝'
      );
      if (name !== null) {
        cr.customName = name.trim().slice(0, 12);
        updateCreatureInspector(cr);
        if (ui.activeTab === 'ecology') renderEcologyPane(true);
        store.save();
      }
    });

    $('btnInspMove').addEventListener('click', () => {
      if (store.state.tanks.length <= 1) {
        showToast('请先点击「＋ 新建」创建另一个海缸再移缸');
        return;
      }
      const tank = store.getActiveTank();
      const idx = tank.creatures.findIndex(c => c.id === ui.selectedCreatureId);
      if (idx === -1) return;
      const nextSlot = (store.state.activeSlot + 1) % store.state.tanks.length;
      const targetTank = store.state.tanks[nextSlot];
      const maxCap = targetTank.maxCreatures || 20;
      if (targetTank.creatures.length >= maxCap) {
        showToast(`${targetTank.name} 容量已满`);
        return;
      }
      const [cr] = tank.creatures.splice(idx, 1);
      targetTank.creatures.push(cr);
      ui.selectedCreatureId = null;
      $('creatureInspector').classList.add('hidden');
      showToast(`已移至 ${targetTank.name}`);
      syncAllUI();
      store.save();
    });

    $('btnInspRelease').addEventListener('click', () => {
      const tank = store.getActiveTank();
      const idx = tank.creatures.findIndex(c => c.id === ui.selectedCreatureId);
      if (idx === -1) return;
      const cr = tank.creatures[idx];
      const sp = D.getSpecies(cr.speciesId);
      tank.creatures.splice(idx, 1);
      ui.selectedCreatureId = null;
      $('creatureInspector').classList.add('hidden');
      sound.play('splash');
      showToast(`已将 ${cr.customName || sp.name} 放归大海`);
      syncAllUI();
      store.save();
    });

    // Hardscape Inspector buttons
    $('btnFlipHardscape').addEventListener('click', () => {
      const tank = store.getActiveTank();
      const hs = tank.hardscapes.find(h => h.id === ui.selectedHardscapeId);
      if (hs) {
        hs.flipped = !hs.flipped;
        store.save();
      }
    });
    $('btnRemoveHardscape').addEventListener('click', () => {
      const tank = store.getActiveTank();
      const idx = tank.hardscapes.findIndex(h => h.id === ui.selectedHardscapeId);
      if (idx !== -1) {
        const hs = tank.hardscapes[idx];
        tank.hardscapes.splice(idx, 1);
        ui.selectedHardscapeId = null;
        $('hardscapeInspector').classList.add('hidden');
        showToast(`已收起「${D.getHardscape(hs.type).name}」`);
        syncAllUI();
        store.save();
      }
    });
    $('btnCloseHardscapeInsp').addEventListener('click', () => {
      ui.selectedHardscapeId = null;
      $('hardscapeInspector').classList.add('hidden');
    });

    // Modals: Codex
    $('btnCodex').addEventListener('click', () => {
      renderCodexModal();
      $('codexModal').classList.remove('hidden');
    });
    $('btnCloseCodex').addEventListener('click', () => $('codexModal').classList.add('hidden'));
    $('codexTabSpecies').addEventListener('click', () => {
      ui.codexTab = 'species';
      renderCodexModal();
    });
    $('codexTabBadges').addEventListener('click', () => {
      ui.codexTab = 'badges';
      renderCodexModal();
    });
    document.querySelectorAll('#codexFilters .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.codexFilter = btn.dataset.cfilter;
        renderCodexModal();
      });
    });

    // Modals: Settings / Save
    $('btnSettings').addEventListener('click', () => {
      const ab = $('btnAmbientToggle');
      ab.classList.toggle('on', store.state.ambientOn);
      ab.textContent = store.state.ambientOn ? '已开启' : '已关闭';
      $('saveModal').classList.remove('hidden');
    });
    $('btnCloseSave').addEventListener('click', () => $('saveModal').classList.add('hidden'));

    $('btnAmbientToggle').addEventListener('click', () => {
      store.state.ambientOn = !store.state.ambientOn;
      sound.setAmbient(store.state.ambientOn);
      const ab = $('btnAmbientToggle');
      ab.classList.toggle('on', store.state.ambientOn);
      ab.textContent = store.state.ambientOn ? '已开启' : '已关闭';
      store.save();
    });

    $('btnExportSave').addEventListener('click', () => {
      const blob = new Blob([store.exportJSON()], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tidal-reef-save-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('已导出 JSON 存档');
    });

    $('btnImportSave').addEventListener('click', () => $('fileImportInput').click());
    $('fileImportInput').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          store.importJSON(String(reader.result));
          syncPlayback();
          applyRoomTheme();
          renderer._cachedSubId = null;
          syncAllUI();
          $('saveModal').classList.add('hidden');
          showToast('存档导入成功');
        } catch (err) {
          showToast('存档文件格式无效');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    $('btnResetTank').addEventListener('click', async () => {
      const ok = await showConfirmDialog(
        '重置当前海缸',
        '确定要将当前选中的海缸重置为该海域的初始状态吗？',
        '确认重置',
        '取消'
      );
      if (ok) {
        store.resetActiveTank();
        renderer._cachedSubId = null;
        $('saveModal').classList.add('hidden');
        syncAllUI();
        showToast('已重置当前海缸');
      }
    });

    // Modals: Photo Snapshot
    $('btnPhoto').addEventListener('click', () => {
      const tank = store.getActiveTank();
      ui.lastPhotoUrl = renderer.capturePostcard(tank, tank.name);
      $('photoPreviewImg').src = ui.lastPhotoUrl;
      $('photoModal').classList.remove('hidden');
      store.incrementQuest('photos', 1);
      sound.play('chime');
    });
    $('btnClosePhoto').addEventListener('click', () => $('photoModal').classList.add('hidden'));
    $('btnDownloadPhoto').addEventListener('click', () => {
      if (!ui.lastPhotoUrl) return;
      const a = document.createElement('a');
      a.href = ui.lastPhotoUrl;
      a.download = `tidal-reef-${Date.now()}.png`;
      a.click();
    });

    // Click backdrop to close modals
    document.querySelectorAll('.modal-backdrop').forEach(modal => {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) {
          if (modal.id === 'dialogModal') {
            closeDialog(null);
          } else {
            modal.classList.add('hidden');
          }
        }
      });
    });

    // Canvas Pointer Interactions (Desktop + Mobile Touch hardened against multi-touch & capture errors)
    const canvas = $('tankCanvas');
    canvas.addEventListener('pointerdown', (e) => {
      if (e.isPrimary === false) return;
      sound.unlock();
      ui.activePointerId = e.pointerId;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (_) {
        // Ignore capture failure on synthetic/cancelled touch pointers
      }
      const pt = renderer.toLogicalCoords(e.clientX, e.clientY);
      ui.pointerDown = true;
      renderer.pointerState = { active: true, x: pt.x, y: pt.y, tool: ui.activeTool };

      const tank = store.getActiveTank();

      if (ui.activeTool === 'feed') {
        dropFoodAt(pt.x, pt.y, 3);
        syncTelemetryAndControls();
        return;
      }
      if (ui.activeTool === 'scrape') {
        scrapeAt(pt.x, pt.y);
        return;
      }
      if (ui.activeTool === 'topoff') {
        topOffAt(pt.x);
        return;
      }

      if (ui.activeTool === 'scenery') {
        for (let i = tank.creatures.length - 1; i >= 0; i--) {
          const c = tank.creatures[i];
          const loc = D.getSpecies(c.speciesId).locomotion;
          if ((loc === 'sessile' || loc === 'burrow') && E.dist(pt.x, pt.y, c.x, c.y) < 46) {
            ui.draggingItem = { kind: 'sessile', id: c.id, ox: c.x - pt.x, oy: c.y - pt.y };
            return;
          }
        }
        for (let i = tank.hardscapes.length - 1; i >= 0; i--) {
          const h = tank.hardscapes[i];
          const def = D.getHardscape(h.type);
          if (Math.abs(pt.x - h.x) < def.w * 0.58 && Math.abs(pt.y - h.y) < def.h * 0.58) {
            ui.draggingItem = { kind: 'hardscape', id: h.id, ox: h.x - pt.x, oy: h.y - pt.y };
            ui.selectedHardscapeId = h.id;
            showHardscapeInspector(h);
            return;
          }
        }
        ui.selectedHardscapeId = null;
        $('hardscapeInspector').classList.add('hidden');
        return;
      }

      // Observe Mode: inspect clicked creature (generous 48px touch radius on mobile) or tap glass
      let hit = null;
      let bestDist = global.innerWidth < 960 ? 52 : 44;
      for (let i = tank.creatures.length - 1; i >= 0; i--) {
        const c = tank.creatures[i];
        const d = E.dist(pt.x, pt.y, c.x, c.y);
        if (d < bestDist) {
          bestDist = d;
          hit = c;
        }
      }
      if (hit) {
        ui.selectedCreatureId = hit.id;
        updateCreatureInspector(hit);
        sound.play('bubble');
        store.incrementQuest('inspects', 1);
        renderer.spawnFx(hit.x, hit.y - 20, 'info', '♥');
      } else {
        ui.selectedCreatureId = null;
        $('creatureInspector').classList.add('hidden');
        sound.play('tap');
        renderer.splashAt(pt.x, 6);
        renderer.spawnFx(pt.x, pt.y, 'info', '◌');
        // Tapping glass interrupts nearby stalking predators!
        E.interruptPredatorsNear(tank, pt.x, pt.y, 190);
        for (const c of tank.creatures) {
          if (E.dist(pt.x, pt.y, c.x, c.y) < 135) {
            const cSp = D.getSpecies(c.speciesId);
            if (c.speciesId === 'pufferfish') {
              c.puffedTimer = 5.0;
              renderer.spawnRing(c.x, c.y, '#e58359', 42);
              renderer.spawnFx(c.x, c.y - 24, 'warn', '🐡 鼓气!');
              store.unlockBadge('b_puffer');
            } else if (cSp.defense === 'toxin') {
              c.toxinTimer = 4.2;
              renderer.spawnRing(c.x, c.y, c.speciesId === 'blue_ring_octo' ? '#2ee6ff' : '#f5cb38', 40);
              renderer.spawnFx(c.x, c.y - 22, 'warn', c.speciesId === 'blue_ring_octo' ? '🔵 蓝环警戒!' : '🟡 警戒!');
              store.unlockBadge('b_puffer');
            } else if (c.speciesId === 'garden_eel') {
              c.retractTimer = 5.5;
              renderer.spawnFx(c.x, c.y - 18, 'info', '🫣 缩回沙洞!');
              store.unlockBadge('b_garden_shy');
            } else if (c.speciesId === 'tube_worm' || c.speciesId === 'feather_duster') {
              c.retractTimer = 5.5;
              renderer.spawnFx(c.x, c.y - 18, 'info', '🫣 缩回!');
              store.unlockBadge('b_tube_shy');
            } else if (c.speciesId === 'octopus' || c.speciesId === 'vampire_squid') {
              renderer.spawnInk(c.x, c.y);
              c.tx = E.clamp(c.x + (c.x < pt.x ? -120 : 120), 50, D.LOGICAL_WIDTH - 50);
              c.stateTimer = 2.0;
            } else if (cSp.locomotion === 'swim') {
              c.tx = E.clamp(c.x + (c.x < pt.x ? -95 : 95), 50, D.LOGICAL_WIDTH - 50);
              c.stateTimer = 1.6;
            }
          }
        }
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (e.isPrimary === false) return;
      if (ui.pointerDown && ui.activePointerId !== null && e.pointerId !== ui.activePointerId) return;
      const pt = renderer.toLogicalCoords(e.clientX, e.clientY);
      renderer.pointerState = { active: ui.pointerDown || ui.activeTool === 'scrape', x: pt.x, y: pt.y, tool: ui.activeTool };
      if (!ui.pointerDown) return;

      const tank = store.getActiveTank();
      if (ui.activeTool === 'scrape') {
        scrapeAt(pt.x, pt.y);
      } else if (ui.activeTool === 'topoff') {
        if (Math.random() < 0.25) topOffAt(pt.x);
      } else if (ui.activeTool === 'scenery' && ui.draggingItem) {
        if (ui.draggingItem.kind === 'hardscape') {
          const hs = tank.hardscapes.find(h => h.id === ui.draggingItem.id);
          if (hs) {
            hs.x = E.clamp(pt.x + ui.draggingItem.ox, 70, D.LOGICAL_WIDTH - 70);
            hs.y = E.clamp(pt.y + ui.draggingItem.oy, D.SAND_TOP_Y - 85, D.SAND_TOP_Y - 12);
          }
        } else if (ui.draggingItem.kind === 'sessile') {
          const cr = tank.creatures.find(c => c.id === ui.draggingItem.id);
          if (cr) {
            cr.x = E.clamp(pt.x + ui.draggingItem.ox, 50, D.LOGICAL_WIDTH - 50);
            cr.y = E.clamp(pt.y + ui.draggingItem.oy, D.SAND_TOP_Y - 78, D.SAND_TOP_Y + 8);
          }
        }
      }
    });

    const endPointer = (e) => {
      if (e && ui.activePointerId !== null && e.pointerId !== ui.activePointerId) return;
      if (ui.draggingItem) {
        store.incrementQuest('sceneryEdits', 1);
        store.save();
      }
      ui.pointerDown = false;
      ui.activePointerId = null;
      ui.draggingItem = null;
      renderer.pointerState.active = false;
    };
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);
    canvas.addEventListener('lostpointercapture', endPointer);

    // Keyboard shortcuts
    global.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (e.key !== 'Escape' && document.querySelector('.modal-backdrop:not(.hidden)')) return;
      if (e.key !== 'Escape' && e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (e.repeat) return;
        store.state.speed = store.state.speed === 0 ? (store.state.resumeSpeed || 1) : 0;
        syncPlayback();
        store.save();
      } else if (e.key === '1') {
        setTool('observe');
      } else if (e.key === '2') {
        setTool('feed');
      } else if (e.key === '3') {
        setTool('scrape');
      } else if (e.key === '4') {
        setTool('topoff');
      } else if (e.key.toLowerCase() === 'f') {
        $('btnSprinkleFood').click();
      } else if (e.key.toLowerCase() === 'l') {
        $('btnRoomTheme').click();
      } else if (e.key.toLowerCase() === 'c') {
        $('btnCodex').click();
      } else if (e.key.toLowerCase() === 'p') {
        $('btnPhoto').click();
      } else if (e.key.toLowerCase() === 'm') {
        $('btnSound').click();
      } else if (e.key.toLowerCase() === 'z') {
        if (document.body.classList.contains('zen-mode')) $('btnExitZen').click();
        else $('btnZen').click();
      } else if (e.key === 'Escape') {
        if (_dialogResolver) {
          closeDialog(null);
          return;
        }
        document.body.classList.remove('zen-mode');
        $('btnExitZen').classList.add('hidden');
        $('codexModal').classList.add('hidden');
        $('saveModal').classList.add('hidden');
        $('photoModal').classList.add('hidden');
        $('tankConfigModal').classList.add('hidden');
        setTool('observe');
      }
    });

    // ResizeObserver + orientationchange for crisp mobile resizing without per-frame reflow
    const stageEl = $('tankStage');
    if (typeof ResizeObserver !== 'undefined' && stageEl) {
      const ro = new ResizeObserver(() => renderer.resize());
      ro.observe(stageEl);
    }
    global.addEventListener('resize', () => renderer.resize());
    global.addEventListener('orientationchange', () => setTimeout(() => renderer.resize(), 120));

    // Pause animation loop cleanly when mobile browser tab is backgrounded
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        store.save();
        if (rafId !== null) {
          global.cancelAnimationFrame(rafId);
          rafId = null;
        }
      } else {
        renderer.resize();
        startLoop();
      }
    });
  }

  function startLoop() {
    if (rafId !== null) return;
    lastTickTs = performance.now();
    const hooks = getEcoHooks();

    function tick(now) {
      if (document.hidden) {
        rafId = null;
        return;
      }
      const rawDt = Math.min(0.06, Math.max(0.001, (now - lastTickTs) / 1000));
      lastTickTs = now;

      const tank = store.getActiveTank();
      const dt = rawDt * store.state.speed;

      if (dt > 0) {
        tank.simTime += dt;
        E.stepWaterChemistry(tank, dt, hooks);
        E.stepCreatures(tank, dt, hooks);
      }
      renderer.stepVisuals(tank, rawDt);
      renderer.render(tank, {
        creatureId: ui.selectedCreatureId,
        hardscapeId: ui.selectedHardscapeId
      });

      ui.uiSyncTimer += rawDt;
      if (ui.uiSyncTimer >= 0.45) {
        ui.uiSyncTimer = 0;
        syncTelemetryAndControls();
      }

      // Refresh Ecology tab at a calmer 1.2s cadence (and never while user is touching/scrolling)
      ui.ecoSyncTimer += rawDt;
      if (ui.ecoSyncTimer >= 1.2) {
        ui.ecoSyncTimer = 0;
        if (ui.activeTab === 'ecology') {
          renderEcologyPane(false);
        }
      }

      rafId = global.requestAnimationFrame(tick);
    }

    rafId = global.requestAnimationFrame(tick);
  }

  function init() {
    store.load();
    renderer = new global.AquariumRenderer($('tankCanvas'));
    renderer.resize();

    store.on((evt, payload) => {
      if (evt === 'badge' && payload) {
        sound.play('chime');
        showToast(`🏅 解锁生态徽章：${payload.name}`);
      } else if (evt === 'quests' && ui.activeTab === 'ecology') {
        renderEcologyPane(true);
      }
    });

    syncPlayback();
    applyRoomTheme();
    bindEvents();
    syncAllUI();
    setTool('observe');

    if (store.lastOfflineSummary) {
      setTimeout(() => showToast(store.lastOfflineSummary), 550);
    }

    // Auto-save every 8s when foregrounded
    setInterval(() => {
      if (!document.hidden) store.save();
    }, 8000);
    startLoop();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
