import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from 'react'
import {
  AMBER,
  BLUE,
  DOWN,
  GOLD,
  INK,
  STAGE_BG,
  TEAL,
  UP,
  VIOLET,
  WATER_HI,
  Chip,
  GlassPanel,
  HALO,
  SliderRow,
  Sparkline,
  SpeedChip,
  Tank,
  fmtIdx,
  fmtNum,
} from './sim-primitives'

/* =============================================================================
 * 股票涨跌逻辑 · 水箱资金流模拟器（股票市场 topic 专属，不走因果图画布）
 *
 * 画面结构（一张 SVG 讲完一条资金链，对照 A 股真实资金体系）：
 *   ①资金来源阀门(5) + 国家队·汇金 → ②证券资金账户（场内闲钱）→ 买入干管 → ③二级市场五个个股池(池宽∝流通盘)
 *   个股池汇成三大指数（只在顶部 KPI 卡展示，画布里不重复标）：
 *     上证指数 = 沪市个股（主板 + 科创板）；深证成指 = 深市个股（主板 + 创业板）；创业板指 = 其中创业板个股（深证成指的子集）
 *   个股池 → 卖出回流管 → 回到证券资金账户（卖出的钱回到账户，可以接着买，没有消失）
 *   证券资金账户 → IPO·再融资（认购款流向上市公司）
 *   回流管上的漏水：减持·解禁（流向大股东口袋，不回家）＋ 印花税佣金（按成交额持续滴漏）
 *   回流管上的进水：分红·回购（企业赚来的新水，常开——股市不是纯零和）
 *   两融杠杆：账户旁一桶「借来的水」，涨时融资买入倒进来、跌时偿还强平抽出去（顺周期放大器）
 *   国家队·汇金：逆周期阀门，上证指数跌深时自动开闸托底
 *   情绪估值：只改「出价」（价格线），不改「水位」（水面）
 *
 * 视觉规则：
 *   - 蓝 = 资金（水位、管路）；红涨绿跌 = 价格（仅 A 股语义，舞台局部）
 *   - 紫 = 两融（借来的水）；青 = 分红回购（新水）；金 = 国家队
 *   - 池宽 ∝ 流通盘：同样水位，小盘池（水面窄）的价格摆幅更大 → 边际定价
 *   - 轮动时资金在个股之间搬家：被灌水的池子涨、被抽水的池子跌
 * ============================================================================= */

/* 资金体量常数（流量单位，×38 = 亿/轮） */
/** 满杠杆对应的融资盘体量（≈ 480 × 38 ≈ 1.8 万亿，与 A 股两融余额同量级） */
const LEV_MAX = 480
/** 分红 + 回购：企业赚来的新水，常开 */
const DIVIDEND_FLOW = 0.75
/** 印花税 + 佣金：按成交额持续滴漏 */
const FEE_RATE = 0.012
/** 国家队开闸后的买入量 */
const RESCUE_FLOW = 18
/** 上证指数较开盘跌幅 ≤ 该值（%）时国家队自动开闸。盯的是上证而不是全市场——"3000 点保卫战"说的就是它；
 *  上证里大盘银行权重高、跌得慢，同样一跌它的跌幅只有全市场的六成左右，阈值要比直觉上的 6% 浅 */
const RESCUE_TRIGGER = -4

/* ---------- 画布几何 ---------- */
/* 纵向布局：区域标题在最上一行、下面紧跟内容，顶部不留空
   （旧版标题压在 y=96，上方白白空出约 15% 的高度）。各池子的底边位置固定，加高只往上长 */

const VW = 1240
const VH = 600

const SRC_X = 16
const SRC_W = 160
const SRC_H = 46
/* 六个来源阀门：顶边与账户池齐，间距 58 */
const SRC_YS = [42, 100, 158, 216, 274, 332]

const MANIFOLD_X = 196
const POOL_X = 214
const POOL_W = 160
const POOL_Y = 42
const POOL_H = 348

const MARKET_X0 = 440
const MARKET_X1 = 1170
const TANK_Y = 194
const TANK_H = 238
const BUS_Y = 170
const RETURN_Y = 500
const SINK_X = 236
const SINK_Y = 512
const SINK_W = 108
const SINK_H = 48
const ROTATE_Y = 62

/** 区域标题行 */
const TITLE_Y = 24
/** 个股标题牌（名称 + 价格）：顶边贴在买入干管上方，牌内各文字相对牌顶排布 */
const PLATE_Y = TANK_Y - 114

/* 底部辅助水路带（回流管下方的空白带）：两融桶 / 分红回购泉 / 漏水口 */
const BAND_Y = 526
const BAND_H = 64
const MARGIN_X = 430
const MARGIN_W = 130
const DIV_X = 596
const DIV_W = 200
const LEAK_X = 1010
const LEAK_W = 160

/* ---------- 引擎 ---------- */

interface SStock {
  key: string
  name: string
  tag: string
  /** 板属：主板 ±10%，创业板/科创板 ±20%（单日涨跌停，价格钉在板上是重要教学点） */
  board: string
  /** 交易所：决定计入哪条指数（沪市 → 上证指数，深市 → 深证成指） */
  exch: 'SH' | 'SZ'
  limit: number
  price: number
  start: number
  floatSize: number
  beta: number
  base: number
  shares: number
  water: number
  water0: number
  lastPct: number
  lastFlow: number
  /** 触板状态：价格被钉在涨停/跌停价 */
  pinned: 'up' | 'down' | null
}

interface SSource {
  key: string
  name: string
  tag: string
  level: number
  startLevel: number
  rate: number
  open: boolean
  capF: number
  /** 逆周期阀门（国家队·汇金）：不参与日常来源可用度，开闸由指数跌幅或手动决定 */
  rescue?: boolean
}

type Policy = 'tight' | 'neutral' | 'loose'

/** 国家队阀门模式：auto = 跌深自动开闸；on = 手动开闸；off = 停用 */
type RescueMode = 'auto' | 'on' | 'off'

const POLICY: Record<Policy, { target: number; label: string }> = {
  tight: { target: 32, label: '货币政策：收紧 · 水位下降' },
  neutral: { target: 60, label: '货币政策：中性' },
  loose: { target: 90, label: '货币政策：宽松 · 大池子涨水' },
}

type SimState = {
  policy: Policy
  inflow: number
  outflow: number
  sentiment: number
  supply: number
  hot: string
  outer: number
  /** 两融杠杆 0..100 */
  leverage: number
  rescue: RescueMode
  playing: boolean
  activePreset: string | null
}

interface Preset {
  label: string
  policy: Policy
  inflow: number
  outflow: number
  sentiment: number
  supply: number
  hot: string
  leverage: number
  /** 缺省 auto：熊市 / 杠杆踩踏两个剧本显式停用，保证看到的是不受干预的下跌 */
  rescue?: RescueMode
}

/** 自动播放的速度：每拍多长。中 = 原来的节奏（约一秒一拍），默认就是它 */
const SPEEDS = [
  { label: '慢', ms: 1600 },
  { label: '中', ms: 950 },
  { label: '快', ms: 450 },
]

