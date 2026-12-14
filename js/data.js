(function (global) {
  'use strict';

  const LOGICAL_WIDTH = 960;
  const LOGICAL_HEIGHT = 600;
  const SAND_TOP_Y = 515;

  const GUILDS = {
    sessile: { id: 'sessile', label: '固着宿主', color: '#2e9e7d' },
    community: { id: 'community', label: '群落清洁', color: '#2b8ea3' },
    territorial: { id: 'territorial', label: '领地竞争', color: '#cc7c32' },
    predator: { id: 'predator', label: '掠食深海', color: '#b55454' }
  };

  const LIGHTS = [
    { id: 'day', name: '日光', icon: '☀️', topColor: '#1f7aa1', midColor: '#125374', deepColor: '#0b3248', glowAlpha: 0.14, algaeBoost: 1.0, photoBoost: 1.0 },
    { id: 'actinic', name: '珊瑚蓝光', icon: '💠', topColor: '#144b7a', midColor: '#0c3057', deepColor: '#071b36', glowAlpha: 0.92, algaeBoost: 0.65, photoBoost: 1.15 },
    { id: 'sunset', name: '黄昏暖光', icon: '🌅', topColor: '#36687f', midColor: '#1f455c', deepColor: '#0f2536', glowAlpha: 0.35, algaeBoost: 0.85, photoBoost: 0.8 },
    { id: 'moonlight', name: '月夜微光', icon: '🌙', topColor: '#102c45', midColor: '#0a1d30', deepColor: '#05101d', glowAlpha: 0.78, algaeBoost: 0.15, photoBoost: 0.2 },
    { id: 'off', name: '熄灯', icon: '🌑', topColor: '#081622', midColor: '#050f18', deepColor: '#03080e', glowAlpha: 0.55, algaeBoost: 0.0, photoBoost: 0.0 }
  ];

  const FLOWS = [
    { level: 0, name: '静水', current: 0.0, waveAmp: 1.4 },
    { level: 1, name: '缓流', current: 0.35, waveAmp: 3.0 },
    { level: 2, name: '潮汐', current: 0.75, waveAmp: 5.2 },
    { level: 3, name: '涌浪', current: 1.35, waveAmp: 8.6 }
  ];

  const SUBSTRATES = [
    {
      id: 'coral_sand',
      name: '菲律宾珊瑚砂',
      desc: '自然缓释碳酸钙，稳定海水 pH 在 8.2 左右',
      baseColor: '#dfd4bc',
      speckDark: '#bfa988',
      speckLight: '#f4ecdb',
      phBuffer: 0.05
    },
    {
      id: 'shell_bed',
      name: '细白贝壳滩',
      desc: '明亮细腻的碎贝底床，衬托温带海藻与浅海色彩',
      baseColor: '#d9dbd5',
      speckDark: '#a6ada8',
      speckLight: '#f1f3ef',
      phBuffer: 0.03
    },
    {
      id: 'pebble_sand',
      name: '潮间砾石滩',
      desc: '圆润鹅卵石混砂，适合寄居蟹、海胆与底栖虾虎攀爬',
      baseColor: '#b7ae9f',
      speckDark: '#7b7468',
      speckLight: '#dcd5c8',
      phBuffer: 0.02
    },
    {
      id: 'volcanic_black',
      name: '深海火山黑砂',
      desc: '玄武岩细砂，极致衬托荧光珊瑚、水母与深海生物微光',
      baseColor: '#252c33',
      speckDark: '#14191e',
      speckLight: '#3f4b56',
      phBuffer: 0.0
    }
  ];

  const HARDSCAPES = [
    {
      id: 'live_rock',
      name: '多孔活石',
      cost: 28,
      shelter: 2,
      nitrification: 0.42,
      phBuffer: 0.02,
      w: 126,
      h: 92,
      desc: '内部多孔富集硝化菌，分解氨氮并提供 2 处天然洞穴庇护。'
    },
    {
      id: 'reef_arch',
      name: '海蚀拱门',
      cost: 42,
      shelter: 3,
      nitrification: 0.32,
      phBuffer: 0.02,
      w: 175,
      h: 126,
      desc: '大跨度拱洞，可打断领地鱼视线并提供 3 处安全避难所。'
    },
    {
      id: 'sunken_wood',
      name: '沉船残骸',
      cost: 48,
      shelter: 2,
      nitrification: 0.14,
      phBuffer: 0.0,
      w: 162,
      h: 108,
      desc: '饱经海水侵蚀的木骨船舷，海鳗与双色虾虎偏爱栖息于此。'
    },
    {
      id: 'giant_clam',
      name: '砗磲贝壳',
      cost: 35,
      shelter: 1,
      nitrification: 0.12,
      phBuffer: 0.04,
      w: 108,
      h: 64,
      desc: '温润的钙质巨贝壳，微幅缓冲 pH 并为小生物提供遮蔽。'
    },
    {
      id: 'hydro_vent',
      name: '微光热泉石',
      cost: 55,
      shelter: 1,
      nitrification: 0.18,
      phBuffer: 0.01,
      w: 104,
      h: 112,
      desc: '深海玄武岩烟囱，持续升腾温热矿物质气泡与微弱热光。'
    }
  ];

  const FOODS = [
    {
      id: 'algae_flake',
      name: '螺旋藻薄片',
      icon: '🍃',
      sinkSpeed: 16,
      drift: 1.25,
      nutrition: 28,
      decayRate: 0.014,
      desc: '缓慢飘落，植食与杂食鱼最爱'
    },
    {
      id: 'brine_shrimp',
      name: '丰年虾浮游饵',
      icon: '🦐',
      sinkSpeed: 24,
      drift: 1.0,
      nutrition: 34,
      decayRate: 0.018,
      desc: '随浪悬浮，小型鱼/水母/海马/珊瑚主食'
    },
    {
      id: 'shrimp_meat',
      name: '鲜切虾肉块',
      icon: '🍖',
      sinkSpeed: 54,
      drift: 0.35,
      nutrition: 52,
      decayRate: 0.025,
      desc: '迅速沉底，满足掠食者、海葵与寄居蟹'
    }
  ];

  const GROWTH_STAGES = [
    { id: 'juvenile', name: '幼体期', minGrowth: 0, maxGrowth: 35, scaleMult: 0.54, desc: '体型娇小，需多进食与稳定水质才能茁壮成长' },
    { id: 'subadult', name: '成长期', minGrowth: 35, maxGrowth: 75, scaleMult: 0.78, desc: '体色渐深、食量旺盛，开始展现领地与觅食习性' },
    { id: 'adult', name: '成年期', minGrowth: 75, maxGrowth: 100, scaleMult: 1.0, desc: '体态饱满、具备繁殖能力与完整生态位表现' },
    { id: 'elder', name: '盛期霸主', minGrowth: 100, maxGrowth: 101, scaleMult: 1.14, desc: '缸内元老级居民，体色最艳且在生态竞争中占据优势' }
  ];

  function getGrowthStage(growth) {
    const g = growth || 0;
    if (g >= 100) return GROWTH_STAGES[3];
    if (g >= 75) return GROWTH_STAGES[2];
    if (g >= 35) return GROWTH_STAGES[1];
    return GROWTH_STAGES[0];
  }

  const BIOTOPES = [
    {
      id: 'coral_reef',
      name: '浅海珊瑚礁',
      subtitle: '25.5°C · 盐度 1.025 · 潮汐光照',
      desc: '温暖清澈的热带浅海，小丑鱼与海葵共生、麒麟鱼漫步活石、医生虾设站清洁。',
      temp: 25.5,
      salinity: 1.025,
      flow: 2,
      light: 'day',
      substrate: 'coral_sand',
      starterHardscapes: [
        { type: 'live_rock', x: 255, y: SAND_TOP_Y - 38, flipped: false },
        { type: 'reef_arch', x: 645, y: SAND_TOP_Y - 52, flipped: false }
      ],
      starterSpecies: [
        { speciesId: 'sea_anemone', x: 245, y: SAND_TOP_Y - 68, growth: 82 },
        { speciesId: 'staghorn_coral', x: 735, y: SAND_TOP_Y - 12, growth: 60 },
        { speciesId: 'clownfish', x: 265, y: 360, growth: 85 },
        { speciesId: 'clownfish', x: 295, y: 382, growth: 24 },
        { speciesId: 'blue_tang', x: 520, y: 270, growth: 55 },
        { speciesId: 'mandarinfish', x: 350, y: 455, growth: 40 },
        { speciesId: 'cleaner_shrimp', x: 615, y: SAND_TOP_Y - 18, growth: 80 },
        { speciesId: 'hermit_crab', x: 430, y: SAND_TOP_Y + 6, growth: 70 }
      ]
    },
    {
      id: 'kelp_forest',
      name: '温带巨藻林',
      subtitle: '18.5°C · 盐度 1.024 · 涌浪富氧',
      desc: '凉爽涌动的巨藻海域，海藻吸收硝酸盐吐出氧气，海马攀附其间、迷你蝠鲼贴砂滑翔。',
      temp: 18.5,
      salinity: 1.024,
      flow: 3,
      light: 'day',
      substrate: 'shell_bed',
      starterHardscapes: [
        { type: 'live_rock', x: 310, y: SAND_TOP_Y - 36, flipped: true },
        { type: 'sunken_wood', x: 660, y: SAND_TOP_Y - 40, flipped: false }
      ],
      starterSpecies: [
        { speciesId: 'giant_kelp', x: 185, y: SAND_TOP_Y + 2, growth: 80 },
        { speciesId: 'giant_kelp', x: 455, y: SAND_TOP_Y + 4, growth: 45 },
        { speciesId: 'giant_kelp', x: 785, y: SAND_TOP_Y + 2, growth: 90 },
        { speciesId: 'seahorse', x: 215, y: 310, growth: 75 },
        { speciesId: 'seahorse', x: 475, y: 335, growth: 25 },
        { speciesId: 'manta_ray', x: 540, y: 435, growth: 60 },
        { speciesId: 'sea_urchin', x: 345, y: SAND_TOP_Y + 6, growth: 82 },
        { speciesId: 'bicolor_blenny', x: 625, y: SAND_TOP_Y - 48, growth: 78 }
      ]
    },
    {
      id: 'rockpool',
      name: '海岸潮间带',
      subtitle: '22.0°C · 盐度 1.023 · 暖阳碎石',
      desc: '海岸礁池的竞争舞台：螳螂虾守卫石缝、章鱼拟态潜猎、河豚受惊鼓气、雀鲷与寄居蟹争抢地盘。',
      temp: 22.0,
      salinity: 1.023,
      flow: 2,
      light: 'sunset',
      substrate: 'pebble_sand',
      starterHardscapes: [
        { type: 'reef_arch', x: 360, y: SAND_TOP_Y - 50, flipped: false },
        { type: 'giant_clam', x: 700, y: SAND_TOP_Y - 14, flipped: false }
      ],
      starterSpecies: [
        { speciesId: 'sea_anemone', x: 705, y: SAND_TOP_Y - 24, growth: 75 },
        { speciesId: 'damselfish', x: 430, y: 310, growth: 78 },
        { speciesId: 'pufferfish', x: 550, y: 270, growth: 52 },
        { speciesId: 'mantis_shrimp', x: 335, y: SAND_TOP_Y + 8, growth: 80 },
        { speciesId: 'octopus', x: 650, y: SAND_TOP_Y - 4, growth: 65 },
        { speciesId: 'hermit_crab', x: 245, y: SAND_TOP_Y + 8, growth: 80 },
        { speciesId: 'red_starfish', x: 810, y: SAND_TOP_Y - 25, growth: 75 }
      ]
    },
    {
      id: 'deep_abyss',
      name: '微光深海沟',
      subtitle: '13.0°C · 盐度 1.026 · 缓流暗光',
      desc: '冰冷幽静的中深层海沟，热泉冒泡，鹦鹉螺、水母、海鳗与发光鮟鱇鱼在蓝光下上演深海食物链。',
      temp: 13.0,
      salinity: 1.026,
      flow: 1,
      light: 'actinic',
      substrate: 'volcanic_black',
      starterHardscapes: [
        { type: 'hydro_vent', x: 250, y: SAND_TOP_Y - 46, flipped: false },
        { type: 'sunken_wood', x: 660, y: SAND_TOP_Y - 42, flipped: true }
      ],
      starterSpecies: [
        { speciesId: 'staghorn_coral', x: 375, y: SAND_TOP_Y - 2, growth: 78 },
        { speciesId: 'moon_jelly', x: 310, y: 210, growth: 72 },
        { speciesId: 'nautilus', x: 485, y: 245, growth: 64 },
        { speciesId: 'moray_eel', x: 645, y: SAND_TOP_Y - 16, growth: 84 },
        { speciesId: 'anglerfish', x: 745, y: 345, growth: 86 }
      ]
    }
  ];

  const SPECIES = [
    // --- SESSILE PRODUCERS & HOSTS (3) ---
    {
      id: 'sea_anemone',
      name: '紫点海葵',
      enName: 'Heteractis crispa',
      guild: 'sessile',
      cost: 40,
      tempRange: [21, 28],
      salinityRange: [1.022, 1.027],
      flowRange: [1, 3],
      diet: ['brine_shrimp', 'shrimp_meat'],
      locomotion: 'sessile',
      sizeTier: 2,
      bioload: 0.4,
      nocturnal: false,
      baseScale: 1.0,
      speed: 0,
      tags: ['小丑鱼宿主', '刺细胞竞争'],
      desc: '柔韧的触手随浪摇曳，能为免疫粘液的小丑鱼提供绝对安全的避难所。',
      ecologyNote: '共生/竞争：与小丑鱼互利共生；若与珊瑚距离过近（< 55px）会释放刺细胞互相灼伤。',
      palette: { base: '#e8c4b8', tip: '#8e5788', mouth: '#f2b880' }
    },
    {
      id: 'staghorn_coral',
      name: '荧光鹿角珊瑚',
      enName: 'Acropora cervicornis',
      guild: 'sessile',
      cost: 48,
      tempRange: [22, 28],
      salinityRange: [1.023, 1.026],
      flowRange: [1, 3],
      diet: ['brine_shrimp'],
      locomotion: 'sessile',
      sizeTier: 2,
      bioload: 0.25,
      nocturnal: false,
      baseScale: 1.0,
      speed: 0,
      tags: ['蓝光荧光', '吸收硝酸盐', '海马锚点'],
      desc: '分叉钙质骨骼上布满荧光虫黄藻，在珊瑚蓝光或月光下泛出迷人翠青微光。',
      ecologyNote: '共生/竞争：可为海马提供攀附锚点并略微吸收硝酸盐；与过近的邻近珊瑚或海葵争夺生长空间。',
      palette: { body: '#d98a5f', glow: '#4cf5c7', polyp: '#ffe29a' }
    },
    {
      id: 'giant_kelp',
      name: '太平洋巨藻',
      enName: 'Macrocystis pyrifera',
      guild: 'sessile',
      cost: 32,
      tempRange: [12, 24],
      salinityRange: [1.021, 1.027],
      flowRange: [1, 3],
      diet: ['light'],
      locomotion: 'sessile',
      sizeTier: 3,
      bioload: -0.35,
      nocturnal: false,
      baseScale: 1.0,
      speed: 0,
      tags: ['净水吸氮', '释放氧气', '幼鱼掩体'],
      desc: '修长舒展的黄金褐藻带，在光照下不断冒出细密氧气泡并充当小型生物的避难丛林。',
      ecologyNote: '生态生产：大幅吸收硝酸盐抑制绿藻，也是海马攀附与幼鱼躲避掠食者的天然森林。',
      palette: { blade: '#4a7c44', highlight: '#7fb05b', bladder: '#c4b862' }
    },

    // --- COMMUNITY & CLEAN-UP CREW (8) ---
    {
      id: 'clownfish',
      name: '公子小丑鱼',
      enName: 'Amphiprion ocellaris',
      guild: 'community',
      cost: 36,
      tempRange: [22, 28],
      salinityRange: [1.022, 1.027],
      flowRange: [0, 3],
      diet: ['algae_flake', 'brine_shrimp'],
      locomotion: 'swim',
      sizeTier: 1,
      bioload: 0.85,
      nocturnal: false,
      baseScale: 0.95,
      speed: 68,
      tags: ['海葵共生', '双亲护巢'],
      desc: '亮橘色躯干点缀三道雪白环纹，体表粘液可抵御海葵毒刺。',
      ecologyNote: '互利共生：有海葵时会主动游入触手间筑巢庇护、帮海葵驱赶掠食者并增加海葵长势。',
      palette: { body: '#f07133', stripe: '#fff9f2', outline: '#1e1c1a' }
    },
    {
      id: 'blue_tang',
      name: '蓝吊（刺尾鲷）',
      enName: 'Paracanthurus hepatus',
      guild: 'community',
      cost: 56,
      tempRange: [22, 28],
      salinityRange: [1.022, 1.026],
      flowRange: [1, 3],
      diet: ['algae_flake', 'glass_algae'],
      locomotion: 'swim',
      sizeTier: 2,
      bioload: 1.25,
      nocturnal: false,
      baseScale: 1.05,
      speed: 96,
      tags: ['除藻能手', '高速抢食'],
      desc: '宝石蓝身体搭配明黄尾鳍，精力充沛地穿梭缸中并啃食缸壁藻膜。',
      ecologyNote: '生态除藻与竞争：能主动啃食缸壁绿藻，抢食速度极快，容易在投喂时抢走慢食鱼的饵料。',
      palette: { body: '#1f64c7', mark: '#101d2b', tail: '#f4c73b' }
    },
    {
      id: 'moon_jelly',
      name: '海月水母',
      enName: 'Aurelia aurita',
      guild: 'community',
      cost: 52,
      tempRange: [11, 24],
      salinityRange: [1.021, 1.027],
      flowRange: [0, 2],
      diet: ['brine_shrimp'],
      locomotion: 'pulse',
      sizeTier: 2,
      bioload: 0.55,
      nocturnal: true,
      baseScale: 1.0,
      speed: 30,
      tags: ['柔美脉动', '怕强造浪', '蓝光发光'],
      desc: '伞盖一收一放优雅悬浮，四叶生殖腺在蓝光下呈现半透明幽光。',
      ecologyNote: '环境敏感：偏爱缓流与偏凉水域；若开启「3 涌浪」强水流会被冲刷受压。',
      palette: { bell: '#b9e3f5', core: '#7ad3e8', tentacle: '#d4f3ff' }
    },
    {
      id: 'seahorse',
      name: '膨腹海马',
      enName: 'Hippocampus abdominalis',
      guild: 'community',
      cost: 62,
      tempRange: [15, 25],
      salinityRange: [1.022, 1.026],
      flowRange: [0, 2],
      diet: ['brine_shrimp'],
      locomotion: 'hover',
      sizeTier: 1,
      bioload: 0.65,
      nocturnal: false,
      baseScale: 0.95,
      speed: 32,
      tags: ['卷尾攀附', '慢速摄食'],
      desc: '直立浮游的小巧海马，常把长尾缠绕在巨藻或鹿角珊瑚分枝上歇息。',
      ecologyNote: '摄食劣势：只吃浮游丰年虾且游速很慢，在抢食激烈的混养缸中建议使用「定点投喂」。',
      palette: { body: '#e6b85c', belly: '#f4dc9c', fin: '#f7ecc4' }
    },
    {
      id: 'cleaner_shrimp',
      name: '红白医生虾',
      enName: 'Lysmata amboinensis',
      guild: 'community',
      cost: 34,
      tempRange: [20, 28],
      salinityRange: [1.022, 1.026],
      flowRange: [0, 3],
      diet: ['brine_shrimp', 'shrimp_meat', 'algae_flake'],
      locomotion: 'crawl_rock',
      sizeTier: 1,
      bioload: 0.3,
      nocturnal: false,
      baseScale: 0.95,
      speed: 44,
      tags: ['建立清洁站', '清除残饵'],
      desc: '挥舞长白触须在活石上设立「清洁站」，帮路过鱼类清理体表并恢复健康。',
      ecologyNote: '清洁共生：受压力或带伤的鱼会主动游向医生虾停留片刻，由它修剪寄生虫并提升舒适度。',
      palette: { red: '#d9483b', stripe: '#ffffff', leg: '#f5d7cf' }
    },
    {
      id: 'hermit_crab',
      name: '蓝脚寄居蟹',
      enName: 'Calcinus elegans',
      guild: 'community',
      cost: 24,
      tempRange: [18, 28],
      salinityRange: [1.021, 1.028],
      flowRange: [0, 3],
      diet: ['shrimp_meat', 'algae_flake', 'brine_shrimp'],
      locomotion: 'bottom',
      sizeTier: 1,
      bioload: 0.25,
      nocturnal: false,
      baseScale: 0.95,
      speed: 26,
      tags: ['底砂清道夫', '壳位摩擦'],
      desc: '背着螺旋螺壳在砂面迈步，勤勉分解沉底残饵防止氨氮飙升。',
      ecologyNote: '底栖清理与竞争：清理沉底肉块与腐屑；若两只寄居蟹在底砂狭路相逢会短促推搡争夺地盘。',
      palette: { shell: '#c8b393', shellStripe: '#7f674b', leg: '#2e6bb0', tip: '#192638' }
    },
    {
      id: 'sea_urchin',
      name: '紫刺海胆',
      enName: 'Mespilia globulus',
      guild: 'community',
      cost: 30,
      tempRange: [16, 27],
      salinityRange: [1.022, 1.027],
      flowRange: [0, 3],
      diet: ['glass_algae', 'algae_flake'],
      locomotion: 'bottom_glass',
      sizeTier: 1,
      bioload: 0.35,
      nocturnal: false,
      baseScale: 0.95,
      speed: 14,
      tags: ['带刺防御', '专业刮藻'],
      desc: '浑身布满细密刺棘，慢悠悠爬上缸壁与石面啃掉顽固绿藻。',
      ecologyNote: '带刺生态位：坚硬棘刺让掠食者无从下口，同时与蓝吊在自然藻类资源上形成温和竞争。',
      palette: { body: '#2c3d55', spine: '#557599', band: '#89a5c2' }
    },
    {
      id: 'red_starfish',
      name: '红海星',
      enName: 'Fromia milleporella',
      guild: 'community',
      cost: 32,
      tempRange: [18, 27],
      salinityRange: [1.023, 1.026],
      flowRange: [0, 2],
      diet: ['algae_flake', 'shrimp_meat'],
      locomotion: 'bottom_glass',
      sizeTier: 1,
      bioload: 0.25,
      nocturnal: false,
      baseScale: 0.95,
      speed: 10,
      tags: ['缓慢贴壁', '比重敏感'],
      desc: '五只朱红腕足缓缓伸展，时而趴在底砂，时而吸在超白前玻璃上晒光。',
      ecologyNote: '水质指标生物：极度依赖稳定的比重（1.023–1.026），蒸发导致盐度过高时会率先不适。',
      palette: { body: '#d95436', pore: '#f5a578' }
    },

    // --- TERRITORIAL & NICHE COMPETITORS (2) ---
    {
      id: 'damselfish',
      name: '蓝魔雀鲷',
      enName: 'Chrysiptera cyanea',
      guild: 'territorial',
      cost: 28,
      tempRange: [21, 28],
      salinityRange: [1.021, 1.028],
      flowRange: [0, 3],
      diet: ['algae_flake', 'brine_shrimp'],
      locomotion: 'swim',
      sizeTier: 1,
      bioload: 0.8,
      nocturnal: false,
      baseScale: 0.9,
      speed: 88,
      tags: ['领地意识', '受庇护度影响'],
      desc: '电光蓝身姿十分耐养，但性格好斗，喜欢占领活石周边巡逻。',
      ecologyNote: '领地博弈：若缸内岩石洞穴庇护不足，它会频繁驱赶小鱼；增加活石或拱门能打断视线平息争斗。',
      palette: { body: '#1675d1', fin: '#2aa1f0', tail: '#f0ca48' }
    },
    {
      id: 'bicolor_blenny',
      name: '双色虾虎鱼',
      enName: 'Ecsenius bicolor',
      guild: 'territorial',
      cost: 38,
      tempRange: [20, 27],
      salinityRange: [1.022, 1.027],
      flowRange: [1, 3],
      diet: ['algae_flake', 'glass_algae', 'brine_shrimp'],
      locomotion: 'perch',
      sizeTier: 1,
      bioload: 0.6,
      nocturnal: false,
      baseScale: 0.92,
      speed: 74,
      tags: ['岩洞栖居', '穴居竞争'],
      desc: '前半身深靛灰、后半身橙黄，总喜欢把半个身子探出岩洞东张西望。',
      ecologyNote: '洞穴竞争：依赖活石或沉船缝隙驻守；若洞穴稀缺，会与蓝魔雀鲷争夺石面落脚点。',
      palette: { head: '#344154', tail: '#eb8838', eye: '#f7d86a' }
    },

    // --- PREDATORS & DEEP-SEA SPECIALISTS (3) ---
    {
      id: 'lionfish',
      name: '红狮子鱼',
      enName: 'Pterois volitans',
      guild: 'predator',
      cost: 88,
      tempRange: [21, 28],
      salinityRange: [1.022, 1.027],
      flowRange: [0, 2],
      diet: ['shrimp_meat'],
      locomotion: 'hover',
      sizeTier: 3,
      bioload: 1.7,
      nocturnal: false,
      baseScale: 1.15,
      speed: 44,
      tags: ['优雅掠食者', '饥饿猎杀'],
      desc: '展开羽扇般红白条纹鳍棘在水中悬停巡游，姿态华贵却暗藏猎食本能。',
      ecologyNote: '食物链警戒：吃饱鲜虾肉时安详优雅；若饥饿度低于 40%，会潜行追逐无遮蔽的小型鱼！',
      palette: { body: '#d4483b', stripe: '#f7efe6', spine: '#e8a27b' }
    },
    {
      id: 'moray_eel',
      name: '雪花海鳗',
      enName: 'Echidna nebulosa',
      guild: 'predator',
      cost: 82,
      tempRange: [13, 27],
      salinityRange: [1.022, 1.027],
      flowRange: [0, 2],
      diet: ['shrimp_meat'],
      locomotion: 'serpentine',
      sizeTier: 3,
      bioload: 1.5,
      nocturnal: true,
      baseScale: 1.1,
      speed: 58,
      tags: ['夜行穴居', 'S形游弋'],
      desc: '白底黑雪花斑纹的长躯，白天多藏在拱门与沉船阴影里，黄昏和嗅到虾肉时钻出。',
      ecologyNote: '昼伏夜出：偏好暗光与岩石穴居；长期饥饿时会对毫无掩体的小鱼和虾类形成威胁。',
      palette: { body: '#e6e4dc', spot: '#242b33', nose: '#e6b83e' }
    },
    {
      id: 'anglerfish',
      name: '深海提灯鮟鱇',
      enName: 'Melanocetus johnsonii',
      guild: 'predator',
      cost: 96,
      tempRange: [10, 19],
      salinityRange: [1.023, 1.028],
      flowRange: [0, 2],
      diet: ['shrimp_meat'],
      locomotion: 'hover',
      sizeTier: 3,
      bioload: 1.4,
      nocturnal: true,
      baseScale: 1.08,
      speed: 36,
      tags: ['冷海专精', '生物诱饵发光'],
      desc: '栖息于深海冷水的奇特猎手，额前吻触手末端悬着一盏散发蓝绿磷光的小灯笼。',
      ecologyNote: '冷水诱捕：仅适宜 10–19°C 冷水缸；在暗光下灯笼亮度增强，饥饿时会借微光诱捕小型鱼。',
      palette: { body: '#2c2938', belly: '#3e3b4e', lure: '#7df9e8', tooth: '#edece4' }
    },
    {
      id: 'mandarinfish',
      name: '七彩麒麟鱼',
      enName: 'Synchiropus splendidus',
      guild: 'community',
      cost: 58,
      tempRange: [22, 28],
      salinityRange: [1.022, 1.026],
      flowRange: [0, 2],
      diet: ['brine_shrimp'],
      locomotion: 'hover',
      sizeTier: 1,
      bioload: 0.55,
      nocturnal: false,
      baseScale: 0.94,
      speed: 38,
      tags: ['活石微虫猎手', '慢食竞争'],
      desc: '身披蓝绿橙交织迷幻斑纹的珊瑚礁精灵，偏爱贴近多孔活石啄食微小浮游生物。',
      ecologyNote: '微生态竞争：游速从容、容易被蓝吊与雀鲷抢走丰年虾，依赖活石丰沛的成熟生态。',
      palette: { body: '#1f9aa8', stripe: '#f27d3c', fin: '#226499' }
    },
    {
      id: 'manta_ray',
      name: '蓝点迷你蝠鲼',
      enName: 'Taeniura lymma',
      guild: 'community',
      cost: 76,
      tempRange: [16, 26],
      salinityRange: [1.022, 1.027],
      flowRange: [1, 3],
      diet: ['brine_shrimp', 'shrimp_meat'],
      locomotion: 'glide',
      sizeTier: 2,
      bioload: 1.15,
      nocturnal: false,
      baseScale: 1.08,
      speed: 52,
      tags: ['贴砂滑翔', '滤食浮游'],
      desc: '宽阔翼鳍如绸缎般起伏滑翔于底砂之上，背甲缀满亮青色斑点。',
      ecologyNote: '底床巡航：贴砂翻动残屑防止死水区，与底栖虾蟹共同争夺沉底浮游与虾肉。',
      palette: { body: '#8f9a78', spot: '#3dc9db', belly: '#e4decb' }
    },
    {
      id: 'nautilus',
      name: '古海鹦鹉螺',
      enName: 'Nautilus pompilius',
      guild: 'community',
      cost: 72,
      tempRange: [11, 21],
      salinityRange: [1.023, 1.027],
      flowRange: [0, 2],
      diet: ['shrimp_meat', 'brine_shrimp'],
      locomotion: 'pulse',
      sizeTier: 2,
      bioload: 0.75,
      nocturnal: true,
      baseScale: 1.0,
      speed: 28,
      tags: ['活化石', '冷水喷水推进'],
      desc: '背负黄金螺旋虎纹外壳的古老头足生物，靠漏斗喷水在冷海深处优雅倒退浮游。',
      ecologyNote: '深海食腐：适宜凉水与弱光环境，能与水母和平共处，偏好拾取沉落虾肉。',
      palette: { shell: '#efe5d1', stripe: '#a65336', tentacle: '#d9c6a8' }
    },
    {
      id: 'mantis_shrimp',
      name: '雀尾螳螂虾',
      enName: 'Odontodactylus scyllarus',
      guild: 'territorial',
      cost: 68,
      tempRange: [20, 28],
      salinityRange: [1.022, 1.027],
      flowRange: [0, 3],
      diet: ['shrimp_meat'],
      locomotion: 'bottom',
      sizeTier: 2,
      bioload: 0.85,
      nocturnal: false,
      baseScale: 1.0,
      speed: 54,
      tags: ['空化音爆拳', '石缝霸主'],
      desc: '身披孔雀绿与绯红甲壳的礁岩拳手，一对复眼灵活转动，守卫底砂岩缝领地。',
      ecologyNote: '激烈竞争与捕食：遇底栖入侵者会打出音爆冲击波驱离；极度饥饿时会伏击寄居蟹与小型甲壳类！',
      palette: { body: '#238c76', leg: '#e0583c', tail: '#2877a8' }
    },
    {
      id: 'pufferfish',
      name: '狗头河豚',
      enName: 'Arothron nigropunctatus',
      guild: 'predator',
      cost: 74,
      tempRange: [21, 28],
      salinityRange: [1.022, 1.027],
      flowRange: [0, 2],
      diet: ['shrimp_meat', 'brine_shrimp'],
      locomotion: 'hover',
      sizeTier: 2,
      bioload: 1.2,
      nocturnal: false,
      baseScale: 1.02,
      speed: 48,
      tags: ['受惊鼓气防御', '硬壳克星'],
      desc: '圆滚滚的呆萌河豚，遇到惊吓或掠食者威胁时会瞬间吸水膨胀成带刺圆球！',
      ecologyNote: '防御反制与竞争：鼓气状态可逼退大型掠食者；饥饿时会盯上底砂的寄居蟹争夺食物。',
      palette: { body: '#d8b772', belly: '#f4ebd4', spot: '#4c463c' }
    },
    {
      id: 'octopus',
      name: '拟态小章鱼',
      enName: 'Octopus vulgaris',
      guild: 'predator',
      cost: 86,
      tempRange: [16, 26],
      salinityRange: [1.023, 1.027],
      flowRange: [0, 2],
      diet: ['shrimp_meat'],
      locomotion: 'crawl_rock',
      sizeTier: 2,
      bioload: 1.25,
      nocturnal: true,
      baseScale: 1.05,
      speed: 62,
      tags: ['拟态变色', '喷墨脱身', '伏击猎手'],
      desc: '机敏的八腕头足大师，能随底砂与光线变幻肤色，受惊时喷出一团墨汁瞬间溜走。',
      ecologyNote: '高智商博弈：会与雪花海鳗争夺岩洞庇护，饥饿时悄然伏击底栖虾蟹。',
      palette: { body: '#b85c44', camo: '#6e7c74', sucker: '#f0d8c8' }
    }
  ];

  const SIZE_CM_RANGES = {
    sea_anemone: [4.5, 22.0],
    staghorn_coral: [5.0, 28.0],
    giant_kelp: [18.0, 140.0],
    clownfish: [2.4, 10.5],
    blue_tang: [4.2, 24.0],
    moon_jelly: [3.5, 22.0],
    seahorse: [3.0, 16.5],
    cleaner_shrimp: [1.8, 6.2],
    hermit_crab: [1.5, 5.5],
    sea_urchin: [2.2, 9.0],
    red_starfish: [2.5, 11.5],
    damselfish: [2.0, 8.5],
    bicolor_blenny: [2.6, 10.0],
    lionfish: [5.5, 32.0],
    moray_eel: [14.0, 68.0],
    anglerfish: [4.0, 20.0],
    mandarinfish: [2.2, 7.5],
    manta_ray: [12.0, 52.0],
    nautilus: [5.0, 21.0],
    mantis_shrimp: [3.8, 16.0],
    pufferfish: [4.0, 24.0],
    octopus: [6.0, 38.0]
  };

  function getCreatureLengthCm(speciesId, growth) {
    const range = SIZE_CM_RANGES[speciesId] || [3.0, 15.0];
    const g = Math.max(0, Math.min(100, growth || 0)) / 100;
    return +(range[0] + (range[1] - range[0]) * g).toFixed(1);
  }

  const QUEST_TEMPLATES = [
    { id: 'q_feed', title: '投喂海洋居民', desc: '向海缸投放任意饵料 2 次', metric: 'feeds', target: 2 },
    { id: 'q_nurture', title: '呵护幼体成长', desc: '使用营养长大或滴加全缸营养液 1 次', metric: 'nurtures', target: 1 },
    { id: 'q_scrape', title: '擦亮超白玻璃', desc: '使用磁力刮藻清理 3 处绿藻斑', metric: 'scrapes', target: 3 },
    { id: 'q_water', title: '调节盐度与换水', desc: '完成 1 次淡水补水或虹吸换水', metric: 'waterCare', target: 1 },
    { id: 'q_interact', title: '观察海缸居民', desc: '在缸内轻点任意生物查看或逗弄 3 次', metric: 'inspects', target: 3 },
    { id: 'q_scenery', title: '微调礁石造景', desc: '移动或新增 1 件缸内造景石材', metric: 'sceneryEdits', target: 1 },
    { id: 'q_photo', title: '记录今日海况', desc: '点击右上角留影生成 1 张海缸明信片', metric: 'photos', target: 1 }
  ];

  const BADGES = [
    { id: 'b_symbiosis', name: '海葵之家', desc: '小丑鱼在紫点海葵触手间建立共生关系' },
    { id: 'b_cleaner', name: '礁岩美容师', desc: '红白医生虾为游经的鱼类完成体表清洁' },
    { id: 'b_seahorse', name: '海草牵手', desc: '膨腹海马把尾巴稳稳缠绕在巨藻或珊瑚上' },
    { id: 'b_algae_crew', name: '无垢玻璃', desc: '生物与手动刮藻协同将硝酸盐与藻斑维持在低位' },
    { id: 'b_peace_caves', name: '和平礁区', desc: '用充足的活石与拱门洞穴平息领地鱼的争斗' },
    { id: 'b_spawn', name: '生命初啼', desc: '高生态和谐度下，一对健康海洋生物自然繁衍幼体' },
    { id: 'b_predator_tamed', name: '共舞深渊', desc: '喂饱大型掠食者并与小型鱼共存超过 2 分钟' },
    { id: 'b_all_biotopes', name: '四海巡礼', desc: '在四个生态环境之间切换或探索过不同海域' },
    { id: 'b_growth', name: '破茧成长', desc: '见证任意海洋生物在缸内完成生命阶段蜕变' },
    { id: 'b_puffer', name: '圆滚防御', desc: '观察到狗头河豚鼓气防御或螳螂虾打出音爆拳' }
  ];

  function getSpecies(id) {
    return SPECIES.find(s => s.id === id) || SPECIES[0];
  }

  function getHardscape(id) {
    return HARDSCAPES.find(h => h.id === id) || HARDSCAPES[0];
  }

  function getSubstrate(id) {
    return SUBSTRATES.find(s => s.id === id) || SUBSTRATES[0];
  }

  function getLight(id) {
    return LIGHTS.find(l => l.id === id) || LIGHTS[0];
  }

  function getFlow(level) {
    return FLOWS.find(f => f.level === level) || FLOWS[2];
  }

  function getFood(id) {
    return FOODS.find(f => f.id === id) || FOODS[1];
  }

  function getBiotope(id) {
    return BIOTOPES.find(b => b.id === id) || BIOTOPES[0];
  }

  global.AquariumData = {
    LOGICAL_WIDTH,
    LOGICAL_HEIGHT,
    SAND_TOP_Y,
    GUILDS,
    LIGHTS,
    FLOWS,
    SUBSTRATES,
    HARDSCAPES,
    FOODS,
    GROWTH_STAGES,
    SIZE_CM_RANGES,
    BIOTOPES,
    SPECIES,
    QUEST_TEMPLATES,
    BADGES,
    getGrowthStage,
    getCreatureLengthCm,
    getSpecies,
    getHardscape,
    getSubstrate,
    getLight,
    getFlow,
    getFood,
    getBiotope
  };
})(window);

