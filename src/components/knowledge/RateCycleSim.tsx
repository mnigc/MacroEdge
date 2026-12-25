import { useCallback, useEffect, useId, useReducer, useRef, useState } from 'react'
import {
  BLUE,
  DOWN,
  INK,
  STAGE_BG,
  TEAL,
  UP,
  VIOLET,
  Chip,
  GlassPanel,
  HALO,
  SliderRow,
  Sparkline,
  SpeedChip,
  Tank,
  fmtNum,
} from './sim-primitives'

/* =============================================================================
 * 加息逻辑 / 降息逻辑 · 利率周期水流模拟器（rate-hike / rate-cut 两个 topic 共用，
 * 交互与股票涨跌逻辑、股票分红机制同一套：情景预设 + 时间轴六步 + 右侧控制台 + 演示模式）
 *
 * 画面结构（一张 SVG 讲完利率的三条主传导链，泛化央行口径，不绑定任何具体央行）：
 *   ①中央银行（政策利率牌 + 阀门，终点利率写在牌上）
 *   ②资金搬家：存款·货基·短债池 ⇄ 股票池之间的搬家管——方向由利差决定
 *       利差 = 股票预期回报（股息率 + 盈利增速）− 无风险收益（存款利率，滞后重定价）
 *   ③股票定价 = 基本面 × 估值 × 资金面：
 *       基本面 = EPS（企业池水位），被融资链（贷款利率 × 负债率 × 信贷敏感度）拖累 / 修复
 *       估值   = PE ∝ 1 ÷（政策利率 + 风险溢价），久期越长（成长股权重越高）对折现率越敏感
 *       资金面 = 搬家造成的短期溢价，围绕基本面×估值均值回归（钱是暂时的，定价是地心引力）
 *   两条虚线链：青 = 估值链（折现率 → PE），紫 = 融资链（贷款利率 → 利润）——虚线传价、实管流钱
 *   底部时间轴 = 一轮利率周期的六步（每步都能点，跳过去并暂停）
 *
 * 加息 / 降息物理完全镜像：引擎一套，方向用 dir = ±1 翻转；两页只差文案、预设和滑杆语义，
 * 全部收在下面的 HIKE_CFG / CUT_CFG 里——改文案去配置里改，别在引擎里加 mode 判断。
 *
 * 模型（示意量级，不是真实数据）：
 *   PE = durFactor × 100 ÷（初始折现率）×（初始折现率 ÷ 当前折现率）^ 弹性
 *       弹性 = 0.4 + 久期×1.2 —— 对齐"利率上行 100bp，成长股估值折损 10-20%"的量级
 *   增速 = 趋势增速 − 利息冲击（Δ贷款利率 × 负债率 × 信贷敏感度）− 需求冲击（利率超出中性 × 需求防御）
 *       降息侧：+ 减负 + 刺激 − 起因拖累（随信贷修复 heal 逐轮消退——信贷敏感度低 = 流动性陷阱，拖累不消退）
 *   搬家流 ∝ 利差 − 风险溢价（股票回报跑赢存款太多才吸钱，跑输就搬家）
 * ============================================================================= */

type RateMode = 'hike' | 'cut'