const PRESETS: Record<string, Preset> = {
  bull: { label: '普涨牛市', policy: 'neutral', inflow: 85, outflow: 25, sentiment: 30, supply: 15, hot: 'all', leverage: 30 },
  bear: { label: '熊市出逃', policy: 'tight', inflow: 12, outflow: 82, sentiment: -38, supply: 25, hot: 'all', leverage: 50, rescue: 'off' },
  rotate: { label: '存量轮动', policy: 'neutral', inflow: 42, outflow: 40, sentiment: 5, supply: 15, hot: 'ai', leverage: 20 },
  loose: { label: '宽松放水', policy: 'loose', inflow: 68, outflow: 22, sentiment: 18, supply: 15, hot: 'all', leverage: 40 },
  ipo: { label: '扩容抽血', policy: 'neutral', inflow: 55, outflow: 35, sentiment: 0, supply: 88, hot: 'all', leverage: 20 },
  calm: { label: '震荡市', policy: 'neutral', inflow: 40, outflow: 36, sentiment: 0, supply: 15, hot: 'all', leverage: 10 },
  margin: { label: '杠杆踩踏', policy: 'tight', inflow: 28, outflow: 68, sentiment: -32, supply: 20, hot: 'all', leverage: 100, rescue: 'off' },
  rescue: { label: '政策托底', policy: 'loose', inflow: 18, outflow: 80, sentiment: -34, supply: 20, hot: 'all', leverage: 40, rescue: 'auto' },
}

/** 三大指数，按真实归属挂到个股池上（成分股按流通盘加权）：
 *  上证指数 = 沪市全部个股（主板 + 科创板）；深证成指 = 深市主板 + 创业板；
 *  创业板指只取创业板个股——它是深证成指里的子集，所以画面上画成两层括号。
 *  base 是开盘点位：上证取 3000，对应"3000 点保卫战"的说法，也是国家队的触发基准 */
const INDICES = [
  { key: 'sh', name: '上证指数', base: 3000, pick: (s: SStock) => s.exch === 'SH' },
  { key: 'sz', name: '深证成指', base: 10000, pick: (s: SStock) => s.exch === 'SZ' },
  { key: 'cyb', name: '创业板指', base: 2000, pick: (s: SStock) => s.board === '创业板' },
] as const

