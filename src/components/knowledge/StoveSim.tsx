import { useCallback, useEffect, useId, useReducer, useRef, useState } from 'react'
import {
  BLUE,
  DOWN,
  INK,
  STAGE_BG,
  UP,
  Chip,
  GlassPanel,
  HALO,
  SliderRow,
  Sparkline,
  SpeedChip,
  Tank,
  useSmoothed,
} from './sim-primitives'

/* =============================================================================
 * 通胀 / 通缩 / 滞胀 · 灶台模拟器（三个 topic 共用，mode 切换，交互与另外三台模拟器同一套）
 *
 * 核心隐喻：经济 = 一锅汤。
 *   灶火   = 货币与财政放出来的钱 + 消费需求（火焰高度 = 火候，火阀旋钮随滑杆转动）
 *   锅里的汤 = 商品与服务的供给（料位 = 供给充裕度，汤色 = 浓汤金）
 *   泡泡   = 物价涨幅（通胀越高冒得越凶；滞胀页锅里料越来越少 = 有价无货）
 *   温度计  = CPI 同比（3% 红警戒线，0 线以下水银变蓝 = 通缩）
 *   螺旋轮  = 工资-物价螺旋（物价→工资→成本→价格，转得越快 = 预期锁得越死；通缩页倒转 = 下坠螺旋）
 * 每页一个专属图元：
 *   通胀页：螺旋轮正转为主角，泡泡从细密到狂喷
 *   通缩页：债务冰牌（名义债务固定不变 ❄，收入缩水 → 实际负担越滚越重，费雪螺旋）
 *   滞胀页：供给管断裂（断供成本暴涨）+ 政策跷跷板（治胀 ↔ 保增长，怎么压都要翘一头）
 *
 * 引擎（一轮 = 一年，六步 14 拍，跑满 8 年自动停；改参数/跳步骤 = 从轮初重放，与分红/利率页同一套）：
 *   通胀：物价涨幅 = 需求拉动（火候−供给）+ 成本推动（食材短缺）+ 预期传导（预期 × 螺旋系数）
 *         工资 = 趋势 + 物价 × 螺旋系数 → 实际购买力 = 工资 − 物价（恶性通胀时被物价反超）
 *   通缩：物价 = 等等党 + 熄火 + 债务拖累（负担越重拖得越狠，费雪闭环）− 放水对冲（效果被等等党打折 → 流动性陷阱）
 *   滞胀：物价 = 供给冲击 + 上年工资追涨（螺旋闭环）+ 政策方向 + 预期传导
 *         增长 = 潜在增速 − 冲击 ± 政策；政策压到极限（<20）触发「铁腕治胀」：预期传导直接打折（沃尔克机制）
 * ============================================================================= */

type StoveMode = 'inflation' | 'deflation' | 'stagflation'