/* ---------- 模型常数 ---------- */
const NEUTRAL = 2.5
const PREMIUM = 4.0
const LOAN_ADDON = 1.2
const DEPOSIT_LAG = 0.15
const INIT_R = 3.0
const INIT_EPS = 2.0
/** 一轮推演的轮数。模型是示意量级：利率推到极值后利润/估值会失真，跑满 8 轮（两年）就停 */
const MAX_ROUNDS = 8

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const pct = (v: number, d = 1) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(d)}%`

/** 滑杆 0..100 → 模型参数 */
const debtOf = (v: number) => 0.25 + (0.55 * v) / 100
/** 组合久期：0 = 纯高股息（股息率 5% · 增速 2%），100 = 纯成长（股息率 1.5% · 增速 8%） */
const divOf = (dur: number) => 0.05 - (0.035 * dur) / 100
const gTrendOf = (dur: number) => 0.02 + (0.06 * dur) / 100
const durFactorOf = (dur: number) => 0.6 + (1.2 * dur) / 100
/** 估值对折现率的弹性指数：久期越长越敏感（弹性 0.52 / 1.0 / 1.48 @ 久期 10/50/90） */
const elastOf = (dur: number) => 0.4 + (1.2 * dur) / 100
/** PE：基准（初始利率下）= durFactor × 100/(INIT_R+PREMIUM)，折现率偏离按弹性指数缩放。
 *  prem 允许偏离默认风险溢价：降息侧衰退恐慌会把它顶高（越降越弱时估值扩张被恐惧吃掉） */
const peOf = (dur: number, r: number, prem: number = PREMIUM) => {
  const disc0 = INIT_R + PREMIUM
  return clamp(durFactorOf(dur) * (100 / disc0) * Math.pow(disc0 / (r + prem), elastOf(dur)), 4, 60)
}
const PE_INIT = peOf(50, INIT_R)
/** 风险溢价（纯函数）：降息侧随起因抬升（衰退恐慌），加息侧恒定 */
const premiumOf = (mode: RateMode, cause: number) => (mode === 'cut' ? PREMIUM + (cause / 100) * 3 : PREMIUM)
/** 政策利率 → 长端折现率的传导（纯函数）：加息传满；降息按信贷敏感度打折——信贷不通，降息传不到折现率 */
const rEffCalc = (mode: RateMode, credit: number, r: number) =>
  mode === 'hike' ? r : INIT_R + (0.3 + 0.7 * creditOf(credit)) * (r - INIT_R)
/** 需求防御系数：股息越高（成熟必需类生意）对需求收缩越钝感（高股息 0.35，纯成长 1.0） */
const defFactor = (dur: number) => 1 - ((divOf(dur) - 0.015) / 0.035) * 0.65
/** 单次幅度归整到 5bp 的整数倍：议息幅度都是整基点，利率不会走出 3.76 这类脏数字 */
const stepPctOf = (mode: RateMode, v: number) => {
  const raw = (mode === 'hike' ? 0.45 : 0.35) * (v / 100)
  return Math.round(raw * 20) / 20
}
const targetOf = (mode: RateMode, v: number) =>
  mode === 'hike' ? INIT_R + 0.5 + (3.0 * v) / 100 : Math.max(0.5, INIT_R - 0.25 - (1.75 * v) / 100)
const creditOf = (v: number) => v / 100
const creditLabel = (v: number) => (v < 34 ? '弱' : v <= 66 ? '中' : '强')

/* ---------- 一轮的六步（两页文案不同，节奏相同：2/2/2/3/2/3 = 14 拍） ---------- */
const PHASES_HIKE = [
  { key: 'overheat', label: '经济过热', note: '通胀高于目标', ticks: 2 },
  { key: 'decide', label: '央行宣布加息', note: '政策利率上调', ticks: 2 },
  { key: 'riskfree', label: '无风险收益上行', note: '存款·货基·短债', ticks: 2 },
  { key: 'rotate', label: '资金搬家', note: '股市被抽水', ticks: 3 },
  { key: 'funding', label: '融资成本上升', note: '贷款重定价', ticks: 2 },
  { key: 'reprice', label: '利润与估值重定价', note: 'EPS·PE 落地', ticks: 3 },
] as const

const PHASES_CUT = [
  { key: 'weak', label: '经济走弱', note: '融资需求低迷', ticks: 2 },
  { key: 'decide', label: '央行宣布降息', note: '政策利率下调', ticks: 2 },
  { key: 'riskfree', label: '存款收益下行', note: '现金不香了', ticks: 2 },
  { key: 'rotate', label: '资金回流', note: '风险资产吸水', ticks: 3 },
  { key: 'funding', label: '融资成本下降', note: '信贷慢慢修复', ticks: 2 },
  { key: 'reprice', label: '估值扩张·利润落地', note: 'PE·EPS 兑现', ticks: 3 },
] as const

/** 自动播放速度：每拍多长。默认慢——自动走得太快时根本来不及操作（分红页的教训） */
const SPEEDS = [
  { label: '慢', ms: 1200 },
  { label: '中', ms: 600 },
  { label: '快', ms: 300 },
]

/* ---------- 两页的差异化配置 ---------- */

interface RateState {
  /** 起因强度 0..100：hike = 通胀压力（决定终点利率上限），cut = 稳增长压力（决定终点下限） */
  cause: number
  /** 单次幅度 0..100：hike 0..45bp，cut 0..35bp */
  step: number
  /** 企业负债率 0..100 → 25%..80% */
  debt: number
  /** 组合久期 0..100：0 高股息 ⇄ 100 纯成长 */
  dur: number
  /** 信贷敏感度 0..100：cut 侧过低 = 流动性陷阱 */
  credit: number
  playing: boolean
  activePreset: string | null
  done: boolean
}

interface Preset {
  label: string
  cause: number
  step: number
  debt: number
  dur: number
  credit: number
}

const preset = (label: string, cause: number, step: number, debt: number, dur: number, credit: number): Preset => ({
  label,
  cause,
  step,
  debt,
  dur,
  credit,
})

const HIKE_CFG = {
  dir: 1,
  phases: PHASES_HIKE,
  axisTitle: '加息周期 · 一轮走一遍',
  axisHint: '通胀被压回目标、利率不再上行，紧缩就到了头',
  cornerDone: '八轮推演完成',
  /** 画布区域标题 */
  t1: '① 中央银行 · 抬高钱的价格',
  t2: '② 资金搬家 · 无风险 ⇄ 风险',
  t3: '③ 股票定价 · 基本面 × 估值',
  /** 起因卡 */
  causeName: '通胀',
  causeUnit: '%',
  causeBar: '目标 2.5%',
  causeNote: '物价对比目标，决定还加不加',
  causeHot: (v: number) => v > 2.5,
  /** 央行牌 */
  targetLabel: '本轮终点利率',
  /** KPI 估值卡下方的提示行 */
  peNote: '久期越长，对折现率越敏感',
  /** 银行卡注解 */
  bankNote: '存款重定价滞后于贷款 → 息差先走阔',
  /** 企业池状态注解（增速分项）。第三参占位：hike 只有两项，与 cut 保持同一签名供 union 调用 */
  profitNote: (fin: number, dem: number, _slump: number) => `利息 −${(fin * 100).toFixed(1)}pp · 需求 −${(dem * 100).toFixed(1)}pp`,
  /** 滑杆 */
  sliders: {
    cause: {
      label: '通胀压力（起因）',
      hint: '央行看到物价涨得太快才会出手：压力越大，这轮加息的终点利率越高。',
      value: (v: number) => `终点利率 ${targetOf('hike', v).toFixed(2)}%`,
    },
    step: {
      label: '单次幅度',
      hint: '每轮议息的调整幅度（100bp = 1%）。幅度大收敛快，但金融市场疼得也快。',
      value: (v: number) => `每次 +${Math.round(stepPctOf('hike', v) * 100)}bp`,
    },
    debt: {
      label: '企业负债率',
      hint: '贷款利率上行时，负债越重的企业利息负担越重，利润被吃掉得越多。',
      value: (v: number) => `${Math.round(debtOf(v) * 100)}%`,
    },
    dur: {
      label: '组合久期 · 高股息 ⇄ 成长',
      hint: '久期越长对折现率越敏感：加息期成长股估值先挨打；高股息久期短、靠票息，跌得浅。',
      value: (v: number) => (v < 30 ? `高股息 · 股息 ${(divOf(v) * 100).toFixed(1)}%` : v > 70 ? `成长 · 增速 ${(gTrendOf(v) * 100).toFixed(1)}%` : `均衡 · 股息 ${(divOf(v) * 100).toFixed(1)}%`),
    },
    credit: {
      label: '信贷敏感度',
      hint: '企业投资对融资成本的反应速度：越敏感，紧缩传导越快，利润承压来得越早。',
      value: creditLabel,
    },
  },
  /** 侧栏收尾注解 */
  panelNote: '利率变化会经由融资成本、无风险收益和折现率影响经济与估值；影响方向和大小取决于市场预期、期限结构、企业负债与盈利。',
  presets: {
    mild: preset('温和加息', 40, 56, 45, 50, 50),
    aggressive: preset('激进加息', 85, 100, 55, 50, 60),
    crush: preset('杀估值成长', 85, 100, 35, 90, 45),
    defense: preset('高股息防御', 85, 100, 30, 10, 45),
    soft: preset('软着陆', 45, 33, 35, 50, 75),
    hard: preset('紧过头硬着陆', 95, 100, 70, 50, 85),
  },
  defaultPreset: 'mild',
} as const

const CUT_CFG = {
  dir: -1,
  phases: PHASES_CUT,
  axisTitle: '降息周期 · 一轮走一遍',
  axisHint: '信贷放量、景气回到荣枯线上，宽松才算修成正果',
  cornerDone: '八轮推演完成',
  t1: '① 中央银行 · 压低钱的价格',
  t2: '② 资金回流 · 无风险 ⇄ 风险',
  t3: '③ 股票定价 · 基本面 × 估值',
  causeName: '景气指数',
  causeUnit: '',
  causeBar: '荣枯线 50',
  causeNote: '景气对比荣枯线，决定还降不降',
  causeHot: (v: number) => v < 50,
  targetLabel: '本轮终点利率',
  peNote: '信贷不通，降息传不到折现率',
  bankNote: '贷款重定价快于存款 → 息差先收窄',
  profitNote: (relief: number, boost: number, slump: number) =>
    `减负 +${(relief * 100).toFixed(1)}pp · 刺激 +${(boost * 100).toFixed(1)}pp · 拖累 −${(slump * 100).toFixed(1)}pp`,
  sliders: {
    cause: {
      label: '稳增长压力（起因）',
      hint: '经济越弱央行越要降：压力越大，这轮降息的终点利率越低。',
      value: (v: number) => `终点利率 ${targetOf('cut', v).toFixed(2)}%`,
    },
    step: {
      label: '单次幅度',
      hint: '每轮议息的降幅。降得急，估值扩张来得快；但市场会怀疑央行看到了更坏的数据。',
      value: (v: number) => `每次 −${Math.round(stepPctOf('cut', v) * 100)}bp`,
    },
    debt: {
      label: '企业负债率',
      hint: '降息减轻利息负担：负债越重的企业，财务费用省得越多，利润修复弹性越大。',
      value: (v: number) => `${Math.round(debtOf(v) * 100)}%`,
    },
    dur: {
      label: '组合久期 · 高股息 ⇄ 成长',
      hint: '久期越长估值扩张越猛：降息初段成长股弹性最大；高股息的票息吸引力相对下降。',
      value: (v: number) => (v < 30 ? `高股息 · 股息 ${(divOf(v) * 100).toFixed(1)}%` : v > 70 ? `成长 · 增速 ${(gTrendOf(v) * 100).toFixed(1)}%` : `均衡 · 股息 ${(divOf(v) * 100).toFixed(1)}%`),
    },
    credit: {
      label: '信贷敏感度',
      hint: '企业和居民肯不肯借钱：敏感度低就是流动性陷阱——水放出去了，实体经济接不住。',
      value: creditLabel,
    },
  },
  panelNote: '降息能降低部分融资成本和无风险收益，但如果借款需求、银行放贷意愿或企业预期偏弱，信贷与投资未必随之增加。',
  presets: {
    mild: preset('温和降息', 40, 43, 45, 50, 60),
    flood: preset('大水漫灌', 90, 86, 55, 70, 85),
    repair: preset('成长估值修复', 60, 57, 40, 90, 60),
    trap: preset('流动性陷阱', 85, 57, 50, 60, 5),
    slump: preset('越降越弱', 95, 71, 50, 50, 8),
    rotate: preset('高股息让位', 60, 57, 45, 10, 60),
  },
  defaultPreset: 'mild',
} as const

const CFGS = { hike: HIKE_CFG, cut: CUT_CFG } as const

/* ---------- 引擎 ---------- */

function createEngine(mode: RateMode) {
  const cfg = CFGS[mode]
  const dir = cfg.dir
  const d0 = cfg.presets[cfg.defaultPreset]

  const state: RateState = {
    cause: d0.cause,
    step: d0.step,
    debt: d0.debt,
    dur: d0.dur,
    credit: d0.credit,
    playing: true,
    activePreset: null,
    done: false,
  }

  const book = {
    r: INIT_R,
    /** 存款/无风险收益率：滞后重定价（息差故事的来源） */
    rFree: INIT_R - DEPOSIT_LAG,
    rLoan: INIT_R + LOAN_ADDON,
    eps: INIT_EPS,
    /** 累计净搬家（正 = 流向股市）；水位与资金面溢价都从它派生 */
    cumFlow: 0,
    flowPrem: 0,
  }
  /** 降息侧起因拖累的修复进度：heal += 信贷敏感度 × 0.28 每轮，敏感度低永远修不好 = 流动性陷阱 */
  let heal = 0
  const clock = { round: 1, phase: 0, tick: 0 }
  /** 本轮的方案（年初算好）：move = 本次调多少 bp；gEff 拆成可展示的分项 */
  const plan = {
    target: INIT_R,
    rNew: INIT_R,
    move: 0,
    pe: PE_INIT,
    gEff: 0,
    epsNew: INIT_EPS,
    fin: 0,
    dem: 0,
    relief: 0,
    boost: 0,
    slump: 0,
    infl: 4.2,
    pmi: 45,
  }
  /** 本轮实际发生的搬家量 */
  const flow = { amt: 0 }
  /** 轮初快照（央行动手之前）。六步的每一步都有后果——调利率、重定价、搬家、利润落地——
   *  所以跳步骤和改参数都靠"从轮初重放一遍"，随时回到本轮任何一步，调参数处处生效 */
  const roundStart = { r: INIT_R, rFree: INIT_R - DEPOSIT_LAG, rLoan: INIT_R + LOAN_ADDON, eps: INIT_EPS, cumFlow: 0, flowPrem: 0 }
  /** 推演起点的股价基准（"较初始"用它）：按当前情景的久期和溢价播种——
   *  换情景重放时起点必须和 EPS × PE 对得上，否则较初始的百分比是错的 */
  let price0 = INIT_EPS * peOf(state.dur, INIT_R, premiumOf(mode, state.cause))
  const rHist: number[] = [INIT_R]
  const priceHist: number[] = [price0]
  const peHist: number[] = [peOf(state.dur, INIT_R, premiumOf(mode, state.cause))]
  const cumHist: number[] = [0]

  /** 有效风险溢价与传导系数：见模块级 premiumOf / rEffCalc 的注释 */
  const premiumNow = () => premiumOf(mode, state.cause)
  const rEffOf = (r: number) => rEffCalc(mode, state.credit, r)

  /** 增速 = 趋势 − 利息冲击 − 需求冲击（加息） / 趋势 − 起因拖累 + 减负 + 刺激（降息）。
   *  所有分项都是增速的分数（0.02 = 2pp）——系数的量级就是在这里定的，动之前先手算一轮 mild 情景 */
  const gEffParts = (r: number) => {
    const credit = creditOf(state.credit)
    const loan = r + LOAN_ADDON
    const loan0 = INIT_R + LOAN_ADDON
    if (mode === 'hike') {
      const fin = Math.max(0, loan - loan0) * debtOf(state.debt) * (0.25 + 0.75 * credit) * 0.04
      const dem = Math.max(0, r - NEUTRAL) * 1.5 * (0.3 + 0.7 * credit) * defFactor(state.dur) * 0.01
      return { g: gTrendOf(state.dur) - fin - dem, fin, dem, relief: 0, boost: 0, slump: 0 }
    }
    const relief = Math.max(0, loan0 - loan) * debtOf(state.debt) * credit * 0.04
    const boost = Math.max(0, NEUTRAL - r) * 1.2 * (0.2 + 0.8 * credit) * 0.01
    const slump = (state.cause / 100) * 0.065 * (1 - heal)
    return { g: gTrendOf(state.dur) - slump + relief + boost, fin: 0, dem: 0, relief, boost, slump }
  }

  /** 按当前参数算本轮方案：央行向终点利率推进一步，之后的每一步都按新利率重估 */
  const makePlan = () => {
    plan.target = targetOf(mode, state.cause)
    const dist = (plan.target - book.r) * dir
    const movePct = dist > 1e-9 ? Math.min(dist, stepPctOf(mode, state.step)) : 0
    plan.rNew = Math.round((book.r + dir * movePct) * 400) / 400
    plan.move = Math.round((plan.rNew - book.r) * 100)
    plan.pe = peOf(state.dur, rEffOf(plan.rNew), premiumNow())
    const parts = gEffParts(plan.rNew)
    plan.gEff = parts.g
    plan.fin = parts.fin
    plan.dem = parts.dem
    plan.relief = parts.relief
    plan.boost = parts.boost
    plan.slump = parts.slump
    plan.epsNew = book.eps * (1 + plan.gEff)
    plan.infl = clamp(3.6 + (state.cause * 3) / 100 - Math.max(0, plan.rNew - NEUTRAL) * 1.15, 0.8, 8.5)
    plan.pmi = clamp(50 - state.cause * 0.12 + heal * 14, 36, 56)
  }

  const startRound = () => {
    flow.amt = 0
    makePlan()
    Object.assign(roundStart, { r: book.r, rFree: book.rFree, rLoan: book.rLoan, eps: book.eps, cumFlow: book.cumFlow, flowPrem: book.flowPrem })
  }

  const rollRound = () => {
    if (mode === 'cut') heal = clamp(heal + creditOf(state.credit) * 0.28, 0, 1)
    clock.round += 1
    clock.phase = 0
    clock.tick = 0
    startRound()
  }

  /** 一步的后果：定价与利润都按"重定价"落地——存款慢（息差故事的来源）、贷款快 */
  const enterPhase = (p: number) => {
    clock.tick = 0
    if (p === 1) {
      book.r = plan.rNew
    } else if (p === 2) {
      book.rFree += (book.r - DEPOSIT_LAG - book.rFree) * 0.35
    } else if (p === 4) {
      book.rLoan += (book.r + LOAN_ADDON - book.rLoan) * 0.6
    } else if (p === 5) {
      book.eps = plan.epsNew
    }
  }

  /** 资金搬家（搬家那一拍的每一拍都在流）：股票预期回报（分数）×100 换成百分数后，
   *  再和无风险收益 + 风险溢价（都是百分数口径）相减——跑赢存款超出风险溢价才吸钱 */
  const applyFlow = () => {
    const excessPct = (divOf(state.dur) + plan.gEff) * 100 - (book.rFree + premiumNow())
    const f = clamp(excessPct * 0.1, -1.1, 1.1)
    flow.amt += f
    book.cumFlow += f
    book.flowPrem = clamp(book.flowPrem + f * 0.02, -0.22, 0.32)
  }

  /** 把本轮从轮初重放到第 target 步，停在该步的第 tick 拍。改参数、点时间轴都走这里 */
  const gotoPhase = (target: number, tick: number) => {
    const t = clamp(Math.round(target), 0, cfg.phases.length - 1)
    Object.assign(book, roundStart)
    flow.amt = 0
    clock.phase = 0
    clock.tick = 0
    makePlan()
    for (let p = 1; p <= t; p++) {
      clock.phase = p
      enterPhase(p)
    }
    clock.phase = t
    clock.tick = clamp(tick, 0, cfg.phases[t].ticks)
  }

  /** 改参数后立刻生效：本轮原地重放，仍停在当前步骤的第几拍 */
  const replan = () => gotoPhase(clock.phase, clock.tick)

  /** 点时间轴：跳到本轮某一步的开头。暂停与否由界面决定 */
  const jumpTo = (phase: number) => {
    state.done = false
    gotoPhase(phase, 0)
  }

  const tick = () => {
    if (state.done) return
    clock.tick += 1
    if (clock.tick >= cfg.phases[clock.phase].ticks) {
      if (clock.phase === cfg.phases.length - 1) {
        /* 八轮跑满：停在最后一轮的年末读数上，不再进入下一轮 */
        if (clock.round >= MAX_ROUNDS) {
          state.done = true
          state.playing = false
          record()
          return
        }
        rollRound()
      } else {
        clock.phase += 1
        enterPhase(clock.phase)
      }
    }
    if (clock.phase === 3) applyFlow()
    /* 资金面溢价逐拍衰减：搬家是暂时的，基本面 × 估值才是地心引力 */
    book.flowPrem *= 0.97
    record()
  }

  /** 当前展示用股价：EPS 在"融资成本"那一步内线性过渡，估值紧跟政策利率，资金面溢价乘在外面 */
  const priceNow = () => {
    const t = clamp(clock.tick / cfg.phases[clock.phase].ticks, 0, 1)
    const epsNow = clock.phase < 4 ? roundStart.eps : clock.phase === 4 ? lerp(roundStart.eps, plan.epsNew, t) : plan.epsNew
    return epsNow * peOf(state.dur, rEffOf(book.r), premiumNow()) * (1 + book.flowPrem)
  }

  const stockLevel = () => clamp(0.5 + book.cumFlow * 0.028, 0.06, 0.92)
  const depositLevel = () => clamp(0.5 - book.cumFlow * 0.028, 0.06, 0.92)

  /** 往四条走势线里记一拍 */
  const record = () => {
    const p = priceNow()
    const pe = peOf(state.dur, rEffOf(book.r), premiumNow())
    for (const [h, v] of [
      [rHist, book.r],
      [priceHist, p],
      [peHist, pe],
      [cumHist, book.cumFlow],
    ] as [number[], number][]) {
      h.push(v)
      if (h.length > 60) h.shift()
    }
  }

  /** 账本、时钟、走势线回到第 1 轮轮初（不动参数）。起点基准价按当前参数重新播种 */
  const restore = () => {
    book.r = INIT_R
    book.rFree = INIT_R - DEPOSIT_LAG
    book.rLoan = INIT_R + LOAN_ADDON
    book.eps = INIT_EPS
    book.cumFlow = 0
    book.flowPrem = 0
    heal = 0
    clock.round = 1
    clock.phase = 0
    clock.tick = 0
    price0 = INIT_EPS * peOf(state.dur, INIT_R, premiumOf(mode, state.cause))
    for (const [h, v] of [
      [rHist, INIT_R],
      [priceHist, price0],
      [peHist, peOf(state.dur, INIT_R, premiumOf(mode, state.cause))],
      [cumHist, 0],
    ] as [number[], number][]) {
      h.length = 0
      h.push(v)
    }
  }

  const reset = () => {
    /* 先恢复默认参数再 restore：起点基准价（price0）要按重置后的参数播种 */
    const d = cfg.presets[cfg.defaultPreset]
    state.cause = d.cause
    state.step = d.step
    state.debt = d.debt
    state.dur = d.dur
    state.credit = d.credit
    state.activePreset = null
    state.done = false
    restore()
    startRound()
  }

  /** 保留当前参数和情景，从第 1 轮重新推演并继续播放：跑满后的"再放一遍" */
  const restart = () => {
    restore()
    state.done = false
    state.playing = true
    startRound()
  }

  const applyPreset = (key: string) => {
    const p = (cfg.presets as Record<string, Preset>)[key]
    if (!p) return
    state.cause = p.cause
    state.step = p.step
    state.debt = p.debt
    state.dur = p.dur
    state.credit = p.credit
    state.activePreset = key
    state.playing = true
    /* 换情景要马上看到：已跑满的从头再放；否则本轮原地重放，新情景在当前这一步立刻生效 */
    if (state.done) restart()
    else gotoPhase(clock.phase, clock.tick)
  }

  startRound()

  return {
    mode,
    cfg,
    state,
    book,
    clock,
    plan,
    flow,
    rHist,
    priceHist,
    peHist,
    cumHist,
    tick,
    replan,
    jumpTo,
    reset,
    restart,
    applyPreset,
    priceNow,
    stockLevel,
    depositLevel,
    premiumNow,
    rEffNow: () => rEffOf(book.r),
    getPrice0: () => price0,
    clearPreset: () => {
      state.activePreset = null
    },
  }
}

type Engine = ReturnType<typeof createEngine>

/* ---------- 画布几何 ---------- */
/* 与另外两台模拟器同一套纵向规则：标题贴顶、池子底边固定、演示模式画面正好填满画布框 */

const VW = 1240
const VH = 600
const TITLE_Y = 24
const TANK_Y = 42
const TANK_H = 348

const INFO_X = 16
const INFO_W = 160
/* 央行牌 + 两张读数卡，三块正好铺到水箱底边附近（42+118+96×2+间距） */
const PLATE_H = 118
const INFO_H = 96
/* 左列 = 央行牌下面的两张卡；右列 = 三张卡铺满整列（与分红页同一节奏） */
const LEFT_YS = [160, 278]
const RIGHT_YS = [42, 160, 278]
/* SIDE_X：右列三张读数卡 */
const SIDE_X = VW - INFO_X - INFO_W

const DEP_X = 260
const DEP_W = 150
const STK_X = 560
const STK_W = 190
const ENT_X = 860
const ENT_W = 150
/* 搬家管（存款 ⇄ 股票）与基本面管（企业 → 股票）的纵向位置 */
const MOVE_Y = 210
const FUND_Y = 120
/* 两条虚线链的池下绕行横段：青 = 估值链（上），紫 = 融资链（下） */
const EST_Y = 415
const FIN_Y = 443
const TIMELINE_Y = 532

/* ---------- 主组件 ---------- */

export interface RateCycleSimProps {
  mode: RateMode
  /** 演示模式：页面层把宿主钉满视口，这里负责放大字号 */
  present?: boolean
  onTogglePresent?: () => void
}

export function RateCycleSim({ mode, present = false, onTogglePresent }: RateCycleSimProps) {
  const engineRef = useRef<Engine | null>(null)
  if (!engineRef.current) engineRef.current = createEngine(mode)
  const e = engineRef.current
  const [, force] = useReducer((x: number) => x + 1, 0)
  const uid = useId().replace(/:/g, '')
  /* 播放速度是界面偏好，不属于引擎：换情景、重置都保留。默认慢 */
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

  const price = e.priceNow()
  const premNow = e.premiumNow()
  const rEff = e.rEffNow()
  const pe = peOf(s.dur, rEff, premNow)
  const disc = rEff + premNow
  const rLoan = b.rLoan
  const spreadPp = rLoan - b.rFree
  /** 股票预期回报（分数）：股息率 + 本轮盈利增速。和百分数口径的 rFree 比较时 ×100 */
  const er = divOf(s.dur) + p.gEff
  const excessPct = er * 100 - (b.rFree + premNow)
  /* 搬家管当前流速（每拍），粗细和方向都从它来；和引擎 applyFlow 同一公式 */
  const flowRate = clamp(excessPct * 0.1, -1.1, 1.1)
  const toStocks = excessPct >= 0
  const bpText = p.move > 0 ? `+${p.move}bp` : p.move < 0 ? `${p.move}bp` : '按兵不动'
  const price0 = e.getPrice0()
  const priceChg = (price / price0 - 1) * 100
  const prevPrice = e.priceHist.length > 1 ? e.priceHist[e.priceHist.length - 2] : price
  const priceColor = price > prevPrice + 0.01 ? UP : price < prevPrice - 0.01 ? DOWN : INK.text2
  const cumYi = Math.round(b.cumFlow * 50)
  const flowYi = Math.round(e.flow.amt * 50)
  const causeVal = mode === 'hike' ? p.infl : p.pmi
  const causeHot = cfg.causeHot(causeVal)
  /* 股票池资金面读数：资金面溢价只在 |prem| > 2% 时点名，中性就不占地方 */
  const premPct = b.flowPrem * 100
  const hasPrem = Math.abs(premPct) > 2
  /* 企业池状态文字 */
  const profitState = p.gEff > 0.02 ? '利润扩张中' : p.gEff < -0.005 ? '利润收缩' : '利润平稳'
  const profitColor = p.gEff > 0.02 ? UP : p.gEff < -0.005 ? DOWN : INK.text2
  /* 池内读数挂哪边：水位低时池底那行字会压在波带上，改挂到标题下面（与分红页同一规则） */
  const readY = (level: number) => (level < 0.3 ? TANK_Y + 66 : TANK_Y + TANK_H - 20)
  const depLevel = e.depositLevel()
  const stkLevel = e.stockLevel()
  /* 企业池水位 = 累计利润（EPS 相对初始的比例）：增速是当拍的，水位看的是几年攒下来的家底 */
  const entLevel = clamp(0.5 + (b.eps / INIT_EPS - 1) * 1.4, 0.1, 0.9)
  const depY = readY(depLevel)
  const stkY = readY(stkLevel)
  const entY = readY(entLevel)

  const setField = useCallback(
    <K extends keyof RateState>(k: K, v: RateState[K]) => {
      e.state[k] = v
      e.clearPreset()
      /* 已跑满：新参数只在重新推演时才有意义，保留参数从头再放 */
      if (e.state.done) e.restart()
      else e.replan()
      force()
    },
    [e],
  )

  /* 读数卡：标题 / 大字 / 两行注解。x 由调用方给（左列 INFO_X / 右列 SIDE_X） */
  const infoCard = (c: { x: number; y: number; k: string; v: string; s1: string; s2: string; vColor?: string }) => (
    <g key={`${c.x}-${c.y}-${c.k}`}>
      <rect x={c.x} y={c.y} width={INFO_W} height={INFO_H} rx={9} fill="rgba(15,21,33,.72)" stroke={INK.border2} strokeWidth={1.2} />
      <text x={c.x + 10} y={c.y + 22} fill={INK.text3} fontSize={10}>
        {c.k}
      </text>
      <text x={c.x + 10} y={c.y + 52} fill={c.vColor ?? INK.text} fontSize={15} fontWeight={700} className="num">
        {c.v}
      </text>
      <text x={c.x + 10} y={c.y + 72} fill={INK.text2} fontSize={9.5}>
        {c.s1}
      </text>
      <text x={c.x + 10} y={c.y + 86} fill={INK.text3} fontSize={9.5}>
        {c.s2}
      </text>
    </g>
  )

  return (
    <section
      className={`sf-stage relative flex flex-col overflow-hidden rounded-xl border ${present ? 'h-full' : ''}`}
      style={{ background: STAGE_BG, borderColor: INK.border }}
      aria-label={`${mode === 'hike' ? '加息' : '降息'}逻辑 · 利率周期水流模拟`}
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
            /* 跑满后，这一键 = 保留当前参数和情景，从头再放一遍 */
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
        {/* 左侧：利率传导舞台 */}
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {/* 关键数字：随时间看的四个数，各配一条走势线。画布里不再重复它们（同一个读数只出现一次） */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <GlassPanel className="flex flex-col px-2.5 py-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span style={{ color: INK.text3, fontSize: F(10) }}>政策利率</span>
                <span className="num" style={{ color: p.move !== 0 ? '#fbd38d' : INK.text3, fontSize: F(10), fontWeight: 700 }}>
                  {bpText}
                </span>
              </div>
              <div className="num mt-0.5 font-bold" style={{ color: INK.text, fontSize: F(17) }}>
                {b.r.toFixed(2)}%
              </div>
              <Sparkline data={e.rHist} color={BLUE} h={F(22)} />
            </GlassPanel>
            <GlassPanel className="flex flex-col px-2.5 py-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span style={{ color: INK.text3, fontSize: F(10) }}>股价</span>
                <span
                  className="num"
                  style={{ color: priceChg > 0.05 ? UP : priceChg < -0.05 ? DOWN : INK.text3, fontSize: F(10), fontWeight: 700 }}
                >
                  较初始 {pct(priceChg / 100)}
                </span>
              </div>
              <div className="num mt-0.5 font-bold" style={{ color: priceColor, fontSize: F(17) }}>
                {price.toFixed(2)} 元
              </div>
              <Sparkline data={e.priceHist} color={priceChg >= 0 ? UP : DOWN} h={F(22)} />
            </GlassPanel>
            <GlassPanel className="flex flex-col px-2.5 py-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span style={{ color: INK.text3, fontSize: F(10) }}>估值倍数 PE</span>
                <span className="num" style={{ color: INK.text3, fontSize: F(10) }}>
                  折现率 {disc.toFixed(1)}%
                </span>
              </div>
              <div className="num mt-0.5 font-bold" style={{ color: INK.text, fontSize: F(17) }}>
                {pe.toFixed(1)}×
              </div>
              <div style={{ color: INK.text3, fontSize: F(9.5), height: F(22), lineHeight: `${F(22)}px` }}>
                {cfg.peNote}
              </div>
            </GlassPanel>
            <GlassPanel className="flex flex-col px-2.5 py-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span style={{ color: INK.text3, fontSize: F(10) }}>累计净搬家</span>
                <span className="num" style={{ color: cumYi > 2 ? UP : cumYi < -2 ? DOWN : INK.text3, fontSize: F(10), fontWeight: 700 }}>
                  {cumYi > 2 ? '流向股市' : cumYi < -2 ? '流向存款' : '基本平衡'}
                </span>
              </div>
              <div
                className="num mt-0.5 font-bold"
                style={{ color: cumYi > 2 ? UP : cumYi < -2 ? DOWN : INK.text2, fontSize: F(17) }}
              >
                {cumYi >= 0 ? '+' : ''}
                {fmtNum(cumYi)} 亿
              </div>
              <Sparkline data={e.cumHist} color={cumYi >= 0 ? UP : DOWN} h={F(22)} />
            </GlassPanel>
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
              aria-label={`央行动用政策利率后的三条传导链：资金搬家（存款与股市之间）、融资成本（贷款利率到企业利润）、估值折现（折现率到估值倍数），底部为一轮${mode === 'hike' ? '加息' : '降息'}周期的六步`}
            >
              <defs>
                <marker id={`${uid}-a-blue`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={BLUE} />
                </marker>
                <marker id={`${uid}-a-teal`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={TEAL} />
                </marker>
                <marker id={`${uid}-a-violet`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={VIOLET} />
                </marker>
              </defs>

              {/* ---- 区域标题 ---- */}
              <text x={INFO_X} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                {cfg.t1}
              </text>
              <text x={DEP_X} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                {cfg.t2}
              </text>
              <text x={STK_X} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                {cfg.t3}
              </text>
              <text x={VW - 10} y={TITLE_Y} fill={UP} fontSize={11} fontWeight={700} textAnchor="end" className="num">
                {s.done ? cfg.cornerDone : `第 ${e.clock.round} / ${MAX_ROUNDS} 轮 · ${PHASES[phase].label}`}
              </text>

              {/* ---- 中央银行牌：不放大数字（政策利率只在顶部 KPI），只放身份、阀门和终点利率 ---- */}
              <rect x={INFO_X} y={TANK_Y} width={INFO_W} height={PLATE_H} rx={9} fill="rgba(15,21,33,.72)" stroke={INK.border2} strokeWidth={1.2} />
              <text x={INFO_X + 12} y={TANK_Y + 24} fill={INK.text} fontSize={13} fontWeight={800}>
                中央银行
              </text>
              <text x={INFO_X + INFO_W - 12} y={TANK_Y + 24} fill={INK.text3} fontSize={9.5} textAnchor="end">
                唯一的水源阀门
              </text>
              {/* 阀门图元 */}
              <path
                d={`M${INFO_X + 56} ${TANK_Y + 44} L${INFO_X + 76} ${TANK_Y + 62} L${INFO_X + 56} ${TANK_Y + 80} Z M${INFO_X + 96} ${TANK_Y + 44} L${INFO_X + 76} ${TANK_Y + 62} L${INFO_X + 96} ${TANK_Y + 80} Z`}
                fill={p.move !== 0 ? BLUE : '#556070'}
                stroke="rgba(6,9,16,.9)"
                strokeWidth={1.5}
              />
              <circle cx={INFO_X + 76} cy={TANK_Y + 62} r={5} fill={p.move !== 0 ? '#9cc5ff' : '#8d9bb0'} />
              <text x={INFO_X + INFO_W - 12} y={TANK_Y + 56} textAnchor="end" fill={INK.text2} fontSize={10} className="num">
                {cfg.targetLabel}
              </text>
              <text x={INFO_X + INFO_W - 12} y={TANK_Y + 76} textAnchor="end" fill={p.move !== 0 ? '#fbd38d' : INK.text2} fontSize={12} fontWeight={700} className="num">
                {p.target.toFixed(2)}%
              </text>
              <text x={INFO_X + 12} y={TANK_Y + 104} fill={INK.text3} fontSize={9.5}>
                {p.move !== 0 ? '每轮议息，向终点推进' : '本轮按兵不动，观察数据'}
              </text>

              {/* ---- 左列读数卡：起因 / 银行 ---- */}
              {(
                [
                  {
                    y: LEFT_YS[0],
                    k: `起因 · ${cfg.causeName}`,
                    v: `${causeVal.toFixed(1)}${cfg.causeUnit}`,
                    vColor: causeHot ? '#ffb3b3' : INK.text,
                    s1: cfg.causeBar,
                    s2: cfg.causeNote,
                  },
                  {
                    y: LEFT_YS[1],
                    k: '银行 · 净息差',
                    v: `${spreadPp.toFixed(2)}pp`,
                    vColor: spreadPp > 1.36 ? '#fbd38d' : spreadPp < 1.34 ? '#9cc5ff' : INK.text,
                    s1: '存款重定价慢 · 贷款重定价快',
                    s2: cfg.bankNote,
                  },
                ] as { y: number; k: string; v: string; vColor?: string; s1: string; s2: string }[]
              ).map((c) => infoCard({ x: INFO_X, ...c }))}

              {/* ---- 定价细线：政策利率 → 存款收益（价格信号，不是水流） ---- */}
              <path
                d={`M${INFO_X + INFO_W} ${TANK_Y + 108} H${DEP_X}`}
                stroke="rgba(95,165,255,.6)"
                strokeWidth={1.6}
                strokeDasharray="5 4"
                fill="none"
                markerEnd={`url(#${uid}-a-blue)`}
              />
              <text x={(INFO_X + INFO_W + DEP_X) / 2} y={TANK_Y + 98} textAnchor="middle" fill={INK.text3} fontSize={9}>
                定价
              </text>

              {/* ---- 存款·货基·短债池 ---- */}
              <Tank
                x={DEP_X}
                y={TANK_Y}
                w={DEP_W}
                h={TANK_H}
                level={depLevel}
                id={`${uid}-dep`}
                ripples={[{ x: DEP_X + DEP_W - 30, size: 24, strength: phase === 3 && !toStocks ? Math.min(1, Math.abs(flowRate) / 1.4) : 0 }]}
              />
              <text x={DEP_X + 12} y={TANK_Y + 26} fill={INK.text} fontSize={13} fontWeight={700} {...HALO}>
                存款 · 货基 · 短债
              </text>
              <text x={DEP_X + 12} y={TANK_Y + 44} fill={INK.text3} fontSize={10} {...HALO}>
                无风险收益的池子
              </text>
              <text x={DEP_X + 12} y={depY} fill="#dff1ff" fontSize={13} fontWeight={700} className="num" {...HALO}>
                收益 {b.rFree.toFixed(2)}%
              </text>
              <text x={DEP_X + 12} y={depY + 14} fill={INK.text3} fontSize={9.5} {...HALO}>
                政策利率越高，吸钱越狠
              </text>

              {/* ---- 搬家管：存款 ⇄ 股票，方向由利差决定（实管 = 真金白银） ---- */}
              <path
                d={toStocks ? `M${DEP_X + DEP_W} ${MOVE_Y} H${STK_X}` : `M${STK_X} ${MOVE_Y} H${DEP_X + DEP_W}`}
                stroke={BLUE}
                strokeWidth={2.5 + Math.min(Math.abs(flowRate), 1.8) * 5}
                fill="none"
                opacity={0.85}
                strokeLinecap="round"
                markerEnd={`url(#${uid}-a-blue)`}
                className={phase === 3 && Math.abs(flowRate) > 0.25 ? 'sf-flow' : undefined}
              />
              <text
                x={(DEP_X + DEP_W + STK_X) / 2}
                y={MOVE_Y - 26}
                textAnchor="middle"
                fill={Math.abs(flowRate) > 0.25 ? (toStocks ? UP : DOWN) : INK.text3}
                fontSize={10.5}
                fontWeight={700}
              >
                {Math.abs(flowRate) > 0.25 ? (toStocks ? '→ 流向股市' : '→ 流向存款') : '搬家管 · 停'}
              </text>
              <text x={(DEP_X + DEP_W + STK_X) / 2} y={MOVE_Y + 30} textAnchor="middle" fill={INK.text3} fontSize={9.5}>
                利差驱动 · 跑赢存款才吸钱
              </text>

              {/* ---- 股票池：水位 = 场内资金；价格 = 基本面 × 估值 × 资金面（价格只在 KPI，画布不重复） ---- */}
              <Tank
                x={STK_X}
                y={TANK_Y}
                w={STK_W}
                h={TANK_H}
                level={stkLevel}
                id={`${uid}-stk`}
                ripples={[{ x: STK_X + 34, size: 24, strength: phase === 3 && toStocks ? Math.min(1, Math.abs(flowRate) / 1.4) : 0 }]}
              />
              <text x={STK_X + 14} y={TANK_Y + 26} fill={INK.text} fontSize={14} fontWeight={700} {...HALO}>
                股票市场
              </text>
              <text x={STK_X + 14} y={TANK_Y + 44} fill={INK.text3} fontSize={10} {...HALO}>
                水位 = 场内资金
              </text>
              <text x={STK_X + 14} y={stkY} fontSize={13} fontWeight={700} className="num" fill={hasPrem ? (premPct > 0 ? UP : DOWN) : '#dff1ff'} {...HALO}>
                {hasPrem ? `资金面${premPct > 0 ? '溢价' : '折价'} ${premPct > 0 ? '+' : ''}${premPct.toFixed(0)}%` : '资金面中性'}
              </text>
              <text x={STK_X + 14} y={stkY + 14} fill={INK.text3} fontSize={9.5} {...HALO}>
                价格 = 基本面 × 估值 × 资金面
              </text>

              {/* ---- 基本面管：企业利润 → EPS（实管） ---- */}
              <path
                d={`M${ENT_X} ${FUND_Y} H${STK_X + STK_W}`}
                stroke={BLUE}
                strokeWidth={4}
                fill="none"
                opacity={0.85}
                strokeLinecap="round"
                markerEnd={`url(#${uid}-a-blue)`}
                className={phase >= 4 ? 'sf-flow' : undefined}
              />
              <text x={(ENT_X + STK_X + STK_W) / 2} y={FUND_Y - 12} textAnchor="middle" fill={INK.text2} fontSize={10} fontWeight={700}>
                利润 → EPS
              </text>

              {/* ---- 企业池 ---- */}
              <Tank
                x={ENT_X}
                y={TANK_Y}
                w={ENT_W}
                h={TANK_H}
                level={entLevel}
                id={`${uid}-ent`}
                ripples={[{ x: ENT_X + 30, size: 24, strength: phase === 4 ? 0.9 : 0 }]}
              />
              <text x={ENT_X + 12} y={TANK_Y + 26} fill={INK.text} fontSize={13} fontWeight={700} {...HALO}>
                企业部门
              </text>
              <text x={ENT_X + 12} y={TANK_Y + 44} fill={INK.text3} fontSize={10} {...HALO}>
                水位 = 利润（EPS 的来源）
              </text>
              <text x={ENT_X + 12} y={entY} fontSize={13} fontWeight={700} fill={profitColor} {...HALO}>
                {profitState}
              </text>
              <text x={ENT_X + 12} y={entY + 14} fill={INK.text3} fontSize={9.5} className="num" {...HALO}>
                {mode === 'hike' ? cfg.profitNote(p.fin, p.dem, 0) : cfg.profitNote(p.relief, p.boost, p.slump)}
              </text>

              {/* ---- 估值链（青虚线）：折现率 → PE，从央行牌顶绕池底进股票池 ---- */}
              <path
                d={`M${INFO_X + INFO_W} ${TANK_Y + 14} V${EST_Y} H${STK_X + STK_W / 2} V${TANK_Y + TANK_H}`}
                stroke={TEAL}
                strokeWidth={1.8}
                strokeDasharray="6 5"
                fill="none"
                strokeLinejoin="round"
                opacity={0.8}
                markerEnd={`url(#${uid}-a-teal)`}
                className={phase === 5 ? 'sf-flow-slow' : undefined}
              />
              <text x={410} y={EST_Y - 9} textAnchor="middle" fill={TEAL} fontSize={10} fontWeight={700}>
                估值链 · 折现率 → PE
              </text>

              {/* ---- 融资链（紫虚线）：贷款利率 → 利润，从银行卡绕池底进企业池 ---- */}
              <path
                d={`M${INFO_X + INFO_W} ${LEFT_YS[1] + INFO_H / 2} V${FIN_Y} H${ENT_X + ENT_W / 2} V${TANK_Y + TANK_H}`}
                stroke={VIOLET}
                strokeWidth={1.8}
                strokeDasharray="6 5"
                fill="none"
                strokeLinejoin="round"
                opacity={0.8}
                markerEnd={`url(#${uid}-a-violet)`}
                className={phase === 4 ? 'sf-flow-slow' : undefined}
              />
              <text x={700} y={FIN_Y - 9} textAnchor="middle" fill={VIOLET} fontSize={10} fontWeight={700}>
                融资链 · 贷款利率 → 利润
              </text>

              {/* ---- 右列读数卡：利润 / 融资 / 搬家 ---- */}
              {(
                [
                  {
                    y: RIGHT_YS[0],
                    k: '每股收益 EPS',
                    v: `${p.epsNew.toFixed(2)} 元`,
                    s1: `本轮增速 ${pct(p.gEff)}`,
                    s2: `长期趋势 ${(gTrendOf(s.dur) * 100).toFixed(1)}%`,
                  },
                  {
                    y: RIGHT_YS[1],
                    k: '贷款利率',
                    v: `${rLoan.toFixed(2)}%`,
                    s1: `较初始 ${rLoan - INIT_R - LOAN_ADDON >= 0 ? '+' : ''}${((rLoan - INIT_R - LOAN_ADDON) * 100).toFixed(0)}bp`,
                    s2: `负债率 ${Math.round(debtOf(s.debt) * 100)}% × 敏感度 ${creditLabel(s.credit)}`,
                  },
                  {
                    y: RIGHT_YS[2],
                    k: '本轮资金搬家',
                    v: `${flowYi >= 0 ? '+' : ''}${fmtNum(flowYi)} 亿`,
                    vColor: flowYi > 2 ? UP : flowYi < -2 ? DOWN : INK.text,
                    s1: `利差 ${pct(er - b.rFree / 100)}`,
                    s2: `股票预期回报 ${pct(er)}`,
                  },
                ] as { y: number; k: string; v: string; vColor?: string; s1: string; s2: string }[]
              ).map((c) => infoCard({ x: SIDE_X, ...c }))}

              {/* ---- 当前正在发生的一步：给对应的池 / 牌描一圈光 ---- */}
              {(
                [
                  { ph: 1, x: INFO_X, y: TANK_Y, w: INFO_W, h: PLATE_H },
                  { ph: 2, x: DEP_X, y: TANK_Y, w: DEP_W, h: TANK_H },
                  { ph: 3, x: DEP_X, y: TANK_Y, w: DEP_W, h: TANK_H },
                  { ph: 3, x: STK_X, y: TANK_Y, w: STK_W, h: TANK_H },
                  { ph: 4, x: ENT_X, y: TANK_Y, w: ENT_W, h: TANK_H },
                  { ph: 5, x: STK_X, y: TANK_Y, w: STK_W, h: TANK_H },
                ] as { ph: number; x: number; y: number; w: number; h: number }[]
              )
                .filter((it) => it.ph === phase)
                .map((it) => (
                  <rect
                    key={`${it.ph}-${it.x}`}
                    x={it.x - 4}
                    y={it.y - 4}
                    width={it.w + 8}
                    height={it.h + 8}
                    rx={11}
                    fill="none"
                    stroke={BLUE}
                    strokeWidth={1.5}
                    opacity={0.75}
                  />
                ))}

              {/* ---- 一轮六步：利率周期时间轴。每一步都能点：跳过去并暂停 ---- */}
              <text x={INFO_X} y={TIMELINE_Y - 32} fill={INK.text2} fontSize={11} fontWeight={700} letterSpacing="1">
                {cfg.axisTitle}
              </text>
              <text x={230} y={TIMELINE_Y - 32} fill={INK.text3} fontSize={9.5}>
                {cfg.axisHint}
              </text>
              <line x1={70} x2={VW - 70} y1={TIMELINE_Y} y2={TIMELINE_Y} stroke={INK.border2} strokeWidth={1.5} />
              {PHASES.map((ph, i) => {
                const x = 70 + (i * (VW - 140)) / (PHASES.length - 1)
                const active = i === phase
                const done = i < phase
                const jump = () => {
                  /* 手动跳步骤：引擎把本轮重放到这一步的开头，界面同时暂停，看完再按播放从这里继续 */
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
                    {/* 命中区比圆点大得多：圆点和下面的文字都算这一步 */}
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
            <span style={{ color: INK.text3 }}>股价 =</span>
            <span style={{ color: BLUE, fontWeight: 700 }}>EPS × PE × 资金面</span>
            <span style={{ color: INK.text3 }}>·</span>
            <span style={{ color: INK.text3 }}>PE ∝</span>
            <span style={{ color: TEAL, fontWeight: 700 }}>1 ÷（政策利率 + 风险溢价）</span>
            <span style={{ color: INK.text3 }}>·</span>
            <span style={{ color: INK.text3 }}>利差 =</span>
            <span style={{ color: UP, fontWeight: 700 }}>股票回报 − 无风险收益</span>
            <span className="flex-1" />
            <span style={{ color: INK.text3 }}>利润冲击 = 利率变动 × 负债率 × 信贷敏感度</span>
          </div>

          {/* 图例 */}
          <div
            className="flex flex-wrap items-center gap-x-4 gap-y-0.5 rounded-lg border px-3 py-1.5"
            style={{ borderColor: INK.border, background: 'rgba(8,12,20,.6)', color: INK.text3, fontSize: F(10) }}
          >
            <span>
              <span style={{ color: BLUE }}>■</span> 蓝 = 钱（水位 · 搬家管）
            </span>
            <span>
              <span style={{ color: UP }}>■</span> 红涨 <span style={{ color: DOWN }}>■</span> 绿跌
            </span>
            <span>
              <span style={{ color: TEAL }}>┄</span> 估值链：折现率 → PE
            </span>
            <span>
              <span style={{ color: VIOLET }}>┄</span> 融资链：贷款利率 → 利润
            </span>
            <span>实管 = 真金白银 · 虚线 = 价格信号</span>
          </div>
        </div>

        {/* 右侧：控制台（演示模式固定间距 + 顶对齐 + 边框贴合内容，不用 justify-between 均匀铺满列高） */}
        <GlassPanel
          className={`flex shrink-0 flex-col p-2.5 ${present ? 'min-h-0 gap-4 self-start overflow-y-auto xl:w-[330px]' : 'gap-2.5 lg:w-[300px]'}`}
        >
          <SliderRow
            label={cfg.sliders.cause.label}
            value={s.cause}
            min={0}
            max={100}
            onChange={(v) => setField('cause', v)}
            valueText={cfg.sliders.cause.value(s.cause)}
            hint={cfg.sliders.cause.hint}
          />
          <SliderRow
            label={cfg.sliders.step.label}
            value={s.step}
            min={0}
            max={100}
            onChange={(v) => setField('step', v)}
            valueText={cfg.sliders.step.value(s.step)}
            hint={cfg.sliders.step.hint}
          />
          <SliderRow
            label={cfg.sliders.debt.label}
            value={s.debt}
            min={0}
            max={100}
            onChange={(v) => setField('debt', v)}
            valueText={cfg.sliders.debt.value(s.debt)}
            hint={cfg.sliders.debt.hint}
          />
          <SliderRow
            label={cfg.sliders.dur.label}
            value={s.dur}
            min={0}
            max={100}
            onChange={(v) => setField('dur', v)}
            valueText={cfg.sliders.dur.value(s.dur)}
            hint={cfg.sliders.dur.hint}
          />
          <SliderRow
            label={cfg.sliders.credit.label}
            value={s.credit}
            min={0}
            max={100}
            onChange={(v) => setField('credit', v)}
            valueText={`响应 · ${cfg.sliders.credit.value(s.credit)}`}
            hint={cfg.sliders.credit.hint}
          />
          <div className="rounded-lg border px-2.5 py-2 leading-relaxed" style={{ borderColor: INK.border, color: INK.text3, fontSize: 10 }}>
            {cfg.panelNote}
          </div>
        </GlassPanel>
      </div>
    </section>
  )
}