function createEngine() {
  const stocks: SStock[] = [
    { key: 'baijiu', name: '茅乡白酒', tag: '大盘蓝筹', board: '深市主板', exch: 'SZ', limit: 0.1, price: 1420, start: 1420, floatSize: 230, beta: 0.7, base: 0.22, shares: 12.6, water: 1800, water0: 1800, lastPct: 0, lastFlow: 0, pinned: null },
    { key: 'dividend', name: '安澜银行', tag: '高股息', board: '沪市主板', exch: 'SH', limit: 0.1, price: 7.2, start: 7.2, floatSize: 320, beta: 0.45, base: 0.26, shares: 2500, water: 2400, water0: 2400, lastPct: 0, lastFlow: 0, pinned: null },
    { key: 'newenergy', name: '曜光新能源', tag: '成长', board: '创业板', exch: 'SZ', limit: 0.2, price: 212, start: 212, floatSize: 110, beta: 1.1, base: 0.2, shares: 24, water: 700, water0: 700, lastPct: 0, lastFlow: 0, pinned: null },
    { key: 'ai', name: '智核科技', tag: 'AI 题材', board: '科创板', exch: 'SH', limit: 0.2, price: 86, start: 86, floatSize: 60, beta: 1.5, base: 0.18, shares: 18, water: 420, water0: 420, lastPct: 0, lastFlow: 0, pinned: null },
    { key: 'theme', name: '轻舟股份', tag: '小盘题材', board: '创业板', exch: 'SZ', limit: 0.2, price: 24, start: 24, floatSize: 26, beta: 1.9, base: 0.14, shares: 6, water: 130, water0: 130, lastPct: 0, lastFlow: 0, pinned: null },
  ]
  /* 来源构成对照 A 股：公募不是独立水源（是居民钱的通道，且行情好才卖得动），银行理财直接入市比例很低故不单列；
     北向资金 2024 年 5 月起交易所不再实时公布净买入 */
  const sources: SSource[] = [
    { key: 'deposit', name: '居民储蓄', tag: '工资结余 · 最大的水源', level: 78, startLevel: 78, rate: 0.95, open: true, capF: 260 },
    { key: 'fund', name: '公募 / ETF', tag: '基民申购 · 行情好才卖得动', level: 48, startLevel: 48, rate: 0.8, open: true, capF: 110 },
    { key: 'insurance', name: '保险与社保', tag: '长钱 · 进得慢出得慢', level: 66, startLevel: 66, rate: 0.35, open: true, capF: 160 },
    { key: 'hedge', name: '私募 / 游资', tag: '追热点 · 来得快去得快', level: 55, startLevel: 55, rate: 0.6, open: true, capF: 140 },
    { key: 'foreign', name: '北向外资', tag: '来得快 · 去得也快', level: 40, startLevel: 40, rate: 0.7, open: true, capF: 90 },
    { key: 'rescue', name: '国家队 · 汇金', tag: '逆周期 · 大跌时开闸', level: 100, startLevel: 100, rate: 1.5, open: false, capF: 400, rescue: true },
  ]
  const state: SimState = {
    policy: 'neutral',
    inflow: 35,
    outflow: 30,
    sentiment: 0,
    supply: 0,
    hot: 'all',
    outer: 60,
    leverage: 20,
    rescue: 'auto',
    playing: true,
    activePreset: null,
  }
  const history: number[] = [3000]
  /** 三大指数最近 60 拍的点位（KPI 卡上的迷你走势用），开盘时都只有一个点 */
  const indexHist: number[][] = INDICES.map((ix) => [ix.base])
  let lastNet = 0
  let lastGross = 0
  /** 上一拍指数涨跌幅（小数）：两融跟着它同向加减速 */
  let lastMom = 0
  let rescueOpen = false

  /* 常规来源（不含国家队）：国家队的开闸由指数跌幅决定，不参与日常的来源可用度 */
  const baseSources = sources.filter((x) => !x.rescue)

  /** 各来源阀门当前注水速率（关闭则为 0） */
  const sourceRates = () => baseSources.map((x) => (x.open ? x.rate * (x.level / 100) : 0))

  /** 来源可用度：阀门全开且弹药充足 = 1，全关 = 0。
   *  买入意愿要乘它——阀门关了、弹药打光了，买入管自然变细，只剩账户里的存量闲钱硬撑 */
  const sourceAvail = () => {
    let sum = 0
    let full = 0
    for (const x of baseSources) {
      full += x.rate
      if (x.open) sum += (x.rate * x.level) / x.startLevel
    }
    return Math.max(0, Math.min(1.15, sum / full))
  }

  const computeAmounts = () => {
    const rates = sourceRates()
    const sourceIn = rates.reduce((a, b) => a + b, 0) * 1.7
    const intent = (state.inflow / 100) * 24 * (0.35 + state.outer / 100) * (0.3 + 0.7 * sourceAvail())
    /* 两融：融资盘随指数同向变动。涨 → 融资买入，借来的水倒进账户；跌 → 偿还 + 强平，从账户抽走。
       下跌一侧放大 1.7 倍：保证金不够就被强制卖出，卖出再砸低价格，触发更多强平——踩踏 */
    const marginFlow = LEV_MAX * (state.leverage / 100) * lastMom * (lastMom < 0 ? 1.7 : 1)
    const buyAmt =
      intent + Math.max(0, marginFlow) + DIVIDEND_FLOW + (rescueOpen ? RESCUE_FLOW : 0)
    const sellAmt = (state.outflow / 100) * 24 + Math.max(0, -marginFlow)
    /* 筹码供给分两处漏水：认购款（IPO·再融资）从账户流向上市公司；减持·解禁的钱流向大股东口袋 */
    const drainAmt = (state.supply / 100) * 11
    const ipoAmt = drainAmt * 0.45
    const reduceAmt = drainAmt - ipoAmt
    const gross = buyAmt + sellAmt
    const feeAmt = gross * FEE_RATE
    return {
      sourceIn,
      buyAmt,
      sellAmt,
      drainAmt,
      ipoAmt,
      reduceAmt,
      feeAmt,
      marginFlow,
      rescueOpen,
      /** 两融余额（亿）：随指数涨跌，满杠杆时约 1.8 万亿 */
      levBalance: LEV_MAX * (state.leverage / 100) * (indexNow() / 3000) * 38,
      net: buyAmt - sellAmt - drainAmt - feeAmt,
      gross,
    }
  }

  const tick = () => {
    /* 国家队：auto 模式按上证指数跌幅开合（2015 / 2024 年初 / 2025 年 4 月都是跌深后开闸）。
       盯上证而不是全市场：托底看的就是"3000 点"这条线 */
    if (state.rescue === 'auto') {
      const shChg = (indexLevels()[0] / INDICES[0].base - 1) * 100
      rescueOpen = shChg <= RESCUE_TRIGGER
    } else rescueOpen = state.rescue === 'on'

    const a = computeAmounts()

    /* 证券资金账户水位：政策锚 + 阀门注水 − 买入消耗 + 卖出回流 */
    state.outer +=
      (POLICY[state.policy].target - state.outer) * 0.05 +
      (a.sourceIn * 0.9 - (a.buyAmt - a.sellAmt) * 0.32) * 0.06
    state.outer = Math.max(4, Math.min(97, state.outer))

    /* 来源水位（场外弹药）：围绕各自的基准水位缓慢弛豫——
       净流入为正 = 钱从来源流向市场，弹药被消耗；净流出 = 卖出的钱回流，弹药回血。
       各来源基准水位不同，所以长时间运行不会五个一起顶到满格（旧版有正漂移，必饱和） */
    baseSources.forEach((x) => {
      const rest = x.open ? Math.max(6, Math.min(94, x.startLevel - a.net * 2.2)) : x.startLevel
      x.level += (rest - x.level) * 0.035
    })

    lastNet = a.net
    lastGross = a.gross

    /* 资金分配：
     * - 普涨：按权重摊到各池
     * - 轮动：先把净流入按基准权重分完，再额外把一笔「搬家钱」从其他池子搬到 hot 池
     *   （搬家钱只改变分配，不改变总净流入 → 指数不动、个股冰火两重天） */
    const w = stocks.map((s) => {
      let x = s.base
      if (a.net < 0) x *= 0.6 + s.beta * 0.45
      return x
    })
    const wSum = w.reduce((x, y) => x + y, 0)
    const transfer = state.hot === 'all' ? 0 : a.gross * 0.22
    const others = stocks.length - 1

    stocks.forEach((s, i) => {
      const share = w[i] / wSum
      let flow = a.net * share
      if (state.hot !== 'all') {
        if (s.key === state.hot) flow += transfer
        else flow -= transfer / others
      }
      const pct =
        (flow / s.floatSize) * 26 +
        (state.sentiment / 50) * 0.38 * s.beta -
        ((a.drainAmt * share) / s.floatSize) * 4 +
        (Math.random() - 0.5) * 0.12
      /* A 股涨跌停：累计涨跌幅钉在 ±limit（主板 10%，创业板/科创板 20%），触板后价格不再移动 */
      const hi = s.start * (1 + s.limit)
      const lo = s.start * (1 - s.limit)
      s.price = Math.max(s.start * 0.25, s.price * (1 + pct / 100))
      if (s.price >= hi) {
        s.price = hi
        s.pinned = 'up'
      } else if (s.price <= lo) {
        s.price = lo
        s.pinned = 'down'
      } else {
        s.pinned = null
      }
      /* 池中水量跟着净流量慢慢累积（旧版 4 拍就顶满/见底，水位成了开关，没有信息量） */
      s.water = Math.max(s.water0 * 0.15, Math.min(s.water0 * 1.8, s.water + flow * 9.5))
      s.lastPct = pct
      s.lastFlow = flow
    })

    const prev = history[history.length - 1]
    history.push(indexNow())
    if (history.length > 60) history.shift()
    lastMom = history[history.length - 1] / prev - 1

    const levels = indexLevels()
    indexHist.forEach((h, i) => {
      h.push(levels[i])
      if (h.length > 60) h.shift()
    })
  }

  /* 全市场综合（五只按流通盘加权）：只给两融的涨跌动量和余额用，不直接展示 */
  const capRatio = () => {
    let sum = 0
    for (const s of stocks) sum += (s.price / s.start) * s.floatSize
    return sum
  }
  const CAP0 = capRatio()
  const indexNow = () => 3000 * (capRatio() / CAP0)

  /** 三大指数当前点位：成分股按流通盘加权的价格比 × 开盘点位 */
  const indexLevels = () =>
    INDICES.map((ix) => {
      let now = 0
      let base = 0
      for (const s of stocks) {
        if (!ix.pick(s)) continue
        now += (s.price / s.start) * s.floatSize
        base += s.floatSize
      }
      return (ix.base * now) / base
    })

  const reset = () => {
    for (const s of stocks) {
      s.price = s.start
      s.water = s.water0
      s.lastPct = 0
      s.lastFlow = 0
      s.pinned = null
    }
    for (const x of sources) {
      x.level = x.startLevel
      x.open = !x.rescue
    }
    rescueOpen = false
    lastMom = 0
    history.length = 0
    history.push(3000)
    indexHist.forEach((h, i) => {
      h.length = 0
      h.push(INDICES[i].base)
    })
    state.policy = 'neutral'
    state.inflow = 35
    state.outflow = 30
    state.sentiment = 0
    state.supply = 0
    state.hot = 'all'
    state.outer = 60
    state.leverage = 20
    state.rescue = 'auto'
    state.activePreset = null
    /* 立刻按新状态重算，避免下一拍之前 KPI 与口播词残留上一局的读数 */
    const a = computeAmounts()
    lastNet = a.net
    lastGross = a.gross
  }

  const applyPreset = (key: string) => {
    const p = PRESETS[key]
    if (!p) return
    state.policy = p.policy
    state.inflow = p.inflow
    state.outflow = p.outflow
    state.sentiment = p.sentiment
    state.supply = p.supply
    state.hot = p.hot
    state.leverage = p.leverage
    state.rescue = p.rescue ?? 'auto'
    state.activePreset = key
    state.playing = true
  }

  return {
    stocks,
    sources,
    state,
    history,
    tick,
    reset,
    applyPreset,
    computeAmounts,
    indexNow,
    indexLevels,
    getIndexHist: () => indexHist,
    getLastNet: () => lastNet,
    getLastGross: () => lastGross,
    clearPreset: () => {
      state.activePreset = null
    },
  }
}

type Engine = ReturnType<typeof createEngine>

/* ---------- 展示辅助 ---------- */