const TREND_WAGE = 3
/** 一轮推演的年数 */
const MAX_YEARS = 8
const PI_TARGET = 2
const PI_ALERT = 3
/** 温度计量程：pi −4%..12% 映射到水银柱 0..1 */
const THERMO_MIN = -4
const THERMO_MAX = 12

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const pct = (v: number, d = 1) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(d)}%`

interface StoveState {
  s1: number
  s2: number
  s3: number
  s4: number
  playing: boolean
  activePreset: string | null
  done: boolean
}

interface Preset {
  label: string
  v1: number
  v2: number
  v3: number
  v4: number
  /** 预期通胀起点（%）：默认 2（锚定）。通胀回落情景从高位起跳，讲「预期从脱锚回到锚定」 */
  piExp0?: number
}

const preset = (label: string, v1: number, v2: number, v3: number, v4: number, piExp0?: number): Preset => ({
  label,
  v1,
  v2,
  v3,
  v4,
  piExp0,
})

/* ---------- 一轮的六步（节奏 2/2/3/2/2/3 = 14 拍） ---------- */
const PHASES_INFL = [
  { key: 'fire', label: '开火放水', note: '货币财政落地', ticks: 2 },
  { key: 'money', label: '钱进场', note: '需求传导', ticks: 2 },
  { key: 'panic', label: '抢购升温', note: '需求拉动', ticks: 3 },
  { key: 'price', label: '商家提价', note: '成本转嫁', ticks: 2 },
  { key: 'wage', label: '工资谈判', note: '螺旋传导', ticks: 2 },
  { key: 'anchor', label: '预期固化', note: '明年的基座', ticks: 3 },
] as const

const PHASES_DEFL = [
  { key: 'cool', label: '熄火收缩', note: '需求退场', ticks: 2 },
  { key: 'freeze', label: '钱退场', note: '信贷冻结', ticks: 2 },
  { key: 'discount', label: '降价促销', note: '物价阴跌', ticks: 3 },
  { key: 'profit', label: '利润压缩', note: '增长失速', ticks: 2 },
  { key: 'layoff', label: '裁员降薪', note: '收入缩水', ticks: 2 },
  { key: 'waitwin', label: '等等党胜利', note: '预期自锁', ticks: 3 },
] as const

const PHASES_STAG = [
  { key: 'shock', label: '供给冲击', note: '断供成本涨', ticks: 2 },
  { key: 'pass', label: '成本传导', note: '厂商转嫁', ticks: 2 },
  { key: 'rise', label: '物价上涨', note: '温度上行', ticks: 3 },
  { key: 'stall', label: '增长失速', note: '产出收缩', ticks: 2 },
  { key: 'wage', label: '工资谈判', note: '滞胀螺旋', ticks: 2 },
  { key: 'choose', label: '政策抉择', note: '跷跷板压哪头', ticks: 3 },
] as const

const SPEEDS = [
  { label: '慢', ms: 1200 },
  { label: '中', ms: 600 },
  { label: '快', ms: 300 },
]

/* ---------- 三页的差异化配置 ---------- */

const INFL_CFG = {
  phases: PHASES_INFL,
  axisTitle: '通胀周期 · 一年走一遍',
  axisHint: '火候、食材、螺旋三个旋钮，决定泡泡是细密还是狂喷',
  cornerDone: '八年推演完成',
  t1: '① 火候：钱与政策',
  t2: '② 这锅汤：供与求',
  t3: '③ 读数：物价与螺旋',
  potTitle: '经济这锅汤',
  potSub: '泡泡 = 物价涨幅 · 料位 = 供给充裕',
  sliderNames: ['stove', 'appetite', 'supply', 'spiral'] as const,
  presets: {
    mild: preset('温和通胀', 65, 60, 70, 30),
    demand: preset('需求过热', 90, 85, 70, 30),
    cost: preset('供给冲击涨价', 60, 55, 25, 35),
    spiral: preset('工资-物价螺旋', 60, 60, 60, 85),
    hyper: preset('恶性通胀', 100, 100, 40, 100, 4),
    tamed: preset('通胀回落', 20, 35, 70, 55, 8),
  },
  defaultPreset: 'mild',
  sliders: [
    {
      label: '灶火力度（货币）',
      hint: '货币与财政放出来的钱：M2、赤字、低利率信贷。弗里德曼——通胀永远是货币现象，火候是总闸门。',
      value: (v: number) => `开度 ${Math.round(v / 10) * 10}%`,
    },
    {
      label: '消费热度（胃口）',
      hint: '居民与企业敢不敢花钱：发钱、信心、抢购。火候 = 灶火 × 胃口，两个一起旺才是真过热。',
      value: (v: number) => `热度 ${Math.round(v / 10) * 10}%`,
    },
    {
      label: '食材供给（丰歉）',
      hint: '商品与服务的供给端：油价、供应链、产能。食材少了汤照样滚——成本推动与火候无关。',
      value: (v: number) => `供给 ${Math.round(v / 10) * 10}%`,
    },
    {
      label: '工资传导（螺旋）',
      hint: '物价涨 → 员工要加薪 → 成本涨 → 再提价。传导越强，螺旋轮转得越快，预期越容易锁死。',
      value: (v: number) => `传导 ${(0.3 + (v * 0.9) / 100).toFixed(2)}×`,
    },
  ],
  formula: (
    <>
      <span style={{ color: INK.text3 }}>物价涨幅 =</span>
      <span style={{ color: UP, fontWeight: 700 }}>需求拉动 + 成本推动 + 预期传导</span>
      <span style={{ color: INK.text3 }}>·</span>
      <span style={{ color: INK.text3 }}>预期传导 =</span>
      <span style={{ color: '#4fd1c5', fontWeight: 700 }}>通胀预期 × 螺旋系数</span>
      <span style={{ color: INK.text3 }}>·</span>
      <span style={{ color: INK.text3 }}>实际购买力 =</span>
      <span style={{ color: '#f8d27c', fontWeight: 700 }}>工资增速 − 物价涨幅</span>
    </>
  ),
  legendExtra: null,
  panelNote: '通胀由需求、供给成本、货币与财政环境及预期共同影响。工资和价格可能相互传导，但是否形成持续螺旋，取决于生产率、议价能力、预期和政策等条件。',
} as const

const DEFL_CFG = {
  phases: PHASES_DEFL,
  axisTitle: '通缩螺旋 · 一年走一遍',
  axisHint: '锅凉不凉看火，火点不着看信贷——水放了没人借才是真陷阱',
  cornerDone: '八年推演完成',
  t1: '① 火候：熄火与放水',
  t2: '② 这锅冷汤：等等党',
  t3: '③ 读数：债务与收入',
  potTitle: '经济这锅冷汤',
  potSub: '泡泡消失 = 物价阴跌 · 料位 = 卖不卖得动',
  sliderNames: ['austerity', 'wait', 'debt0', 'pump'] as const,
  presets: {
    mild: preset('温和降价', 20, 30, 30, 25),
    collapse: preset('需求坍塌', 80, 60, 40, 30),
    fisher: preset('债务通缩', 60, 70, 75, 35),
    trap: preset('流动性陷阱', 50, 85, 60, 100),
    bsr: preset('资产负债表衰退', 55, 55, 95, 45),
    japan: preset('日本化', 40, 65, 80, 75),
  },
  defaultPreset: 'mild',
  sliders: [
    {
      label: '熄火力度（紧缩）',
      hint: '财政收、货币收、杠杆压：主动把火关小。超过中性线之后，每多收一分，物价和增长一起往下。', 
      value: (v: number) => `收力 ${Math.round(v / 10) * 10}%`,
    },
    {
      label: '等等党心理',
      hint: '「明天更便宜，今天不买」：预期明天跌就推迟消费，厂商只好降价促销——预期自己兑现自己。也是放水点不着的原因。',
      value: (v: number) => `观望 ${Math.round(v / 10) * 10}%`,
    },
    {
      label: '债务规模',
      hint: '欠的钱名义固定：收入缩、债不减，实际负担越滚越重——费雪的债务-通缩螺旋，2008 与 1990 日本都是它的变体。',
      value: (v: number) => `初始 {d}${Math.round(v)}%`.replace('{d}', '债/收 '),
    },
    {
      label: '放水对冲（宽松）',
      hint: '降息、QE、财政脉冲：重新点火。但水能不能点着火，看等等党愿不愿意接——接不住就是流动性陷阱，推绳子。',
      value: (v: number) => `水力 ${Math.round(v / 10) * 10}%`,
    },
  ],
  formula: (
    <>
      <span style={{ color: INK.text3 }}>物价 =</span>
      <span style={{ color: DOWN, fontWeight: 700 }}>等等党 + 熄火 + 债务拖累 − 放水对冲</span>
      <span style={{ color: INK.text3 }}>·</span>
      <span style={{ color: INK.text3 }}>实际负担 =</span>
      <span style={{ color: '#9fd8ff', fontWeight: 700 }}>名义债务 ÷ 名义收入</span>
      <span style={{ color: INK.text3 }}>·</span>
      <span style={{ color: INK.text3 }}>放水生效 =</span>
      <span style={{ color: BLUE, fontWeight: 700 }}>力度 ×（1 − 等等党 × 0.7）</span>
    </>
  ),
  legendExtra: <span>❄ 冰牌 = 名义固定的账单（它不会跟着缩水）</span>,
  panelNote: '持续通缩可能通过推迟消费、压低收入和加重既有名义债务负担形成反馈，但并非所有降价都会引发通缩螺旋；放松货币政策的效果也取决于信贷需求与资产负债表状况。',
} as const

const STAG_CFG = {
  phases: PHASES_STAG,
  axisTitle: '滞胀一年 · 一轮走一遍',
  axisHint: '火上不得、火也撤不得——跷跷板压哪头都要付代价',
  cornerDone: '八年推演完成',
  t1: '① 火候：政策跷跷板',
  t2: '② 这锅拧巴的汤：断供',
  t3: '③ 读数：滞与胀',
  potTitle: '经济这锅拧巴的汤',
  potSub: '汤在滚（物价↑）· 料在少（增长↓）',
  sliderNames: ['shock', 'policy', 'spiral', 'heal'] as const,
  presets: {
    mild: preset('温和滞胀', 35, 45, 40, 45),
    oil: preset('石油危机', 95, 40, 80, 10),
    wagespiral: preset('工资螺旋滞胀', 55, 50, 90, 25),
    volcker: preset('沃尔克猛药', 85, 0, 70, 20, 9),
    ostrich: preset('鸵鸟放水', 70, 100, 75, 15),
    resolve: preset('冲击消退', 80, 45, 45, 100),
  },
  defaultPreset: 'mild',
  sliders: [
    {
      label: '供给冲击力度',
      hint: '能源、粮食、供应链断供：成本暴涨、产量萎缩——「价格涨、经济停」同时发生。病根在供给端，需求管理治不了。',
      value: (v: number) => `冲击 ${Math.round(v / 10) * 10}%`,
    },
    {
      label: '政策 · 治胀 ↔ 保增长',
      hint: '加息压通胀但更滞，放水保增长但更胀。压到极限（铁腕）会直接把通胀预期砸回去——沃尔克 1981 年的机制。',
      value: (v: number) => (v < 20 ? '铁腕治胀' : v < 42 ? '偏紧' : v <= 58 ? '骑墙观望' : v <= 78 ? '偏松' : '放水保增长'),
    },
    {
      label: '工资传导（滞胀螺旋）',
      hint: '涨工资 → 成本更高 → 更滞更胀。1970s 美国耗了十年，就是这轮拆不下来。',
      value: (v: number) => `传导 ${(0.3 + (v * 0.9) / 100).toFixed(2)}×`,
    },
    {
      label: '供给修复速度',
      hint: '冲击过去多久供给能恢复：修得快是软着陆，修不动就是十年滞胀——1973 与 1979 两次冲击都拖了五年以上。',
      value: (v: number) => `修复 ${Math.round(v / 10) * 10}%`,
    },
  ],
  formula: (
    <>
      <span style={{ color: INK.text3 }}>物价 =</span>
      <span style={{ color: UP, fontWeight: 700 }}>供给冲击 + 工资追涨 + 政策方向 + 预期</span>
      <span style={{ color: INK.text3 }}>·</span>
      <span style={{ color: INK.text3 }}>增长 =</span>
      <span style={{ color: DOWN, fontWeight: 700 }}>潜在增速 − 冲击 ± 政策</span>
      <span style={{ color: INK.text3 }}>·</span>
      <span style={{ color: INK.text3 }}>实际收入 =</span>
      <span style={{ color: '#f8d27c', fontWeight: 700 }}>工资增速 − 物价涨幅</span>
    </>
  ),
  legendExtra: <span>⚡ 断管 = 供给冲击（涨价又减产）</span>,
  panelNote: '滞胀描述增长疲弱与通胀偏高同时存在。供给冲击可能推高成本、压低产出，政策制定者需在通胀稳定与经济活动之间权衡；不同冲击来源和预期状态会带来不同结果。',
} as const

const CFGS = { inflation: INFL_CFG, deflation: DEFL_CFG, stagflation: STAG_CFG } as const

/* ---------- 引擎 ---------- */

function createEngine(mode: StoveMode) {
  const cfg = CFGS[mode]
  const d0 = cfg.presets[cfg.defaultPreset]

  const state: StoveState = {
    s1: d0.v1,
    s2: d0.v2,
    s3: d0.v3,
    s4: d0.v4,
    playing: true,
    activePreset: null,
    done: false,
  }

  const book = {
    /** 通胀预期（%）：螺旋的基座，每年年末按适应性预期固化 */
    piExp: d0.piExp0 ?? 2,
    /** 物价水平指数（初始 100）与名义收入指数（初始 100） */
    priceLvl: 100,
    income: 100,
    /** 名义债务指数（名义固定，缩水的只有收入） */
    debt: mode === 'deflation' ? d0.v3 : 0,
    /** 实际产出指数（初始 100） */
    output: 100,
    /** 汤料位 0..1：供给充裕度，抢购耗料、供给管补料 */
    pot: 0.62,
    /** 本年读数（makePlan 算好、各步落地） */
    pi: PI_TARGET,
    wageG: TREND_WAGE,
    growth: 3.5,
    /** 上一年名义工资增速（滞胀页喂回成本） */
    wageGPrev: TREND_WAGE,
  }
  /** 滞胀页：供给修复进度 0..1（heal 速度决定冲击是常态还是插曲） */
  let recovery = 0
  /** 预期通胀起点：跟当前情景走（通胀回落情景从高位起跳），换情景/重置时更新 */
  let piExpSeed = d0.piExp0 ?? 2
  const clock = { year: 1, phase: 0, tick: 0 }
  /** 本年方案：各分项拆开供画布展示 */
  const plan = {
    pi: PI_TARGET,
    demandPull: 0,
    costPush: 0,
    expectCarry: 0,
    waitPull: 0,
    firePull: 0,
    debtDrag: 0,
    pumpLift: 0,
    wageFeed: 0,
    wageG: TREND_WAGE,
    growth: 3.5,
    priceLvlNext: 100,
    incomeNext: 100,
    burden: mode === 'deflation' ? d0.v3 / 100 : 0,
    ironFist: false,
    effShock: 0,
  }
  const roundStart = { priceLvl: 100, income: 100, output: 100, pot: 0.62, piExp: piExpSeed, wageGPrev: TREND_WAGE, wageG: TREND_WAGE, debt: mode === 'deflation' ? d0.v3 : 0 }
  const piHist: number[] = [PI_TARGET]
  const priceHist: number[] = [100]
  const wageHist: number[] = [TREND_WAGE]
  /** 第四条走势线按页切换：通胀=实际购买力指数 / 通缩=实际负担 / 滞胀=实际收入变化 */
  const fourthHist: number[] = mode === 'deflation' ? [d0.v3 / 100] : [100]
  /** 滞胀页增长卡的走势（其余页增长不进 KPI） */
  const growthHist: number[] = [3.5]

  /** 本年方案。所有分项在轮初算好，各步按顺序落地（跳步骤/改参数靠从轮初重放） */
  const makePlan = () => {
    const [v1, v2, v3, v4] = [state.s1, state.s2, state.s3, state.s4]
    plan.ironFist = false
    plan.wageFeed = 0
    if (mode === 'inflation') {
      const heat = (v1 + v2) / 200
      const gap = heat - v3 / 100
      plan.demandPull = gap * 4
      plan.costPush = ((100 - v3) / 100) * 4
      plan.expectCarry = book.piExp * (0.3 + (v4 * 0.9) / 100)
      plan.pi = clamp(plan.demandPull + plan.costPush + plan.expectCarry, -3, 200)
      plan.wageG = 2 + 1 + Math.max(0, plan.pi) * (v4 / 100) * 0.75
      plan.growth = 3.5 + (heat - 0.5) * 3 - Math.max(0, plan.pi - 6) * 0.35
    } else if (mode === 'deflation') {
      plan.waitPull = -(v2 / 100) * 2.5
      plan.firePull = (-Math.max(0, v1 - 30) / 100) * 3
      plan.debtDrag = -Math.min(4, (v3 / 100) * 1.2 * plan.burden)
      plan.pumpLift = (v4 / 100) * 2 * (1 - (v2 / 100) * 0.7)
      plan.expectCarry = book.piExp * (0.15 + (v2 / 100) * 0.6)
      plan.pi = clamp(plan.waitPull + plan.firePull + plan.debtDrag + plan.pumpLift + plan.expectCarry, -10, 3)
      /* 名义工资跟着物价下修，同时被债务压住：负债越重，降薪与冻薪越狠（收入缩 → 负担更重，费雪闭环） */
      plan.wageG = 1 + plan.pi * (v2 / 100) * 0.5 - (v3 / 100) * 0.6
      const heat = (100 - v1 * 0.8 - v2 * 0.2) / 100
      plan.growth = 3.5 + (heat - 0.5) * 2 - Math.max(0, -plan.pi - 1) * 0.6 - (v3 / 100) * 0.5
    } else {
      const effShock = (v1 / 100) * (1 - recovery)
      plan.effShock = effShock
      plan.costPush = effShock * 5
      /* 工资追涨喂回成本：有上限——现实里工资永远追不赢物价（实际工资在缩），传导是残缺的 */
      plan.wageFeed = Math.min(4, Math.max(0, book.wageGPrev - TREND_WAGE) * 0.5)
      plan.demandPull = ((v2 - 50) / 100) * 5
      plan.ironFist = v2 < 20
      /* 预期传导至多完全接力（≤0.95，留一点衰减）；铁腕治胀直接把传导系数砸到 0.35——沃尔克的信誉机制 */
      const carryMul = Math.min(0.95, 0.3 + (v3 * 0.9) / 100) * (plan.ironFist ? 0.35 : 1)
      plan.expectCarry = book.piExp * carryMul
      plan.pi = clamp(plan.costPush + plan.wageFeed + plan.demandPull + plan.expectCarry, -3, 200)
      plan.wageG = 2 + 1 + Math.max(0, plan.pi) * (v3 / 100) * 0.8
      plan.growth = 3.5 - effShock * 4.5 + ((v2 - 50) / 100) * 1.5 - Math.max(0, plan.pi - 8) * 0.2
    }
    plan.priceLvlNext = book.priceLvl * (1 + plan.pi / 100)
    plan.incomeNext = book.income * (1 + plan.wageG / 100)
    plan.burden = mode === 'deflation' ? book.debt / plan.incomeNext : 0
  }

  const startYear = () => {
    makePlan()
    Object.assign(roundStart, { priceLvl: book.priceLvl, income: book.income, output: book.output, pot: book.pot, piExp: book.piExp, wageGPrev: book.wageGPrev, wageG: book.wageG, debt: book.debt })
  }

  const rollYear = () => {
    if (mode === 'stagflation') recovery = clamp(recovery + (state.s4 / 100) * 0.22, 0, 1)
    clock.year += 1
    clock.phase = 0
    clock.tick = 0
    startYear()
  }

  /**
   * 一步的后果。步骤索引各页不同（都从 0 起算）：
   *   物价落地：通胀=③商家提价(idx3)，通缩/滞胀=idx2（降价促销 / 物价上涨）
   *   产出落地：idx3（利润压缩 / 增长失速；通胀页不展示产出，也在这里落地）
   *   收入落地：idx4（工资谈判 / 裁员降薪）
   *   预期固化：idx5（预期固化 / 等等党胜利 / 政策抉择）
   */
  const enterPhase = (p: number) => {
    clock.tick = 0
    const priceAt = mode === 'inflation' ? 3 : 2
    if (p === priceAt) {
      book.priceLvl = plan.priceLvlNext
      book.pi = plan.pi
    } else if (p === 3) {
      book.output *= 1 + plan.growth / 100
    } else if (p === 4) {
      book.wageGPrev = book.wageG
      book.wageG = plan.wageG
      book.income = plan.incomeNext
    } else if (p === 5) {
      book.piExp = 0.55 * book.piExp + 0.45 * plan.pi
    }
  }

  /** 锅里的动态（抢购升温 / 降价促销那几拍的每一拍都在发生）：火大耗料，供给管补料。
   *  系数标定：温和通胀几年后料位缓降到 ~0.5-0.6，恶性通胀一年内被抢空见底 */
  const potFlow = () => {
    const refill =
      (state.s3 / 100) * 0.03 * (mode === 'stagflation' ? 1 - recovery : 1)
    const boil = Math.max(0, plan.pi) * 0.0018 + ((mode === 'deflation' ? (100 - state.s1) : (state.s1 + state.s2) / 2) / 100) * 0.007
    book.pot = clamp(book.pot + (refill - boil) * 1.1, 0.08, 0.92)
  }

  /** 把本年从轮初重放到第 target 步 */
  const gotoPhase = (target: number, tick: number) => {
    const t = clamp(Math.round(target), 0, cfg.phases.length - 1)
    Object.assign(book, roundStart)
    clock.phase = 0
    clock.tick = 0
    makePlan()
    for (let p = 1; p <= t; p++) {
      clock.phase = p
      enterPhase(p)
    }
    clock.phase = t
    clock.tick = clamp(tick, 0, cfg.phases[t].ticks)
    /* 重放途中锅里的料也要按走过的拍数补/耗回来：中间各步整步重放，当前步按拍数重放 */
    for (let p = 2; p < t; p++) {
      const n = cfg.phases[p].ticks
      for (let i = 0; i < n; i++) potFlow()
    }
    if (t >= 2) {
      for (let i = 0; i < clock.tick; i++) potFlow()
    }
  }

  const replan = () => gotoPhase(clock.phase, clock.tick)
  const jumpTo = (phase: number) => {
    state.done = false
    gotoPhase(phase, 0)
  }

  const tick = () => {
    if (state.done) return
    clock.tick += 1
    if (clock.tick >= cfg.phases[clock.phase].ticks) {
      if (clock.phase === cfg.phases.length - 1) {
        if (clock.year >= MAX_YEARS) {
          state.done = true
          state.playing = false
          record()
          return
        }
        rollYear()
      } else {
        clock.phase += 1
        enterPhase(clock.phase)
      }
    }
    if (clock.phase === 2 || clock.phase === 3) potFlow()
    record()
  }

  /** 走势线记录 */
  const record = () => {
    const rows: [number[], number][] = [
      [piHist, plan.pi],
      [priceHist, book.priceLvl],
      [wageHist, plan.wageG],
    ]
    if (mode === 'deflation') rows.push([fourthHist, plan.burden])
    else if (mode === 'stagflation') {
      rows.push([fourthHist, plan.wageG - plan.pi])
      rows.push([growthHist, plan.growth])
    } else rows.push([fourthHist, (book.income / book.priceLvl) * 100])
    for (const [h, v] of rows) {
      h.push(v)
      if (h.length > 60) h.shift()
    }
  }

  const restore = () => {
    book.piExp = piExpSeed
    book.priceLvl = 100
    book.income = 100
    book.debt = mode === 'deflation' ? state.s3 : 0
    book.output = 100
    book.pot = 0.62
    book.pi = PI_TARGET
    book.wageG = TREND_WAGE
    book.wageGPrev = TREND_WAGE
    book.growth = 3.5
    recovery = 0
    clock.year = 1
    clock.phase = 0
    clock.tick = 0
    for (const [h, v] of [
      [piHist, PI_TARGET],
      [priceHist, 100],
      [wageHist, TREND_WAGE],
      [fourthHist, mode === 'deflation' ? state.s3 / 100 : 100],
      [growthHist, 3.5],
    ] as [number[], number][]) {
      h.length = 0
      h.push(v)
    }
  }

  const reset = () => {
    const d = cfg.presets[cfg.defaultPreset]
    state.s1 = d.v1
    state.s2 = d.v2
    state.s3 = d.v3
    state.s4 = d.v4
    state.activePreset = null
    state.done = false
    /* 预期起点跟着情景走：重置回默认情景的起点 */
    piExpSeed = d.piExp0 ?? 2
    restore()
    startYear()
  }

  const restart = () => {
    restore()
    state.done = false
    state.playing = true
    startYear()
  }

  const applyPreset = (key: string) => {
    const p = (cfg.presets as Record<string, Preset>)[key]
    if (!p) return
    state.s1 = p.v1
    state.s2 = p.v2
    state.s3 = p.v3
    state.s4 = p.v4
    state.activePreset = key
    state.playing = true
    /* 预期起点跟新情景走（通胀回落情景从 8% 的脱锚预期起跳） */
    piExpSeed = p.piExp0 ?? 2
    /* 通缩页债务规模也是情景播种值：切情景立刻生效，而不是等下次 restart */
    if (mode === 'deflation') {
      book.debt = p.v3
      roundStart.debt = p.v3
    }
    if (state.done) restart()
    else gotoPhase(clock.phase, clock.tick)
  }

  startYear()

  return {
    mode,
    cfg,
    state,
    book,
    clock,
    plan,
    getRecovery: () => recovery,
    piHist,
    priceHist,
    wageHist,
    fourthHist,
    growthHist,
    tick,
    replan,
    jumpTo,
    reset,
    restart,
    applyPreset,
    clearPreset: () => {
      state.activePreset = null
    },
  }
}

type Engine = ReturnType<typeof createEngine>

/* ---------- 画布几何 ---------- */

const VW = 1240
const VH = 600
const TITLE_Y = 24

const INFO_X = 16
const INFO_W = 160
const INFO_H = 96
const LEFT_YS = [42, 160, 278]

const POT_X = 330
const POT_W = 280
const POT_Y = 64
const POT_H = 216
const STOVE_CX = POT_X + POT_W / 2
const FLAME_BASE = 300
const STOVE_TOP = 308

const DIAL_CX = 245
const DIAL_CY = 118
const DIAL_R = 36

const PIPE_Y = 104
const BASKET_X = 736
const BASKET_W = 150
const BASKET_Y = 70
const BASKET_H = 62
const BREAK_L = 648
const BREAK_R = 700

const DEBT_X = 680
const DEBT_W = 270
const DEBT_Y = 192
const DEBT_H = 148

const SEESAW_CX = 815
const SEESAW_CY = 330
const SEESAW_HALF = 140

const THERMO_CX = 1088
const TUBE_W = 24
const TUBE_Y = 64
const TUBE_H = 268
const BULB_CY = TUBE_Y + TUBE_H + 18
const BULB_R = 20

const WHEEL_CX = 300
const WHEEL_CY = 436
const WHEEL_R = 46

const TIMELINE_Y = 532

/* 汤色：浓汤金，和其他模拟器的蓝水区分开 */
const SOUP_HI = '#ecc576'
const SOUP_LO = '#a06a1c'
const SOUP_BACK = '#c99536'

/** 温度计水银柱 0..1：pi −4%..12% */
const thermoFrac = (pi: number) => clamp((pi - THERMO_MIN) / (THERMO_MAX - THERMO_MIN), 0.03, 1)

/* ---------- 主组件 ---------- */

export interface StoveSimProps {
  mode: StoveMode
  present?: boolean
  onTogglePresent?: () => void
}

export function StoveSim({ mode, present = false, onTogglePresent }: StoveSimProps) {
  const engineRef = useRef<Engine | null>(null)
  if (!engineRef.current) engineRef.current = createEngine(mode)
  const e = engineRef.current
  const [, force] = useReducer((x: number) => x + 1, 0)
  const uid = useId().replace(/:/g, '')
  const [speed, setSpeed] = useState(0)

  useEffect(() => {
    const t = window.setInterval(() => {
      if (e.state.playing) {
        e.tick()
        force()
      }
    }, SPEEDS[speed].ms)
    return () => window.clearInterval(t)
  }, [e, speed])

  const cfg = e.cfg
  const s = e.state
  const b = e.book
  const p = e.plan
  const phase = e.clock.phase
  const PHASES = cfg.phases
  const F = (n: number) => (present ? Math.round(n * 1.18) : n)

  const isDefl = mode === 'deflation'
  const isStag = mode === 'stagflation'
  const pi = p.pi
  const wageG = b.wageG
  const realPP = b.income / b.priceLvl
  const priceChg = b.priceLvl - 100
  const burden0 = isDefl ? s.s3 / 100 : 0
  const piColor = pi > PI_ALERT ? UP : pi < 0 ? DOWN : INK.text2
  const heat = mode === 'inflation' ? (s.s1 + s.s2) / 200 : isDefl ? (100 - s.s1 * 0.8 - s.s2 * 0.2) / 100 : clamp(0.45 + ((s.s2 - 50) / 100) * 0.35 - (s.s1 / 100) * 0.25, 0.05, 1)
  const cold = heat < 0.28
  const bubbleCount = Math.round(clamp((pi - 0.5) / 1.6, 0, 7))
  const bubbleDur = `${clamp(2.6 - pi * 0.09, 0.9, 2.6)}s`
  const wheelOn = Math.abs(pi) > 0.25
  const wheelDur = `${clamp(16 - Math.abs(pi) * 1.1, 1.2, 16)}s`
  const wheelDir = pi < -0.2 ? 'reverse' : 'normal'
  const broken = isStag && p.effShock > 0.12
  const seeSawAngle = isStag ? ((s.s2 - 50) / 50) * 9 : 0
  const dialVal = isStag ? s.s2 : s.s1
  const potLevel = b.pot
  const readY = (level: number) => (level < 0.3 ? POT_Y + 62 : POT_Y + POT_H - 18)
  const potTextY = readY(potLevel)
  const mercury = useSmoothed(thermoFrac(pi))
  const piStateText = b.piExp > 5 ? '预期脱锚' : b.piExp > 2.5 ? '预期升温' : '预期锚定'
  const piStateColor = b.piExp > 5 ? UP : b.piExp > 2.5 ? '#fbd38d' : '#7ddba8'

  const setField = useCallback(
    (k: 's1' | 's2' | 's3' | 's4', v: number) => {
      e.state[k] = v
      e.clearPreset()
      if (e.state.done) e.restart()
      else e.replan()
      force()
    },
    [e],
  )

  /* 左列读数卡（每页三张，同一壳子换内容）：cardAt 用整组平移定位，内部局部坐标固定 */
  const infoCard = (c: { k: string; v: string; vColor?: string; s1: string; s2: string }) => (
    <g key={c.k}>
      <rect x={INFO_X} y={0} width={INFO_W} height={INFO_H} rx={9} fill="rgba(15,21,33,.72)" stroke={INK.border2} strokeWidth={1.2} />
      <text x={INFO_X + 10} y={22} fill={INK.text3} fontSize={10}>
        {c.k}
      </text>
      <text x={INFO_X + 10} y={52} fill={c.vColor ?? INK.text} fontSize={15} fontWeight={700} className="num">
        {c.v}
      </text>
      <text x={INFO_X + 10} y={72} fill={INK.text2} fontSize={9.5}>
        {c.s1}
      </text>
      <text x={INFO_X + 10} y={86} fill={INK.text3} fontSize={9.5}>
        {c.s2}
      </text>
    </g>
  )
  const cardAt = (y: number, c: { k: string; v: string; vColor?: string; s1: string; s2: string }) => (
    <g key={c.k} transform={`translate(0 ${y})`}>
      {infoCard(c)}
    </g>
  )

  const leftCards = (() => {
    if (mode === 'inflation') {
      const gapText = (s.s1 + s.s2) / 200 - s.s3 / 100
      return [
        cardAt(LEFT_YS[0], { k: '火候 · 钱与需求', v: `${Math.round(heat * 100)}%`, vColor: heat > 0.7 ? UP : heat < 0.3 ? '#5fa5ff' : INK.text, s1: `灶火 ${Math.round(s.s1 / 10) * 10}% · 胃口 ${Math.round(s.s2 / 10) * 10}%`, s2: gapText > 0.08 ? '钱多货少 → 汤要滚' : gapText < -0.08 ? '货多于钱 → 汤温吞' : '供需大体相当' }),
        cardAt(LEFT_YS[1], { k: '食材 · 供给端', v: `${Math.round(s.s3 / 10) * 10}%`, vColor: s.s3 < 35 ? UP : INK.text, s1: `成本推动 +${p.costPush.toFixed(1)}pp`, s2: s.s3 < 35 ? '欠年 · 先变贵再做' : s.s3 > 70 ? '丰年 · 料充足' : '供给平稳' }),
        cardAt(LEFT_YS[2], { k: '通胀预期', v: `${b.piExp.toFixed(1)}%`, vColor: piStateColor, s1: `螺旋传导 ${(0.3 + (s.s4 * 0.9) / 100).toFixed(2)}×`, s2: piStateText }),
      ]
    }
    if (isDefl) {
      const pumpEff = (s.s4 / 100) * 2 * (1 - (s.s2 / 100) * 0.7)
      /* 放水被等等党大面积打折：水力开得大、生效率低 = 流动性陷阱（推绳子） */
      const pumpBlocked = s.s4 > 60 && 1 - (s.s2 / 100) * 0.7 < 0.45
      return [
        cardAt(LEFT_YS[0], { k: '火候 · 冷', v: `${Math.round(heat * 100)}%`, vColor: '#5fa5ff', s1: `熄火 ${Math.round(s.s1 / 10) * 10}% · 等等党 ${Math.round(s.s2 / 10) * 10}%`, s2: heat < 0.28 ? '火将熄 · 锅在回冷' : '文火 · 汤温不上' }),
        cardAt(LEFT_YS[1], { k: '等等党', v: `观望 ${Math.round(s.s2 / 10) * 10}%`, vColor: s.s2 > 60 ? '#9fd8ff' : INK.text, s1: `压物价 ${p.waitPull.toFixed(1)}pp`, s2: '明天更便宜，今天不买' }),
        cardAt(LEFT_YS[2], { k: '放水对冲', v: `生效 +${pumpEff.toFixed(1)}pp`, vColor: pumpBlocked ? '#ffb3b3' : '#9cc5ff', s1: `水力 ${Math.round(s.s4 / 10) * 10}% · 生效率 ${Math.round((1 - (s.s2 / 100) * 0.7) * 100)}%`, s2: pumpBlocked ? '点不着 · 流动性陷阱' : '水在往锅里添' }),
      ]
    }
    return [
      cardAt(LEFT_YS[0], { k: '供给冲击', v: `${Math.round(p.effShock * 100)}%`, vColor: p.effShock > 0.5 ? UP : INK.text, s1: `成本推动 +${p.costPush.toFixed(1)}pp`, s2: `修复进度 ${Math.round(e.getRecovery() * 100)}%` }),
      cardAt(LEFT_YS[1], { k: '政策档位', v: s.s2 < 20 ? '铁腕治胀' : s.s2 < 42 ? '偏紧' : s.s2 <= 58 ? '骑墙' : s.s2 <= 78 ? '偏松' : '放水', vColor: p.ironFist ? '#fbd38d' : INK.text, s1: `对物价 ${p.demandPull >= 0 ? '+' : ''}${p.demandPull.toFixed(1)}pp`, s2: p.ironFist ? '预期传导被砸掉一半' : '跷跷板压哪头都翘一头' }),
      cardAt(LEFT_YS[2], { k: '通胀预期', v: `${b.piExp.toFixed(1)}%`, vColor: piStateColor, s1: `工资追涨 +${p.wageFeed.toFixed(1)}pp`, s2: piStateText }),
    ]
  })()

  /* KPI 四卡 */
  const kpis = (() => {
    const piCard = {
      label: 'CPI 同比',
      note: `央行目标 ${PI_TARGET}%`,
      value: `${pi >= 0 ? '+' : ''}${pi.toFixed(1)}%`,
      color: piColor,
      hist: e.piHist,
      histColor: pi >= 0 ? UP : DOWN,
    }
    const priceCard = { label: '物价水平较初始', value: pct(priceChg / 100), color: priceChg > 0.5 ? UP : priceChg < -0.5 ? DOWN : INK.text2, hist: e.priceHist, histColor: priceChg >= 0 ? UP : DOWN, note: mode === 'inflation' ? '钱变毛的速度' : isDefl ? '东西在变便宜' : '汤在滚' }
    const wageCard = { label: '名义工资增速', value: `${wageG >= 0 ? '+' : ''}${wageG.toFixed(1)}%`, color: wageG > 0.3 ? UP : wageG < -0.3 ? DOWN : INK.text2, hist: e.wageHist, histColor: wageG >= 0 ? UP : DOWN, note: isDefl ? '降薪与冻薪的年份' : '螺旋传导看这里' }
    if (mode === 'inflation') return [piCard, priceCard, wageCard, { label: '实际购买力较初始', value: pct(realPP - 1), color: realPP > 1.005 ? UP : realPP < 0.995 ? DOWN : INK.text2, hist: e.fourthHist, histColor: realPP >= 1 ? UP : DOWN, note: '工资 − 物价，攒下的才是自己的' }]
    if (isDefl) return [piCard, priceCard, wageCard, { label: '债务实际负担', value: `${p.burden.toFixed(2)}×`, color: p.burden > burden0 * 1.05 ? '#fbd38d' : INK.text2, hist: e.fourthHist, histColor: '#9fd8ff', note: `名义债不变 · 收入在${wageG < 0 ? '缩水' : '爬'}，负担${p.burden > burden0 ? '越滚越重' : '平稳'}` }]
    return [piCard, { label: '经济增速', value: `${p.growth >= 0 ? '+' : ''}${p.growth.toFixed(1)}%`, color: p.growth > 0.3 ? UP : p.growth < -0.3 ? DOWN : INK.text2, hist: e.growthHist, histColor: '#9cc5ff', note: '滞 = 产出收缩 · 胀 = 汤还在滚' }, wageCard, { label: '实际收入变化', value: pct((wageG - pi) / 100), color: wageG - pi > 0.2 ? UP : wageG - pi < -0.2 ? DOWN : INK.text2, hist: e.fourthHist, histColor: '#f8d27c', note: '工资跑输物价 = 越干越穷' }]
  })()

  return (
    <section
      className={`sf-stage relative flex flex-col overflow-hidden rounded-xl border ${present ? 'h-full' : ''}`}
      style={{ background: STAGE_BG, borderColor: INK.border }}
      aria-label={`${mode === 'inflation' ? '通胀' : isDefl ? '通缩' : '滞胀'}机制 · 灶台模拟`}
    >
      {/* ---------- 控制台 ---------- */}
      <div className="flex flex-wrap items-center gap-1.5 px-3 pb-1 pt-2.5">
        {(Object.keys(cfg.presets) as string[]).map((k) => (
          <Chip
            key={k}
            on={s.activePreset === k}
            tone="red"
            title={`一键演示：${(cfg.presets as Record<string, Preset>)[k].label}`}
            onClick={() => {
              e.applyPreset(k)
              force()
            }}
          >
            {(cfg.presets as Record<string, Preset>)[k].label}
          </Chip>
        ))}
        <span className="flex-1" />
        <SpeedChip speeds={SPEEDS} index={speed} onChange={setSpeed} />
        <Chip
          on={false}
          tone="blue"
          onClick={() => {
            if (s.done) e.restart()
            else s.playing = !s.playing
            force()
          }}
        >
          {s.done ? '↻ 再放一遍' : s.playing ? '⏸ 暂停' : '▶ 播放'}
        </Chip>
        <Chip
          on={false}
          tone="blue"
          onClick={() => {
            e.reset()
            force()
          }}
        >
          ↺ 重置
        </Chip>
        {onTogglePresent && (
          <Chip on={present} tone="amber" onClick={onTogglePresent} title="全屏沉浸舞台，适合录制视频（Esc 退出）">
            {present ? '✕ 退出演示' : '◉ 演示模式'}
          </Chip>
        )}
      </div>

      {/* ---------- 主体 ---------- */}
      <div className={`flex min-h-0 flex-1 flex-col gap-2.5 px-3 ${present ? 'pb-3 xl:flex-row' : 'pb-2 2xl:flex-row'}`}>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {/* KPI */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {kpis.map((k) => (
              <GlassPanel key={k.label} className="flex flex-col px-2.5 py-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span style={{ color: INK.text3, fontSize: F(10) }}>{k.label}</span>
                  <span className="num" style={{ color: INK.text3, fontSize: F(10) }}>
                    {k.note}
                  </span>
                </div>
                <div className="num mt-0.5 font-bold" style={{ color: k.color, fontSize: F(17) }}>
                  {k.value}
                </div>
                <Sparkline data={k.hist} color={k.histColor} h={F(22)} />
              </GlassPanel>
            ))}
          </div>

          {/* 舞台画布 */}
          <div
            className="sf-canvas min-h-0 flex-1 overflow-hidden rounded-xl border"
            style={{ borderColor: INK.border, background: 'rgba(6,9,16,.5)' }}
          >
            <svg
              viewBox={`0 0 ${VW} ${VH}`}
              className="block h-full w-full"
              role="img"
              aria-label={`把经济想成一锅汤的${mode === 'inflation' ? '通胀' : isDefl ? '通缩' : '滞胀'}模拟：灶火是货币与需求，锅里的汤是供给，泡泡与温度计是物价，螺旋轮是工资-物价螺旋${isDefl ? '，另有名义固定的债务冰牌' : isStag ? '，另有断裂的供给管与政策跷跷板' : ''}`}
            >
              <defs>
                <marker id={`${uid}-a-blue`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={BLUE} />
                </marker>
                <marker id={`${uid}-a-red`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill="#ff8a8a" />
                </marker>
                <marker id={`${uid}-a-grey`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill="#94a3b8" />
                </marker>
              </defs>

              {/* ---- 区域标题 ---- */}
              <text x={INFO_X} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                {cfg.t1}
              </text>
              <text x={POT_X} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                {cfg.t2}
              </text>
              <text x={DEBT_X} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                {cfg.t3}
              </text>
              <text x={VW - 10} y={TITLE_Y} fill={UP} fontSize={11} fontWeight={700} textAnchor="end" className="num">
                {s.done ? cfg.cornerDone : `第 ${e.clock.year} / ${MAX_YEARS} 年 · ${PHASES[phase].label}`}
              </text>

              {/* ---- 左列读数卡 ---- */}
              {leftCards}

              {/* ---- 火阀旋钮 ---- */}
              <circle cx={DIAL_CX} cy={DIAL_CY} r={DIAL_R} fill="rgba(15,21,33,.72)" stroke={INK.border2} strokeWidth={1.5} />
              {[-120, -60, 0, 60, 120].map((a) => {
                const rad = ((a - 90) * Math.PI) / 180
                return (
                  <line
                    key={a}
                    x1={DIAL_CX + Math.cos(rad) * (DIAL_R - 7)}
                    y1={DIAL_CY + Math.sin(rad) * (DIAL_R - 7)}
                    x2={DIAL_CX + Math.cos(rad) * (DIAL_R - 2)}
                    y2={DIAL_CY + Math.sin(rad) * (DIAL_R - 2)}
                    stroke={INK.border2}
                    strokeWidth={1.2}
                  />
                )
              })}
              <line
                x1={DIAL_CX}
                y1={DIAL_CY}
                x2={DIAL_CX + Math.sin(((dialVal / 100) * 240 - 120) * (Math.PI / 180)) * (DIAL_R - 8)}
                y2={DIAL_CY - Math.cos(((dialVal / 100) * 240 - 120) * (Math.PI / 180)) * (DIAL_R - 8)}
                stroke={heat > 0.6 ? UP : heat < 0.25 ? '#5fa5ff' : '#fbd38d'}
                strokeWidth={3}
                strokeLinecap="round"
              />
              <circle cx={DIAL_CX} cy={DIAL_CY} r={4} fill="#8d9bb0" />
              <text x={DIAL_CX} y={DIAL_CY + DIAL_R + 16} textAnchor="middle" fill={INK.text2} fontSize={10.5} fontWeight={700}>
                火阀 · {Math.round(heat * 100)}%
              </text>
              <text x={DIAL_CX} y={DIAL_CY + DIAL_R + 32} textAnchor="middle" fill={INK.text3} fontSize={9.5}>
                {isDefl ? '熄火/放水都在这' : isStag ? '拧它=压跷跷板' : '拧大 = 放水开火'}
              </text>

              {/* ---- 灶台 + 火焰（火焰画在锅之前，锅底压住火苗尖） ---- */}
              <ellipse cx={STOVE_CX} cy={POT_Y + POT_H + 8} rx={150} ry={10} fill="rgba(148,163,184,.10)" />
              <g transform={`translate(${STOVE_CX} ${FLAME_BASE}) scale(1 ${(0.18 + heat * 0.85).toFixed(3)})`}>
                <path
                  className="stove-flame"
                  d="M0 0 C -30 -16 -24 -56 0 -84 C 24 -56 30 -16 0 0 Z"
                  fill={cold ? '#3b6fd6' : '#ff8a3d'}
                  opacity={0.55}
                />
                <path
                  className="stove-flame stove-flame2"
                  d="M0 0 C -20 -12 -16 -40 0 -60 C 16 -40 20 -12 0 0 Z"
                  fill={cold ? '#5fa5ff' : '#ffc247'}
                  opacity={0.8}
                />
                <path className="stove-flame stove-flame3" d="M0 0 C -11 -8 -9 -26 0 -38 C 9 -26 11 -8 0 0 Z" fill={cold ? '#bcd9ff' : '#fff0a8'} />
              </g>
              <rect x={POT_X + 10} y={STOVE_TOP} width={POT_W - 20} height={22} rx={6} fill="rgba(15,21,33,.9)" stroke={INK.border2} strokeWidth={1.2} />
              <text x={STOVE_CX} y={STOVE_TOP + 15} textAnchor="middle" fill={cold ? '#5fa5ff' : '#ffb98a'} fontSize={10} fontWeight={700}>
                {isStag ? (cold ? '火撤不得 · 加火汤更滚' : '火上不得 · 火也撤不得') : cold ? '灶火将熄 · 汤在回冷' : `灶火 · 火候 ${Math.round(heat * 100)}%`}
              </text>

              {/* ---- 锅（汤） ---- */}
              <Tank
                x={POT_X}
                y={POT_Y}
                w={POT_W}
                h={POT_H}
                level={potLevel}
                id={`${uid}-pot`}
                hi={SOUP_HI}
                lo={SOUP_LO}
                back={SOUP_BACK}
                hot={pi > 6}
              />
              <text x={POT_X + 16} y={POT_Y + 26} fill={INK.text} fontSize={14} fontWeight={700} {...HALO}>
                {cfg.potTitle}
              </text>
              <text x={POT_X + 16} y={POT_Y + 44} fill={INK.text3} fontSize={10} {...HALO}>
                {cfg.potSub}
              </text>
              <text x={POT_X + 16} y={potTextY} fill="#ffe9b8" fontSize={13} fontWeight={700} className="num" {...HALO}>
                料位 {Math.round(potLevel * 100)}%
              </text>
              <text x={POT_X + 16} y={potTextY + 15} fill={INK.text3} fontSize={9.5} {...HALO}>
                {isDefl ? '等等党不买 → 汤凉料陈' : pi > 4 ? '抢购耗料 · 供不应求' : '供需大体跟得上'}
              </text>
              {/* 沸腾泡泡：通胀越高越密（clip 在锅里，rAF 不接管，纯 CSS 上浮） */}
              {bubbleCount > 0 && (
                <g clipPath={`url(#${uid}-pot-clip)`}>
                  {Array.from({ length: bubbleCount }).map((_, i) => (
                    <circle
                      key={i}
                      className="stove-bubble"
                      cx={POT_X + 36 + ((i * 53) % (POT_W - 72))}
                      cy={POT_Y + POT_H - 26}
                      r={3 + ((i * 7) % 4)}
                      fill="#ffe9b8"
                      opacity={0.7}
                      style={{ animationDuration: bubbleDur, animationDelay: `${-i * 0.37}s` }}
                    />
                  ))}
                </g>
              )}

              {/* ---- 供给管 + 食材筐 ---- */}
              <path
                d={`M${BASKET_X} ${PIPE_Y} H${POT_X + POT_W}`}
                stroke={broken ? 'rgba(148,163,184,.25)' : SOUP_BACK}
                strokeWidth={broken ? 2 : 4}
                fill="none"
                className={!broken && pi >= -0.5 ? 'sf-flow' : undefined}
                opacity={broken ? 0.5 : 0.85}
              />
              {broken && (
                <>
                  <path d={`M${BREAK_L} ${PIPE_Y} H${BREAK_R}`} stroke="rgba(148,163,184,.18)" strokeWidth={2} fill="none" />
                  <path
                    d={`M${BREAK_L} ${PIPE_Y - 9} L${BREAK_L + 14} ${PIPE_Y + 6} L${BREAK_L + 4} ${PIPE_Y + 10} L${BREAK_L + 20} ${PIPE_Y + 26}`}
                    stroke="#ff8a8a"
                    strokeWidth={2}
                    fill="none"
                    strokeLinecap="round"
                  />
                  <text x={(BREAK_L + BREAK_R) / 2} y={PIPE_Y - 18} textAnchor="middle" fill="#ff8a8a" fontSize={11} fontWeight={800}>
                    ⚡ 断供 · 成本暴涨
                  </text>
                </>
              )}
              <path d={`M${BASKET_X} ${BASKET_Y + 14} L${BASKET_X + BASKET_W} ${BASKET_Y + 14} L${BASKET_X + BASKET_W - 26} ${BASKET_Y + BASKET_H} L${BASKET_X + 26} ${BASKET_Y + BASKET_H} Z`} fill="rgba(148,163,184,.08)" stroke={broken ? 'rgba(255,138,138,.5)' : INK.border2} strokeWidth={1.2} strokeLinejoin="round" />
              <text x={BASKET_X + BASKET_W / 2} y={BASKET_Y + 38} textAnchor="middle" fill={broken ? INK.text3 : '#e2c896'} fontSize={11} fontWeight={700} {...HALO}>
                食材筐
              </text>
              <text x={BASKET_X + BASKET_W / 2} y={BASKET_Y + 56} textAnchor="middle" fill={INK.text3} fontSize={10} className="num" {...HALO}>
                {isStag ? `供给 ${Math.round((s.s3 / 100) * (1 - e.getRecovery()) * 100)}%` : `供给 ${Math.round(s.s3 / 10) * 10}%`}
              </text>

              {/* ---- 通缩专属：债务冰牌 ---- */}
              {isDefl && (
                <g>
                  <rect x={DEBT_X} y={DEBT_Y} width={DEBT_W} height={DEBT_H} rx={10} fill="rgba(159,216,255,.05)" stroke="rgba(159,216,255,.4)" strokeWidth={1.2} />
                  <text x={DEBT_X + 14} y={DEBT_Y + 24} fill="#cfe9ff" fontSize={12} fontWeight={800}>
                    债务冰牌 · 名义固定
                  </text>
                  <text x={DEBT_X + DEBT_W - 14} y={DEBT_Y + 24} fill="#9fd8ff" fontSize={13}>
                    ❄
                  </text>
                  <text x={DEBT_X + 14} y={DEBT_Y + 52} fill={INK.text3} fontSize={10}>
                    名义债务（一分不少）
                  </text>
                  <text x={DEBT_X + 14} y={DEBT_Y + 76} fill="#cfe9ff" fontSize={16} fontWeight={700} className="num">
                    {b.debt.toFixed(0)} 万亿
                  </text>
                  <text x={DEBT_X + 14} y={DEBT_Y + 102} fill={INK.text3} fontSize={10}>
                    名义收入（跟着工资走）
                  </text>
                  <text x={DEBT_X + 14} y={DEBT_Y + 126} fill={wageG < 0 ? DOWN : INK.text2} fontSize={16} fontWeight={700} className="num">
                    {b.income.toFixed(0)} 万亿 {wageG < 0 ? '↓' : ''}
                  </text>
                  <text x={DEBT_X + DEBT_W - 14} y={DEBT_Y + 66} textAnchor="end" fill={INK.text3} fontSize={10}>
                    实际负担
                  </text>
                  <text x={DEBT_X + DEBT_W - 14} y={DEBT_Y + 98} textAnchor="end" fill={p.burden > burden0 * 1.05 ? '#fbd38d' : INK.text2} fontSize={22} fontWeight={800} className="num">
                    {p.burden.toFixed(2)}×
                  </text>
                  <text x={DEBT_X + DEBT_W - 14} y={DEBT_Y + 120} textAnchor="end" fill={INK.text3} fontSize={9.5}>
                    {p.burden > burden0 * 1.05 ? '费雪螺旋 · 越滚越重 ↑' : '负担平稳'}
                  </text>
                  <text x={DEBT_X + 14} y={DEBT_Y + DEBT_H - 12} fill={INK.text3} fontSize={9.5}>
                    抛资产还债 → 价格再跌 → 负担更重
                  </text>
                </g>
              )}

              {/* ---- 滞胀专属：政策跷跷板 ---- */}
              {isStag && (
                <g>
                  <text x={DEBT_X} y={DEBT_Y + 14} fill={INK.text2} fontSize={12} fontWeight={800}>
                    央行两难 · 治胀 ↔ 保增长
                  </text>
                  <rect x={SEESAW_CX - 60} y={SEESAW_CY + 42} width={120} height={12} rx={3} fill="rgba(15,21,33,.9)" stroke={INK.border2} strokeWidth={1.2} />
                  <path d={`M${SEESAW_CX - 26} ${SEESAW_CY + 42} L${SEESAW_CX} ${SEESAW_CY} L${SEESAW_CX + 26} ${SEESAW_CY + 42} Z`} fill="rgba(148,163,184,.16)" stroke={INK.border2} strokeWidth={1.2} strokeLinejoin="round" />
                  <g transform={`rotate(${seeSawAngle.toFixed(2)} ${SEESAW_CX} ${SEESAW_CY})`}>
                    <line x1={SEESAW_CX - SEESAW_HALF} x2={SEESAW_CX + SEESAW_HALF} y1={SEESAW_CY} y2={SEESAW_CY} stroke={INK.text2} strokeWidth={3.5} strokeLinecap="round" />
                    <circle cx={SEESAW_CX - SEESAW_HALF + 14} cy={SEESAW_CY - 15} r={15} fill="rgba(255,93,93,.14)" stroke={UP} strokeWidth={1.6} />
                    <circle cx={SEESAW_CX + SEESAW_HALF - 14} cy={SEESAW_CY - 15} r={15} fill="rgba(95,165,255,.12)" stroke={BLUE} strokeWidth={1.6} />
                  </g>
                  <text x={SEESAW_CX - SEESAW_HALF + 14} y={SEESAW_CY - 40} textAnchor="middle" fill={UP} fontSize={11} fontWeight={700}>
                    物价
                  </text>
                  <text x={SEESAW_CX - SEESAW_HALF + 14} y={SEESAW_CY + 26} textAnchor="middle" fill={INK.text3} fontSize={9.5} className="num">
                    {p.demandPull >= 0 ? `+${p.demandPull.toFixed(1)}` : p.demandPull.toFixed(1)}pp
                  </text>
                  <text x={SEESAW_CX + SEESAW_HALF - 14} y={SEESAW_CY - 40} textAnchor="middle" fill={BLUE} fontSize={11} fontWeight={700}>
                    增长
                  </text>
                  <text x={SEESAW_CX + SEESAW_HALF - 14} y={SEESAW_CY + 26} textAnchor="middle" fill={INK.text3} fontSize={9.5} className="num">
                    {((s.s2 - 50) / 100) * 1.5 >= 0 ? '+' : ''}
                    {(((s.s2 - 50) / 100) * 1.5).toFixed(1)}pp
                  </text>
                  <text x={SEESAW_CX} y={SEESAW_CY + 78} textAnchor="middle" fill={p.ironFist ? '#fbd38d' : INK.text3} fontSize={10} fontWeight={p.ironFist ? 700 : 400}>
                    {p.ironFist ? '铁腕治胀：把预期传导直接砸掉一半（沃尔克时刻）' : s.s2 > 78 ? '放水保增长：汤滚得更凶' : s.s2 < 22 ? '猛撤火：汤不滚了，锅也凉' : '跷跷板骑在中间，两头都翘'}
                  </text>
                </g>
              )}

              {/* ---- 温度计（CPI）---- */}
              <text x={THERMO_CX} y={TUBE_Y - 8} textAnchor="middle" fill={INK.text3} fontSize={10.5} fontWeight={700}>
                CPI 温度计
              </text>
              <rect x={THERMO_CX - TUBE_W / 2} y={TUBE_Y} width={TUBE_W} height={TUBE_H} rx={TUBE_W / 2} fill="rgba(8,13,22,.72)" stroke={INK.border2} strokeWidth={1.2} />
              {/* 刻度 */}
              {[10, 5, PI_ALERT, PI_TARGET, 0, THERMO_MIN].map((v) => {
                const y = TUBE_Y + TUBE_H - thermoFrac(v) * TUBE_H
                const isAlert = v === PI_ALERT
                const isZero = v === 0
                return (
                  <g key={v}>
                    <line
                      x1={THERMO_CX + TUBE_W / 2}
                      x2={THERMO_CX + TUBE_W / 2 + 10}
                      y1={y}
                      y2={y}
                      stroke={isAlert ? '#ff8a8a' : INK.border2}
                      strokeWidth={isAlert ? 1.4 : 1}
                      strokeDasharray={isAlert ? '4 3' : undefined}
                    />
                    <text x={THERMO_CX + TUBE_W / 2 + 14} y={y + 3.5} fill={isAlert ? '#ffb3b3' : INK.text3} fontSize={9.5} className="num">
                      {v}%
                    </text>
                    {isAlert && (
                      <line x1={THERMO_CX - TUBE_W / 2} x2={THERMO_CX + TUBE_W / 2} y1={y} y2={y} stroke="rgba(255,138,138,.5)" strokeWidth={1} strokeDasharray="4 3" />
                    )}
                  </g>
                )
              })}
              {/* 水银柱 + 球泡 */}
              {(() => {
                const h = Math.max(6, mercury * TUBE_H)
                const color = pi > PI_ALERT ? '#ff6d6d' : pi < 0 ? '#5fa5ff' : '#f0a24a'
                return (
                  <g>
                    <rect x={THERMO_CX - 8} y={TUBE_Y + TUBE_H - h} width={16} height={h} rx={7} fill={color} opacity={0.9} />
                    <circle cx={THERMO_CX} cy={BULB_CY} r={BULB_R} fill={color} stroke="rgba(6,9,16,.9)" strokeWidth={1.5} />
                  </g>
                )
              })()}
              <text x={THERMO_CX} y={BULB_CY + BULB_R + 18} textAnchor="middle" fill={INK.text3} fontSize={9.5}>
                {pi > PI_ALERT ? '高烧' : pi > PI_TARGET ? '偏热' : pi >= 0 ? '温和' : '失温'}
              </text>

              {/* ---- 工资-物价螺旋轮 ---- */}
              <text x={WHEEL_CX} y={WHEEL_CY - WHEEL_R - 22} textAnchor="middle" fill={INK.text2} fontSize={11} fontWeight={700}>
                工资-物价螺旋轮
              </text>
              <circle cx={WHEEL_CX} cy={WHEEL_CY} r={WHEEL_R} fill="rgba(15,21,33,.5)" stroke={INK.border2} strokeWidth={1.2} />
              {wheelOn && (
                <g
                  className="stove-wheel"
                  style={{ animationDuration: wheelDur, animationDirection: wheelDir }}
                >
                  <circle cx={WHEEL_CX} cy={WHEEL_CY} r={WHEEL_R - 12} fill="none" stroke="#4fd1c5" strokeWidth={1.6} strokeDasharray="10 7" opacity={0.8} />
                  <path d={`M${WHEEL_CX + WHEEL_R - 12} ${WHEEL_CY - 6} L${WHEEL_CX + WHEEL_R - 4} ${WHEEL_CY} L${WHEEL_CX + WHEEL_R - 12} ${WHEEL_CY + 6} Z`} fill="#4fd1c5" />
                </g>
              )}
              <text x={WHEEL_CX} y={WHEEL_CY + 4} textAnchor="middle" fill={wheelOn ? '#4fd1c5' : INK.text3} fontSize={10} fontWeight={700}>
                {Math.abs(pi) > 6 ? '狂转' : wheelOn ? '转动' : '停转'}
              </text>
              <text x={WHEEL_CX} y={WHEEL_CY - WHEEL_R + 8} textAnchor="middle" fill={INK.text3} fontSize={9.5}>
                物价↑
              </text>
              <text x={WHEEL_CX + WHEEL_R + 10} y={WHEEL_CY + 3.5} fill={INK.text3} fontSize={9.5}>
                工资↑
              </text>
              <text x={WHEEL_CX} y={WHEEL_CY + WHEEL_R + 12} textAnchor="middle" fill={INK.text3} fontSize={9.5}>
                成本↑
              </text>
              <text x={WHEEL_CX - WHEEL_R - 10} y={WHEEL_CY + 3.5} textAnchor="end" fill={INK.text3} fontSize={9.5}>
                再提价
              </text>
              <text x={WHEEL_CX} y={WHEEL_CY + WHEEL_R + 30} textAnchor="middle" fill={INK.text3} fontSize={9.5}>
                {pi < -0.2 ? '倒转 = 下坠螺旋（越等越跌）' : wheelOn ? '转得越快 = 预期锁得越死' : '螺旋停转 = 预期仍锚定'}
              </text>

              {/* ---- 当前步骤高亮：每个模式的六步照亮的图元不同 ---- */}
              {(() => {
                const potBox = { x: POT_X, y: POT_Y, w: POT_W, h: POT_H }
                const dialBox = { x: DIAL_CX - DIAL_R, y: DIAL_CY - DIAL_R, w: DIAL_R * 2, h: DIAL_R * 2 }
                const wheelBox = { x: WHEEL_CX - WHEEL_R - 12, y: WHEEL_CY - WHEEL_R - 12, w: (WHEEL_R + 12) * 2, h: (WHEEL_R + 12) * 2 }
                const expBox = { x: INFO_X - 4, y: LEFT_YS[2] - 4, w: INFO_W + 8, h: INFO_H + 8 }
                const pipeBox = { x: POT_X + POT_W, y: PIPE_Y - 36, w: BASKET_X + BASKET_W - (POT_X + POT_W), h: 96 }
                const plateBox = { x: DEBT_X, y: DEBT_Y, w: DEBT_W, h: DEBT_H }
                const seesawBox = { x: SEESAW_CX - SEESAW_HALF - 20, y: SEESAW_CY - 58, w: (SEESAW_HALF + 20) * 2, h: 150 }
                const MAPS: Record<StoveMode, Record<number, { x: number; y: number; w: number; h: number }>> = {
                  inflation: { 1: dialBox, 2: potBox, 3: potBox, 4: wheelBox, 5: expBox },
                  deflation: { 1: dialBox, 2: potBox, 3: potBox, 4: plateBox, 5: wheelBox },
                  stagflation: { 1: pipeBox, 2: pipeBox, 3: potBox, 4: wheelBox, 5: seesawBox },
                }
                const box = MAPS[mode][phase]
                if (!box) return null
                return (
                  <rect
                    key={`hl-${phase}`}
                    x={box.x - 4}
                    y={box.y - 4}
                    width={box.w + 8}
                    height={box.h + 8}
                    rx={12}
                    fill="none"
                    stroke={BLUE}
                    strokeWidth={1.5}
                    opacity={0.7}
                  />
                )
              })()}

              {/* ---- 一年六步时间轴 ---- */}
              <text x={INFO_X} y={TIMELINE_Y - 32} fill={INK.text2} fontSize={11} fontWeight={700} letterSpacing="1">
                {cfg.axisTitle}
              </text>
              <text x={WHEEL_CX + WHEEL_R + 34} y={TIMELINE_Y - 32} fill={INK.text3} fontSize={9.5}>
                {cfg.axisHint}
              </text>
              <line x1={70} x2={VW - 70} y1={TIMELINE_Y} y2={TIMELINE_Y} stroke={INK.border2} strokeWidth={1.5} />
              {PHASES.map((ph, i) => {
                const x = 70 + (i * (VW - 140)) / (PHASES.length - 1)
                const active = i === phase
                const done = i < phase
                const jump = () => {
                  e.jumpTo(i)
                  s.playing = false
                  force()
                }
                return (
                  <g
                    key={ph.key}
                    className="sf-step"
                    role="button"
                    tabIndex={0}
                    aria-label={`跳到第 ${i + 1} 步：${ph.label}（并暂停）`}
                    onClick={jump}
                    onKeyDown={(ev) => {
                      if (ev.key === 'Enter' || ev.key === ' ') {
                        ev.preventDefault()
                        jump()
                      }
                    }}
                  >
                    <title>{`跳到「${ph.label}」并暂停`}</title>
                    <circle cx={x} cy={TIMELINE_Y + 12} r={34} fill="transparent" />
                    {active && <circle cx={x} cy={TIMELINE_Y} r={15} fill="none" stroke={UP} strokeWidth={1} opacity={0.5} />}
                    <circle
                      className="sf-step-dot"
                      cx={x}
                      cy={TIMELINE_Y}
                      r={8}
                      fill={active ? UP : done ? 'rgba(95,165,255,.6)' : '#0a0f18'}
                      stroke={active ? '#ffb3b3' : done ? BLUE : INK.border2}
                      strokeWidth={1.5}
                    />
                    <text
                      className="sf-step-name"
                      x={x}
                      y={TIMELINE_Y + 27}
                      textAnchor="middle"
                      fill={active ? UP : done ? INK.text : INK.text3}
                      fontSize={11}
                      fontWeight={active ? 800 : 700}
                    >
                      {i + 1} {ph.label}
                    </text>
                    <text x={x} y={TIMELINE_Y + 42} textAnchor="middle" fill={active ? INK.text2 : INK.text3} fontSize={9.5}>
                      {ph.note}
                    </text>
                  </g>
                )
              })}
            </svg>
          </div>

          {/* 公式条 */}
          <div
            className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3 py-1.5"
            style={{ borderColor: INK.border, background: 'rgba(8,12,20,.6)', fontSize: F(11) }}
          >
            {cfg.formula}
            <span className="flex-1" />
          </div>

          {/* 图例 */}
          <div
            className="flex flex-wrap items-center gap-x-4 gap-y-0.5 rounded-lg border px-3 py-1.5"
            style={{ borderColor: INK.border, background: 'rgba(8,12,20,.6)', color: INK.text3, fontSize: F(10) }}
          >
            <span>
              <span style={{ color: '#ffb98a' }}>■</span> 火苗 = 钱与需求（火候）
            </span>
            <span>
              <span style={{ color: SOUP_HI }}>■</span> 汤 = 商品供给（料位 · 泡泡=物价）
            </span>
            <span>
              <span style={{ color: UP }}>■</span> 红涨 <span style={{ color: DOWN }}>■</span> 绿跌
            </span>
            <span>
              <span style={{ color: '#4fd1c5' }}>↻</span> 螺旋轮 = 工资-物价预期
            </span>
            {cfg.legendExtra}
          </div>
        </div>

        {/* 右侧控制台 */}
        <GlassPanel
          className={`flex shrink-0 flex-col p-2.5 ${present ? 'min-h-0 gap-4 self-start overflow-y-auto xl:w-[330px]' : 'gap-2.5 lg:w-[300px]'}`}
        >
          {cfg.sliders.map((sl, i) => (
            <SliderRow
              key={sl.label}
              label={sl.label}
              value={s[`s${i + 1}` as 's1' | 's2' | 's3' | 's4']}
              min={0}
              max={100}
              onChange={(v) => setField(`s${i + 1}` as 's1' | 's2' | 's3' | 's4', v)}
              valueText={sl.value(s[`s${i + 1}` as 's1' | 's2' | 's3' | 's4'])}
              hint={sl.hint}
            />
          ))}
          <div className="rounded-lg border px-2.5 py-2 leading-relaxed" style={{ borderColor: INK.border, color: INK.text3, fontSize: 10 }}>
            {cfg.panelNote}
          </div>
        </GlassPanel>
      </div>
    </section>
  )
}