function fmtPrice(p: number) {
  return p >= 100 ? p.toFixed(1) : p.toFixed(2)
}
function fmtCapYi(v: number) {
  return v >= 10000 ? (v / 10000).toFixed(2) + ' 万亿' : Math.round(v).toLocaleString('en-US') + ' 亿'
}
function sentLabel(v: number) {
  if (v <= -30) return '恐慌'
  if (v < -8) return '偏悲观'
  if (v <= 8) return '中性'
  if (v < 30) return '偏乐观'
  return '狂热'
}
function sentColor(v: number) {
  if (v > 8) return UP
  if (v < -8) return DOWN
  return INK.text2
}

/* ---------- 主组件 ---------- */
export interface StockFlowSimProps {
  /** 演示模式：页面层把宿主钉满视口，这里负责放大字号与瘦身界面 */
  present?: boolean
  onTogglePresent?: () => void
}

export function StockFlowSim({ present = false, onTogglePresent }: StockFlowSimProps) {
  const engineRef = useRef<Engine | null>(null)
  if (!engineRef.current) engineRef.current = createEngine()
  const e = engineRef.current
  const [, force] = useReducer((x: number) => x + 1, 0)
  const uid = useId().replace(/:/g, '')
  /* 播放速度是界面偏好，不属于引擎：换情景、重置都保留。默认「中」= 加开关之前的节奏 */
  const [speed, setSpeed] = useState(1)

  /* 每拍 SPEEDS[speed].ms：推进物理模型 */
  useEffect(() => {
    const t = window.setInterval(() => {
      if (e.state.playing) {
        e.tick()
        force()
      }
    }, SPEEDS[speed].ms)
    return () => window.clearInterval(t)
  }, [e, speed])

  const s = e.state
  const a = e.computeAmounts()
  const net = e.getLastNet()
  const netYi = net * 38
  const capYi = e.stocks.reduce((sum, x) => sum + x.price * x.shares, 0)

  const F = (n: number) => (present ? Math.round(n * 1.18) : n)

  const setField = useCallback(
    <K extends keyof SimState>(k: K, v: SimState[K]) => {
      e.state[k] = v
      e.clearPreset()
      force()
    },
    [e],
  )

  /* 个股布局：池宽 ∝ 流通盘（sqrt 压缩，避免大盘股把画面撑爆），从大到小排成一级级台阶 */
  const layout = useMemo(() => {
    const sorted = [...e.stocks].sort((a, b) => b.floatSize - a.floatSize)
    const widths = sorted.map((x) => 46 + 92 * Math.sqrt(x.floatSize / 320))
    const total = widths.reduce((x, y) => x + y, 0)
    const gap = Math.max(20, (MARKET_X1 - MARKET_X0 - total) / (sorted.length - 1))
    const xs: number[] = []
    let cursor = MARKET_X0
    for (const w of widths) {
      xs.push(cursor)
      cursor += w + gap
    }
    return { sorted, widths, xs }
  }, [e.stocks])

  /* 三大指数只出现在顶部 KPI 卡：点位、涨跌幅、走势线都从这里取。
     画布里不再重复标指数（用户明确否决过：和顶部重复） */
  const indexLevels = e.indexLevels()
  const indexHist = e.getIndexHist()
  const indexChg = indexLevels.map((v, i) => (v / INDICES[i].base - 1) * 100)

  const hotKey = s.hot
  const hotIdx = layout.sorted.findIndex((x) => x.key === hotKey)

  /* 买卖干管粗细：净流量决定 */
  const buyW = Math.max(4, Math.min(22, 4 + a.buyAmt * 0.85))
  const sellW = Math.max(4, Math.min(22, 4 + a.sellAmt * 0.85))

  return (
    <section
      className={`sf-stage relative flex flex-col overflow-hidden rounded-xl border ${present ? 'h-full' : ''}`}
      style={{ background: STAGE_BG, borderColor: INK.border }}
      aria-label="股票涨跌逻辑 · 水箱资金流模拟"
    >
      {/* ---------- 控制台 ---------- */}
      <div className="flex flex-wrap items-center gap-1.5 px-3 pb-1 pt-2.5">
        {(Object.keys(PRESETS) as string[]).map((k) => (
          <Chip
            key={k}
            on={s.activePreset === k}
            tone="red"
            title={`一键演示：${PRESETS[k].label}`}
            onClick={() => {
              e.applyPreset(k)
              force()
            }}
          >
            {PRESETS[k].label}
          </Chip>
        ))}
        <span className="flex-1" />
        <SpeedChip speeds={SPEEDS} index={speed} onChange={setSpeed} />
        <Chip
          on={false}
          tone="blue"
          onClick={() => {
            s.playing = !s.playing
            force()
          }}
        >
          {s.playing ? '⏸ 暂停' : '▶ 播放'}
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
        {/* 左侧：资金链路舞台 */}
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {/* 关键数字：三大指数（各带一条迷你走势）+ 资金净流入 */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {INDICES.map((ix, i) => {
              const chg = indexChg[i]
              const c = chg > 0.02 ? UP : chg < -0.02 ? DOWN : INK.text2
              return (
                <GlassPanel key={ix.key} className="flex flex-col px-2.5 py-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span style={{ color: INK.text3, fontSize: F(10) }}>{ix.name}</span>
                    <span className="num" style={{ color: c, fontSize: F(10), fontWeight: 700 }}>
                      {chg >= 0 ? '+' : ''}
                      {chg.toFixed(2)}%
                    </span>
                  </div>
                  <div className="num mt-0.5 font-bold" style={{ color: c, fontSize: F(17) }}>
                    {fmtIdx(indexLevels[i])}
                  </div>
                  <Sparkline data={indexHist[i]} color={c} h={F(22)} />
                </GlassPanel>
              )
            })}
            <GlassPanel className="flex flex-col px-2.5 py-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span title="模拟器中的简化买卖压力参数，不是市场真实资金流统计" style={{ color: INK.text3, fontSize: F(10) }}>示意净买入</span>
                <span style={{ color: INK.text3, fontSize: F(9) }}>情绪：{sentLabel(s.sentiment)}</span>
              </div>
              <div
                className="num mt-0.5 font-bold"
                style={{ color: netYi > 1 ? UP : netYi < -1 ? DOWN : INK.text2, fontSize: F(17) }}
              >
                {netYi >= 0 ? '+' : ''}
                {netYi.toFixed(0)} 亿
              </div>
              <div style={{ color: INK.text3, fontSize: F(9.5), height: F(22), lineHeight: `${F(22)}px` }}>
                总市值 {fmtCapYi(capYi)} · 红涨绿跌
              </div>
            </GlassPanel>
          </div>

          {/* 资金偏好：决定"钱追捧哪个池子"，做成画布上方的工具条
              （放在右侧会把控制台撑得比画布列高一截，口播条下面空出一大块） */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <span className="font-bold" style={{ color: INK.text2, fontSize: F(11.5) }}>
              资金偏好
            </span>
            <span style={{ color: INK.text3, fontSize: F(10) }}>钱追捧哪只个股 →</span>
            <Chip on={s.hot === 'all'} onClick={() => setField('hot', 'all')} size={F(11.5)}>
              均衡
            </Chip>
            {e.stocks.map((st) => (
              <Chip key={st.key} on={s.hot === st.key} onClick={() => setField('hot', st.key)} size={F(11.5)}>
                {st.name}
              </Chip>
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
              aria-label="资金从来源经证券资金账户流向个股的示意图（含两融、分红回购、国家队、减持与税费漏水）"
            >
              <defs>
                <marker id={`${uid}-arrow-blue`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={BLUE} />
                </marker>
                <marker id={`${uid}-arrow-amber`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={AMBER} />
                </marker>
                <marker id={`${uid}-arrow-red`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={UP} />
                </marker>
                <marker id={`${uid}-arrow-violet`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={VIOLET} />
                </marker>
                <marker id={`${uid}-arrow-teal`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={TEAL} />
                </marker>
                <marker id={`${uid}-arrow-grey`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill="#94a3b8" />
                </marker>
              </defs>

              {/* ---- 区域标题 ---- */}
              <text x={SRC_X} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                ① 资金来源阀门（点一下开关）
              </text>
              <text x={POOL_X} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                ② 证券资金账户 · 场内闲钱
              </text>
              <text x={MARKET_X0} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                ③ 二级市场 · 个股池（池宽 ∝ 流通盘）
              </text>
              <text x={MARKET_X1} y={TITLE_Y} fill={sentColor(s.sentiment)} fontSize={11} textAnchor="end" fontWeight={700}>
                情绪估值：{sentLabel(s.sentiment)}（只改出价，不改水位）
              </text>

              {/* ---- 来源阀门（最后一只是国家队·汇金：逆周期，点一下在 自动 / 手动开闸 / 停用 间切换） ---- */}
              {e.sources.map((x, i) => {
                const y = SRC_YS[i]
                const cy = y + SRC_H / 2
                const isRescue = !!x.rescue
                const isOpen = isRescue ? a.rescueOpen : x.open
                const rate = isOpen ? x.rate * (x.level / 100) : 0
                return (
                  <g key={x.key}>
                    <rect
                      x={SRC_X}
                      y={y}
                      width={SRC_W}
                      height={SRC_H}
                      rx={9}
                      fill={isRescue && isOpen ? 'rgba(251,191,36,.10)' : 'rgba(15,21,33,.72)'}
                      stroke={
                        isRescue
                          ? isOpen
                            ? 'rgba(251,191,36,.8)'
                            : 'rgba(251,191,36,.32)'
                          : x.open
                            ? 'rgba(99,180,242,.45)'
                            : INK.border2
                      }
                      strokeWidth={1.2}
                      strokeDasharray={isRescue && !isOpen ? '4 3' : undefined}
                      style={{ cursor: 'pointer' }}
                      onClick={() => {
                        if (isRescue) {
                          e.state.rescue = e.state.rescue === 'auto' ? 'on' : e.state.rescue === 'on' ? 'off' : 'auto'
                        } else {
                          x.open = !x.open
                        }
                        e.clearPreset()
                        force()
                      }}
                    />
                    <text x={SRC_X + 10} y={y + 19} fill={isRescue ? '#fcd34d' : INK.text} fontSize={13} fontWeight={700} pointerEvents="none">
                      {x.name}
                    </text>
                    <text x={SRC_X + 10} y={y + 36} fill={INK.text3} fontSize={10} pointerEvents="none">
                      {isRescue
                        ? isOpen
                          ? s.rescue === 'on'
                            ? '手动开闸 · 托底中'
                            : '自动开闸 · 托底中'
                          : s.rescue === 'off'
                            ? '已停用 · 点一下恢复'
                            : '待命 · 上证跌 4% 自动开闸'
                        : `弹药 ${Math.round(x.level)}% · ${fmtNum(x.level * x.capF)} 亿`}
                    </text>
                    {/* 阀门指示 */}
                    <circle
                      cx={SRC_X + SRC_W - 16}
                      cy={cy}
                      r={6}
                      fill={isRescue ? (isOpen ? GOLD : '#556070') : x.open ? '#2fd58f' : '#556070'}
                      opacity={isOpen ? 0.9 : 0.6}
                      pointerEvents="none"
                    />
                    <text
                      x={SRC_X + SRC_W - 28}
                      y={cy + 4}
                      fill={isRescue ? '#fde68a' : x.open ? '#8ef0c4' : INK.text3}
                      fontSize={10}
                      textAnchor="end"
                      pointerEvents="none"
                    >
                      {isOpen
                        ? `+${(isRescue ? RESCUE_FLOW * 38 : rate * 1.7 * 38).toFixed(0)}`
                        : isRescue
                          ? s.rescue === 'off'
                            ? '关'
                            : '待命'
                          : '关'}
                    </text>
                    {/* 注水支管 */}
                    <path
                      d={`M${SRC_X + SRC_W} ${cy} H${MANIFOLD_X}`}
                      stroke={isOpen ? (isRescue ? GOLD : BLUE) : 'rgba(148,163,184,.3)'}
                      strokeWidth={isOpen ? (isRescue ? 4.5 : Math.max(1.5, rate * 9)) : 1.5}
                      fill="none"
                      className={isOpen ? 'sf-flow' : undefined}
                    />
                  </g>
                )
              })}

              {/* 汇流总管 → 证券资金账户（国家队开闸时这根管子跟着变粗） */}
              <path
                d={`M${MANIFOLD_X} ${SRC_YS[0] + SRC_H / 2} V${SRC_YS[SRC_YS.length - 1] + SRC_H / 2}`}
                stroke={BLUE}
                strokeWidth={3}
                fill="none"
                opacity={0.55}
              />
              <path
                d={`M${MANIFOLD_X} ${POOL_Y + POOL_H / 2} H${POOL_X}`}
                stroke={BLUE}
                strokeWidth={a.rescueOpen ? 10 : 6}
                fill="none"
                markerEnd={`url(#${uid}-arrow-blue)`}
                className="sf-flow"
              />

              {/* ---- 证券资金账户：卖出的钱回到这里，可以接着买（银证转账才真正离开） ---- */}
              <Tank
                x={POOL_X}
                y={POOL_Y}
                w={POOL_W}
                h={POOL_H}
                level={s.outer / 100}
                id={`${uid}-pool`}
                /* 左侧是来源注水口，右侧是卖出回流口，两处水越急涟漪越明显 */
                ripples={[
                  { x: POOL_X + 30, size: 30, strength: Math.min(1, (a.sourceIn + (a.rescueOpen ? RESCUE_FLOW * 0.5 : 0)) / 3) },
                  { x: POOL_X + POOL_W - 30, size: 30, strength: Math.min(1, a.sellAmt / 16) * 0.9 },
                ]}
              />
              <text x={POOL_X + 14} y={POOL_Y + 26} fill={INK.text} fontSize={14} fontWeight={700} {...HALO}>
                证券资金账户
              </text>
              <text x={POOL_X + 14} y={POOL_Y + 44} fill={INK.text3} fontSize={10.5} {...HALO}>
                {POLICY[s.policy].label}
              </text>
              {/* 来源转入读数：原先写在池子左外侧，被池子盖住只露出一个字，改到池内；
                  靠右放——左侧水面是来源注水口的涟漪，高水位时左对齐会跟涟漪圈叠在一起 */}
              <text x={POOL_X + POOL_W - 12} y={POOL_Y + 62} textAnchor="end" fill="#9cc5ff" fontSize={10.5} fontWeight={700} className="num" {...HALO}>
                来源转入 +{(a.sourceIn * 38 + (a.rescueOpen ? RESCUE_FLOW * 38 : 0)).toFixed(0)} 亿/轮
              </text>
              <text x={POOL_X + 14} y={POOL_Y + POOL_H - 20} fill="#dff1ff" fontSize={13} fontWeight={700} {...HALO}>
                水位 {Math.round(s.outer)}%
              </text>
              <text x={POOL_X + 14} y={POOL_Y + POOL_H - 6} fill={INK.text3} fontSize={10} {...HALO}>
                场内闲钱 {fmtNum(s.outer * 120)} 亿
              </text>

              {/* ---- 买入干管：证券资金账户 → 市场 ---- */}
              <path
                d={`M${POOL_X + POOL_W} ${POOL_Y + 78} H400 V${BUS_Y} H${MARKET_X1}`}
                stroke={BLUE}
                strokeWidth={buyW}
                fill="none"
                strokeLinejoin="round"
                opacity={0.45}
              />
              <path
                d={`M${POOL_X + POOL_W} ${POOL_Y + 78} H400 V${BUS_Y} H${MARKET_X1}`}
                stroke={BLUE}
                strokeWidth={2}
                fill="none"
                strokeLinejoin="round"
                className="sf-flow"
                markerEnd={`url(#${uid}-arrow-blue)`}
              />
              {/* 标签放在买入干管下方空白带（个股卡下沿 228 与池顶 264 之间），居中落在两根落水管之间，不压卡片也不压管子 */}
              <text x={774} y={BUS_Y + 18} fill="#9cc5ff" fontSize={11} fontWeight={700} textAnchor="middle">
                买入流入 {(a.buyAmt * 38).toFixed(0)} 亿/轮
              </text>

              {/* ---- 漏水之一：IPO·再融资，认购款从账户流向上市公司（减持画在回流管另一头） ---- */}
              <path
                d={`M${POOL_X + POOL_W / 2} ${POOL_Y + POOL_H} V${SINK_Y}`}
                stroke={AMBER}
                strokeWidth={Math.max(2, 2 + a.ipoAmt * 2.4)}
                fill="none"
                opacity={a.ipoAmt > 0.05 ? 0.85 : 0.25}
                markerEnd={`url(#${uid}-arrow-amber)`}
                className={a.ipoAmt > 0.05 ? 'sf-flow-slow' : undefined}
              />
              <rect x={SINK_X} y={SINK_Y} width={SINK_W} height={SINK_H} rx={8} fill="rgba(245,184,76,.10)" stroke="rgba(245,184,76,.4)" />
              <text x={SINK_X + SINK_W / 2} y={SINK_Y + 19} fill={AMBER} fontSize={10.5} textAnchor="middle" fontWeight={700}>
                IPO · 再融资
              </text>
              <text x={SINK_X + SINK_W / 2} y={SINK_Y + 33} fill="#fbd38d" fontSize={9.5} textAnchor="middle">
                认购款 → 上市公司
              </text>
              <text x={SINK_X + SINK_W / 2} y={SINK_Y + 45} fill={INK.text3} fontSize={9.5} textAnchor="middle" className="num">
                −{(a.ipoAmt * 38).toFixed(0)} 亿/轮
              </text>

              {/* ---- 个股池 ---- */}
              {layout.sorted.map((st, i) => {
                const x = layout.xs[i]
                const w = layout.widths[i]
                const cx = x + w / 2
                const chg = (st.price / st.start - 1) * 100
                const up = chg > 0.02
                const dn = chg < -0.02
                const hot = st.key === hotKey
                /* 池中水量 → 显示水位：满格 = 1.8 倍初始水量（涨停灌满），见底 = 0.15 倍（跌停抽干），初始约半池 */
                const level = 0.03 + (0.87 * (st.water / st.water0 - 0.15)) / 1.65
                /* 价格线：±12% 映射到池高；超出范围时钉在池顶/池底（线画在 clip 外，必须手动收） */
                const lineRaw = TANK_Y + TANK_H - ((chg + 12) / 24) * TANK_H
                const lineY = Math.max(TANK_Y + 3, Math.min(TANK_Y + TANK_H - 3, lineRaw))
                const dropW = Math.max(2, Math.min(12, Math.abs(st.lastFlow) * 1.6))
                return (
                  <g key={st.key}>
                    {/* 名称 + 价格（盖住总线，保留可读性） */}
                    <rect x={cx - 62} y={PLATE_Y} width={124} height={78} rx={8} fill="rgba(6,9,16,.9)" />
                    <text x={cx} y={PLATE_Y + 18} fill={INK.text} fontSize={12.5} fontWeight={700} textAnchor="middle">
                      {st.name}
                    </text>
                    <text x={cx} y={PLATE_Y + 32} fill={INK.text3} fontSize={9.5} textAnchor="middle">
                      {st.tag} · {st.board}
                    </text>
                    <text x={cx} y={PLATE_Y + 52} fill={INK.text} fontSize={13} fontWeight={700} textAnchor="middle" className="num">
                      {fmtPrice(st.price)}
                    </text>
                    {st.pinned ? (
                      <g>
                        <rect
                          x={cx - 46}
                          y={PLATE_Y + 57}
                          width={92}
                          height={17}
                          rx={8.5}
                          fill={st.pinned === 'up' ? 'rgba(255,93,93,.18)' : 'rgba(47,213,143,.18)'}
                          stroke={st.pinned === 'up' ? UP : DOWN}
                          strokeWidth={1}
                        />
                        <text
                          x={cx}
                          y={PLATE_Y + 69.5}
                          fill={st.pinned === 'up' ? UP : DOWN}
                          fontSize={11}
                          fontWeight={800}
                          textAnchor="middle"
                          className="num"
                        >
                          {st.pinned === 'up' ? '涨停' : '跌停'} {chg >= 0 ? '+' : ''}
                          {chg.toFixed(2)}%
                        </text>
                      </g>
                    ) : (
                      <text
                        x={cx}
                        y={PLATE_Y + 70}
                        fill={up ? UP : dn ? DOWN : INK.text3}
                        fontSize={12}
                        fontWeight={700}
                        textAnchor="middle"
                        className="num"
                      >
                        {chg >= 0 ? '+' : ''}
                        {chg.toFixed(2)}%
                      </text>
                    )}

                    {/* 落水管 */}
                    <path
                      d={`M${cx} ${BUS_Y} V${TANK_Y}`}
                      stroke={st.lastFlow >= 0 ? BLUE : 'rgba(148,163,184,.35)'}
                      strokeWidth={dropW}
                      fill="none"
                      opacity={0.85}
                      markerEnd={`url(#${uid}-arrow-blue)`}
                      className={st.lastFlow >= 0 ? 'sf-flow' : undefined}
                    />

                    {/* 池子 */}
                    <Tank
                      x={x}
                      y={TANK_Y}
                      w={w}
                      h={TANK_H}
                      level={level}
                      id={`${uid}-st-${st.key}`}
                      hot={hot}
                      dim={hotKey !== 'all' && !hot}
                      /* 落水管正下方的水面：净流入越猛涟漪越大；净流出时水被抽走，只留浅浅的扰动 */
                      ripples={[
                        {
                          x: cx,
                          size: 16 + 10 * Math.min(1, Math.abs(st.lastFlow) / 1.6),
                          strength: Math.min(1, Math.abs(st.lastFlow) / 1.6) * (st.lastFlow >= 0 ? 1 : 0.55),
                        },
                      ]}
                    />

                    {/* 价格线：情绪给出的出价高度 */}
                    <line
                      x1={x + 4}
                      x2={x + w - 4}
                      y1={lineY}
                      y2={lineY}
                      stroke={up ? UP : dn ? DOWN : 'rgba(148,163,184,.6)'}
                      strokeWidth={2}
                      strokeDasharray={up || dn ? undefined : '5 4'}
                    />
                    <circle cx={x + w - 8} cy={lineY} r={3.4} fill={up ? UP : dn ? DOWN : '#8d9bb0'} />

                    {/* 池底信息 */}
                    <text x={cx} y={TANK_Y + TANK_H + 16} fill={INK.text3} fontSize={9.5} textAnchor="middle">
                      流通盘 {st.floatSize} 亿 · β{st.beta}
                    </text>
                    <text
                      x={cx}
                      y={TANK_Y + TANK_H + 30}
                      fill={st.lastFlow >= 0 ? UP : DOWN}
                      fontSize={10}
                      fontWeight={700}
                      textAnchor="middle"
                      className="num"
                    >
                      {Math.abs(st.lastFlow) < 0.15
                        ? '资金观望'
                        : `${st.lastFlow > 0 ? '净流入 +' : '净流出 '}${(st.lastFlow * 38).toFixed(0)} 亿`}
                    </text>
                    <text x={cx} y={TANK_Y + TANK_H + 43} fill={INK.text3} fontSize={9} textAnchor="middle">
                      水位 {Math.round(Math.max(0.03, Math.min(0.9, level)) * 100)}%
                    </text>
                  </g>
                )
              })}

              {/* ---- 卖出回流管：市场 → 证券资金账户 ---- */}
              <path
                d={`M${MARKET_X1} ${RETURN_Y} H392 V${POOL_Y + POOL_H - 60} H${POOL_X + POOL_W}`}
                stroke={AMBER}
                strokeWidth={sellW}
                fill="none"
                strokeLinejoin="round"
                opacity={0.4}
              />
              <path
                d={`M${MARKET_X1} ${RETURN_Y} H392 V${POOL_Y + POOL_H - 60} H${POOL_X + POOL_W}`}
                stroke={AMBER}
                strokeWidth={2}
                fill="none"
                strokeLinejoin="round"
                className="sf-flow-slow"
                markerEnd={`url(#${uid}-arrow-amber)`}
              />
              {/* 标签放在回流管下方、分红回购箱与漏水箱之间的空档：管子上方那行与个股池底部的读数挤在一起 */}
              <text x={909} y={RETURN_Y + 20} fill="#fbd38d" fontSize={11} fontWeight={700} textAnchor="middle">
                卖出回流 {(a.sellAmt * 38).toFixed(0)} 亿/轮 → 回到证券账户
              </text>

              {/* ---- 两融杠杆：借来的水（双向）。涨 → 融资买入，倒进账户；跌 → 偿还 + 强平，从账户抽走 ---- */}
              <path
                d={
                  a.marginFlow >= 0
                    ? `M${MARGIN_X + MARGIN_W / 2} ${BAND_Y} V${RETURN_Y}`
                    : `M${MARGIN_X + MARGIN_W / 2} ${RETURN_Y} V${BAND_Y}`
                }
                stroke={VIOLET}
                strokeWidth={3.5}
                fill="none"
                opacity={Math.abs(a.marginFlow) > 0.2 ? 1 : 0.45}
                markerEnd={Math.abs(a.marginFlow) > 0.2 ? `url(#${uid}-arrow-violet)` : undefined}
                className={Math.abs(a.marginFlow) > 0.2 ? 'sf-flow' : undefined}
              />
              <rect x={MARGIN_X} y={BAND_Y} width={MARGIN_W} height={BAND_H} rx={9} fill="rgba(167,139,250,.08)" stroke="rgba(167,139,250,.45)" />
              <text x={MARGIN_X + MARGIN_W / 2} y={BAND_Y + 18} fill="#c4b5fd" fontSize={11.5} fontWeight={700} textAnchor="middle">
                两融杠杆 · 借来的水
              </text>
              <text x={MARGIN_X + MARGIN_W / 2} y={BAND_Y + 34} fill={INK.text3} fontSize={9.5} textAnchor="middle" className="num">
                余额 {fmtCapYi(a.levBalance)}
              </text>
              <text
                x={MARGIN_X + MARGIN_W / 2}
                y={BAND_Y + 51}
                fill={a.marginFlow < -0.15 ? UP : '#ddd3ff'}
                fontSize={10}
                fontWeight={700}
                textAnchor="middle"
                className="num"
              >
                {Math.abs(a.marginFlow) < 0.15
                  ? '两融观望'
                  : a.marginFlow > 0
                    ? `融资买入 +${(a.marginFlow * 38).toFixed(0)} 亿/轮`
                    : `强平还款 −${(-a.marginFlow * 38).toFixed(0)} 亿/轮`}
              </text>

              {/* ---- 分红·回购：企业赚来的新水。不是账户之间搬家的水，是真正的新水，常开 ---- */}
              <path
                d={`M${DIV_X + DIV_W / 2} ${BAND_Y} V${RETURN_Y}`}
                stroke={TEAL}
                strokeWidth={4}
                fill="none"
                markerEnd={`url(#${uid}-arrow-teal)`}
                className="sf-flow"
              />
              <rect x={DIV_X} y={BAND_Y} width={DIV_W} height={BAND_H} rx={9} fill="rgba(79,209,197,.07)" stroke="rgba(79,209,197,.4)" />
              <text x={DIV_X + DIV_W / 2} y={BAND_Y + 18} fill="#7ee7dc" fontSize={11.5} fontWeight={700} textAnchor="middle">
                分红 · 回购 · 企业赚来的新水
              </text>
              <text x={DIV_X + DIV_W / 2} y={BAND_Y + 34} fill={INK.text3} fontSize={9.5} textAnchor="middle">
                不是账户之间搬家的水，是从企业流进来的
              </text>
              <text x={DIV_X + DIV_W / 2} y={BAND_Y + 51} fill="#aef5ec" fontSize={10} fontWeight={700} textAnchor="middle" className="num">
                ＋{(DIVIDEND_FLOW * 38).toFixed(0)} 亿/轮 · 常开
              </text>

              {/* ---- 漏水之二：减持流向大股东口袋、印花税佣金持续滴漏——都不回家 ---- */}
              <path
                d={`M${LEAK_X + LEAK_W - 24} ${RETURN_Y} V${BAND_Y}`}
                stroke="#94a3b8"
                strokeWidth={Math.max(2, 2 + a.reduceAmt * 1.2)}
                fill="none"
                markerEnd={`url(#${uid}-arrow-grey)`}
                className="sf-flow-slow"
              />
              <rect x={LEAK_X} y={BAND_Y} width={LEAK_W} height={BAND_H} rx={9} fill="rgba(148,163,184,.06)" stroke="rgba(148,163,184,.35)" />
              <text x={LEAK_X + LEAK_W / 2} y={BAND_Y + 18} fill="#cbd5e1" fontSize={11.5} fontWeight={700} textAnchor="middle">
                漏出的水 · 不回家
              </text>
              <text x={LEAK_X + LEAK_W / 2} y={BAND_Y + 34} fill={INK.text3} fontSize={9.5} textAnchor="middle" className="num">
                减持·解禁 → 大股东 −{(a.reduceAmt * 38).toFixed(0)} 亿/轮
              </text>
              <text x={LEAK_X + LEAK_W / 2} y={BAND_Y + 51} fill={INK.text3} fontSize={9.5} textAnchor="middle" className="num">
                印花税·佣金 −{(a.feeAmt * 38).toFixed(0)} 亿/轮
              </text>

              {/* ---- 轮动带：资金在个股之间搬家 ---- */}
              {hotKey !== 'all' && hotIdx >= 0 && (
                <g>
                  {(() => {
                    /* 起点取离 hot 最远的端池，避免 hot=端池时退化成零长度路径 */
                    const fromIdx = hotIdx === 0 ? layout.sorted.length - 1 : 0
                    const fromCx = layout.xs[fromIdx] + layout.widths[fromIdx] / 2
                    const toCx = layout.xs[hotIdx] + layout.widths[hotIdx] / 2
                    return (
                      <>
                        <path
                          d={`M${fromCx} ${ROTATE_Y} H${toCx}`}
                          stroke={UP}
                          strokeWidth={2}
                          strokeDasharray="6 6"
                          fill="none"
                          className="sf-flow-slow"
                          markerEnd={`url(#${uid}-arrow-red)`}
                        />
                        <text
                          x={(fromCx + toCx) / 2}
                          y={ROTATE_Y - 10}
                          fill="#ffb3b3"
                          fontSize={11}
                          fontWeight={700}
                          textAnchor="middle"
                        >
                          存量轮动：钱从其他池子搬进 {layout.sorted[hotIdx].name}
                        </text>
                      </>
                    )
                  })()}
                </g>
              )}
            </svg>
          </div>

          {/* 公式条 */}
          <div
            className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3 py-1.5"
            style={{ borderColor: INK.border, background: 'rgba(8,12,20,.6)', fontSize: F(11) }}
          >
            <span style={{ color: INK.text3 }}>价格 ≈</span>
            <span style={{ color: BLUE, fontWeight: 700 }}>买卖压力 × 可交易筹码 → 边际成交价</span>
            <span style={{ color: INK.text3 }}>· 企业盈利决定长期价值</span>
            <span style={{ color: INK.text3 }}>＋</span>
            <span style={{ color: AMBER, fontWeight: 700 }}>情绪估值</span>
            <span style={{ color: INK.text3 }}>−</span>
            <span style={{ color: '#fbd38d', fontWeight: 700 }}>筹码供给</span>
            <span style={{ color: INK.text3 }}>−</span>
            <span style={{ color: '#94a3b8', fontWeight: 700 }}>税费</span>
            <span className="flex-1" />
            <span style={{ color: INK.text3 }}>买入端还混着：两融（紫）· 分红回购（青）· 国家队（金）</span>
            <span className="num" style={{ color: INK.text3 }}>
              成交额 {(e.getLastGross() * 38).toFixed(0)} 亿/轮
            </span>
          </div>

          {/* 图例：解释画布里的每种颜色，贴着画布排成一行 */}
          <div
            className="flex flex-wrap items-center gap-x-4 gap-y-0.5 rounded-lg border px-3 py-1.5"
            style={{ borderColor: INK.border, background: 'rgba(8,12,20,.6)', color: INK.text3, fontSize: F(10) }}
          >
            <span>
              <span style={{ color: WATER_HI }}>■</span> 蓝＝资金（水位与管路）
            </span>
            <span>
              <span style={{ color: UP }}>■</span> 红涨 <span style={{ color: DOWN }}>■</span> 绿跌（价格线）
            </span>
            <span>涨跌停：主板 ±10% · 创业板/科创板 ±20%</span>
            <span>
              <span style={{ color: VIOLET }}>■</span> 两融 <span style={{ color: TEAL }}>■</span> 分红回购{' '}
              <span style={{ color: GOLD }}>■</span> 国家队
            </span>
            <span>池子越窄＝盘子越小，同样的水浪越大</span>
          </div>
        </div>

        {/* 右侧：控制台（演示模式下在面板内滚动，不撑高舞台；固定间距 + 顶对齐 + 边框贴合内容——
            用 justify-between 均匀铺开的话，屏幕越高组与组的空隙越大，没法看） */}
        <GlassPanel
          className={`flex shrink-0 flex-col p-2.5 ${present ? 'min-h-0 gap-4 self-start overflow-y-auto xl:w-[330px]' : 'gap-2.5 lg:w-[300px]'}`}
        >
          <div>
            <div className="mb-1 font-bold" style={{ color: INK.text2, fontSize: F(12.5) }}>
              货币政策（决定账户水位）
            </div>
            <div className="flex gap-1.5">
              {(['tight', 'neutral', 'loose'] as Policy[]).map((p) => (
                <Chip key={p} on={s.policy === p} onClick={() => setField('policy', p)} size={F(12)}>
                  {p === 'tight' ? '收紧' : p === 'neutral' ? '中性' : '宽松放水'}
                </Chip>
              ))}
            </div>
          </div>
          <div>
            <div className="mb-1 font-bold" style={{ color: '#fcd34d', fontSize: F(12.5) }}>
              国家队 · 汇金（逆周期阀门）
            </div>
            <div className="flex gap-1.5">
              {(['auto', 'on', 'off'] as RescueMode[]).map((m) => (
                <Chip key={m} on={s.rescue === m} onClick={() => setField('rescue', m)} size={F(11.5)}>
                  {m === 'auto' ? '自动' : m === 'on' ? '手动开闸' : '停用'}
                </Chip>
              ))}
            </div>
            <p className="mt-1 leading-relaxed" style={{ color: INK.text3, fontSize: F(10) }}>
              自动 = 上证指数较开盘跌超 4% 就开闸买入。2015 年、2024 年初、2025 年 4 月都发生过，是 A 股独有的逆周期力量。
            </p>
          </div>
          <SliderRow
            label="增量资金入场（买入管）"
            value={s.inflow}
            min={0}
            max={100}
            onChange={(v) => setField('inflow', v)}
            valueText={String(s.inflow)}
            hint="新开户、基金发行、外资……愿意进场买的钱有多少。阀门关了、弹药打光了，这根管子会跟着变细。"
          />
          <SliderRow
            label="两融杠杆（借来的水）"
            value={s.leverage}
            min={0}
            max={100}
            onChange={(v) => setField('leverage', v)}
            valueText={s.leverage === 0 ? '0 · 无杠杆' : String(s.leverage)}
            valueColor={s.leverage >= 70 ? '#c4b5fd' : '#9cc5ff'}
            hint="融资盘跟着指数同向走：涨时借钱加仓，跌时保证金不够被强制卖出。它放大涨、更放大跌。"
          />
          <SliderRow
            label="卖出离场（回流管）"
            value={s.outflow}
            min={0}
            max={100}
            onChange={(v) => setField('outflow', v)}
            valueText={String(s.outflow)}
            hint="获利了结、基金赎回、恐慌抛售……卖出的钱顺着回流管回家，并不会消失。"
          />
          <SliderRow
            label="市场情绪（估值）"
            value={s.sentiment}
            min={-50}
            max={50}
            onChange={(v) => setField('sentiment', v)}
            valueText={`${sentLabel(s.sentiment)} ${s.sentiment > 0 ? '+' : ''}${s.sentiment}`}
            valueColor={sentColor(s.sentiment)}
            hint="不改水量，只改大家愿意为同一池水出多高的价——就是估值。"
          />
          <SliderRow
            label="筹码供给：IPO · 减持 · 解禁"
            value={s.supply}
            min={0}
            max={100}
            onChange={(v) => setField('supply', v)}
            valueText={String(s.supply)}
            hint="两处漏水：IPO·再融资的认购款流向上市公司，减持的钱流向大股东口袋——都不回家。"
          />
        </GlassPanel>
      </div>
    </section>
  )
}
