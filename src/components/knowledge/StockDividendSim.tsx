import { useCallback, useEffect, useId, useReducer, useRef, useState } from 'react'
import {
  BLUE,
  DOWN,
  GOLD,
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
  fmtNum,
} from './sim-primitives'

/* =============================================================================
 * 股票分红机制 · 分红水流模拟器（股票分红 topic 专属，交互与股票涨跌逻辑同一套）
 *
 * 一年一轮，六步走完一遍分红流程（画布底部的时间轴）：
 *   ①经营赚钱 → ②定分红方案 → ③股权登记日 → ④除权除息 → ⑤派息到账 → ⑥填权 / 贴权
 * 三个水箱讲"钱去哪了"：
 *   公司金库（蓝）= 公司赚的钱留下多少；现金分红经红利税漏斗流进股东口袋（金）
 *   你的股票（蓝）= 持股市值；除息参考价下调时计入应收股息，派息后转为税后现金
 *   送转股不出水：只是把股份切细（股数 ×、股价 ÷、市值不变）
 *
 * 模型（示意量级，不是真实数据）：
 *   增速 g = ROE × 留存比例（可持续增长率）；登记日股价 = 上年末股价 × (1 + g)
 *   除权除息价 =（登记日股价 − 每股分红）÷（1 + 送转比例）
 *   年末股价 = 除息价 + 填权力度 × 每股分红（贴权为负）
 *   到手 = 每股分红 × 登记日持股 ×（1 − 红利税：1 个月内 20% / 1 个月–1 年 10% / 1 年以上免）
 * ============================================================================= */

/** 到手现金的水色：金色，和"还在公司里"的蓝水区分开 */
const CASH_HI = '#f8d27c'
const CASH_LO = '#b87712'
const CASH_BACK = '#e3a93c'
const CASH_INK = '#fde68a'

type Holding = 'short' | 'mid' | 'long'
/** A 股红利税按持股期限差别化征收 */
const TAX: Record<Holding, number> = { short: 0.2, mid: 0.1, long: 0 }
const HOLDING_LABEL: Record<Holding, string> = { short: '1 个月内', mid: '1 个月 – 1 年', long: '1 年以上' }

/** 一年的六步。ticks = 该步占几拍（每拍 600ms，一年约 8 秒） */
const PHASES = [
  { key: 'earn', label: '经营赚钱', note: '利润入账', ticks: 3 },
  { key: 'plan', label: '定分红方案', note: '留存 / 分红', ticks: 2 },
  { key: 'record', label: '股权登记日', note: '收盘持有才有份', ticks: 2 },
  { key: 'exdiv', label: '除权除息', note: '股价扣减分红', ticks: 2 },
  { key: 'pay', label: '派息到账', note: '扣税后到账', ticks: 2 },
  { key: 'fill', label: '填权 / 贴权', note: '缺口补回或扩大', ticks: 3 },
] as const

/** 自动播放的速度：每拍多长（一年 14 拍）。慢 ≈ 17 秒一年，中 ≈ 8 秒，快 ≈ 4 秒。
 *  默认用慢——自动走得太快时根本来不及操作；要精确讲解就点时间轴逐步看 */
const SPEEDS = [
  { label: '慢', ms: 1200 },
  { label: '中', ms: 600 },
  { label: '快', ms: 300 },
]

type DivState = {
  /** 0..100 → ROE 4%..30% */
  roe: number
  /** 0..100 → 分红比例 0%..130% */
  payout: number
  /** 0..100 → 每股送转 0..1 股（10 送 0..10） */
  split: number
  holding: Holding
  /** 0..100 → 填权力度 −50%..+100% */
  fill: number
  reinvest: boolean
  playing: boolean
  activePreset: string | null
  /** 十年跑满：时钟停在第 10 年的年末价上，再点播放 = 从头再放 */
  done: boolean
}

interface Preset {
  label: string
  roe: number
  payout: number
  split: number
  holding: Holding
  fill: number
  reinvest: boolean
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const roeOf = (v: number) => 0.04 + (0.26 * v) / 100
const payoutOf = (v: number) => (1.3 * v) / 100
const splitOf = (v: number) => v / 100
const fillOf = (v: number) => -0.5 + (1.5 * v) / 100

/** 用真实量级写预设，这里换算回滑杆刻度 */
const preset = (
  label: string,
  roePct: number,
  payoutPct: number,
  splitRatio: number,
  holding: Holding,
  fillRatio: number,
  reinvest: boolean,
): Preset => ({
  label,
  roe: Math.round(((roePct / 100 - 0.04) / 0.26) * 1000) / 10,
  payout: Math.round((payoutPct / 1.3) * 100) / 100,
  split: Math.round(splitRatio * 100),
  holding,
  fill: Math.round(((fillRatio + 0.5) / 1.5) * 1000) / 10,
  reinvest,
})

const PRESETS: Record<string, Preset> = {
  steady: preset('稳健高股息', 12, 70, 0, 'long', 0.6, true),
  growth: preset('成长留存', 18, 10, 0, 'long', 0.2, false),
  split: preset('高送转', 12, 20, 1, 'long', 0.2, false),
  quick: preset('抢权吃息', 12, 70, 0, 'short', -0.4, false),
  bear: preset('熊市贴权', 10, 60, 0, 'mid', -0.5, false),
  hollow: preset('掏空式分红', 4, 130, 0, 'long', 0, false),
}

const INIT_SHARES = 1000
const INIT_PRICE = 20
const INIT_EPS = 2
const INIT_WEALTH = INIT_SHARES * INIT_PRICE
/** 一轮推演的年数。模型是示意量级，年头一长会发散（再买入的股数按复利滚、贴权情景的股价一路趋近 0），
 *  十年之内数字才站得住。所以跑满十年就停：页面开着不管，数字也不会滚成天文数字 */
const MAX_YEARS = 10

/** 市值水位：相对初始财富的比例压到 0..1（初始 = 半池；涨跌越大压得越狠，永远不会溢出） */
function wealthLevel(ratio: number) {
  const x = ratio - 1
  return clamp(0.5 + 0.5 * Math.sign(x) * (1 - Math.exp(-Math.abs(x) / 0.6)), 0.05, 0.92)
}
/** 现金水位：从空池起步，越多涨得越慢 */
function cashLevel(cash: number) {
  return clamp(0.9 * (1 - Math.exp(-cash / 16000)), 0.03, 0.92)
}
const pct = (v: number, d = 1) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(d)}%`

/* ---------- 画布几何 ---------- */
/* 与股票涨跌逻辑同一套纵向规则：标题贴顶、池子底边固定 */
const VW = 1240
const VH = 600
const TITLE_Y = 24
const TANK_Y = 42
const TANK_H = 348
const INFO_X = 16
const INFO_W = 160
/* 卡片高度与间距让三张卡正好铺到水箱底边（42 + 3×96 + 2×22 = 374），两侧不留一截空白 */
const INFO_H = 96
const INFO_YS = [42, 160, 278]
/* 左右两列读数卡：左列讲公司（利润从哪来、怎么分），右列讲股东（除权价、持仓、回报）。
   每个读数全图只出现一次——随时间看的数在顶部 KPI，这里只放解释画面用的数 */
const SIDE_X = VW - INFO_X - INFO_W
const CO_X = 214
const CO_W = 160
const VALVE_X = 436
const FUNNEL_X = 576
const FUNNEL_W = 84
const POCKET_X = 690
const POCKET_W = 150
const MV_X = 880
const MV_W = 150
const PIPE_Y = 252
const TAX_BOX_Y = 318
/* 池底下两条绕行水路：股息再买入（上）、送转（下） */
const REINVEST_Y = 420
const SPLIT_Y = 446
const TIMELINE_Y = 532

/* ---------- 引擎 ---------- */

function createEngine() {
  const state: DivState = {
    roe: PRESETS.steady.roe,
    payout: PRESETS.steady.payout,
    split: 0,
    holding: 'long',
    fill: 73,
    reinvest: true,
    playing: true,
    activePreset: null,
    done: false,
  }

  const book = { shares: INIT_SHARES, price: INIT_PRICE, eps: INIT_EPS, pocket: 0, reinvested: 0, taxPaid: 0, grossPaid: 0, vault: 0.5 }
  const clock = { year: 1, phase: 0, tick: 0 }
  /** 今年的方案与价格关键点（年初算好）。dps / split / effPo 是"家底约束后实际做得到的"，不是原定方案 */
  const plan = {
    growth: 0,
    eps: 0,
    profit: 0,
    profitU: 0,
    dps: 0,
    split: 0,
    effPo: 0,
    /** 家底约束后方案被打折（口播词要点名） */
    cut: false,
    pRec: 0,
    pEx: 0,
    pFill: 0,
    capacity: 1,
  }
  /** 今年实际发生的流水。vaultOut = 方案落地时从金库划走的量 */
  const flow = { recordShares: INIT_SHARES, gross: 0, tax: 0, net: 0, newShares: 0, vaultOut: 0 }
  /** 年初快照（利润入账之后、任何分红动作之前）。一年的每一步都有后果——划走分红、送转、派息——
      所以跳步骤和改参数都靠"从年初重放一遍"：随时能回到这一年的任何一步，调参数也处处生效 */
  const yearStart = { shares: INIT_SHARES, eps: INIT_EPS, pocket: 0, reinvested: 0, taxPaid: 0, grossPaid: 0, vault: 0.5 }
  const priceHist: number[] = [INIT_PRICE]
  /** 累计税后股息 = 口袋 + 已再买入（再买入的钱也是分到手的，只是没留在口袋） */
  const divHist: number[] = [0]
  const wealthHist: number[] = [INIT_WEALTH]

  /** 年初：今年的利润入账（一年只做一次） */
  const bookProfit = () => {
    plan.profit = book.eps * book.shares
    /* 以初始持仓的利润为 1 个单位（送转不改变利润总额） */
    plan.profitU = plan.profit / (INIT_EPS * INIT_SHARES)
    /* 利润入账，同时扣掉一年的经营消耗 */
    book.vault = clamp(book.vault + 0.05 * plan.profitU - 0.012, 0.04, 0.92)
  }

  /** 按当前参数算今年的方案。dps / split / effPo 是"家底约束后实际做得到的"，不是原定方案 */
  const makePlan = () => {
    const po = payoutOf(state.payout)
    const sp = splitOf(state.split)
    const g = clamp(roeOf(state.roe) * (1 - po), -0.15, 0.5)
    plan.growth = g
    plan.eps = book.eps
    /* 示意性约束：当年利润内的现金分红不动用模拟的旧储备；超出部分受储备约束。
       这是简化教学规则，不代表各地公司法、会计科目或董事会分配政策。 */
    plan.capacity = clamp((book.vault - 0.1) / 0.25, 0, 1)
    plan.effPo = po <= 1 ? po : 1 + (po - 1) * plan.capacity
    /* 送转不是现金分红，不从金库扣水；这里只演示股数与参考价同步调整。
       现实中的送转来源涉及资本公积等会计项目，本模型不模拟其法定来源。 */
    plan.split = sp
    plan.cut = plan.effPo < po - 0.001
    plan.pRec = book.price * (1 + g)
    /* 每股分红最多是登记日股价的一半：除息价不会跌成负数 */
    plan.dps = Math.min(plan.eps * plan.effPo, plan.pRec * 0.5)
    plan.pEx = (plan.pRec - plan.dps) / (1 + plan.split)
    plan.pFill = plan.pEx + (fillOf(state.fill) * plan.dps) / (1 + plan.split)
  }

  /** 方案落地：现金分红从公司金库示意扣除；送转不产生现金流 */
  const takeFromVault = () => {
    const po = payoutOf(state.payout)
    flow.vaultOut =
      0.05 * plan.profitU * Math.min(po, 1) +
      0.05 * plan.profitU * Math.max(0, po - 1) * 2 * plan.capacity
    book.vault = clamp(book.vault - flow.vaultOut, 0.04, 0.92)
  }

  const resetFlow = () => {
    flow.vaultOut = 0
    flow.recordShares = book.shares
    flow.gross = 0
    flow.tax = 0
    flow.net = 0
    flow.newShares = 0
  }

  const startYear = () => {
    resetFlow()
    bookProfit()
    Object.assign(yearStart, {
      shares: book.shares,
      eps: book.eps,
      pocket: book.pocket,
      reinvested: book.reinvested,
      taxPaid: book.taxPaid,
      grossPaid: book.grossPaid,
      vault: book.vault,
    })
    makePlan()
  }

  /** 年末收盘，进入下一年 */
  const rollYear = () => {
    book.price = plan.pFill
    clock.year += 1
    clock.phase = 0
    clock.tick = 0
    startYear()
  }

  /** 把今年从年初重放到第 target 步，停在该步的第 tick 拍。改参数、点时间轴跳步骤都走这里：
      重放一遍，这一步之前发生的事（方案、划走的分红、送转、派息、税）就都按当前参数重新算过，
      所以在"派息到账"这一步改持股期限，税额也会跟着变 */
  const gotoPhase = (target: number, tick: number) => {
    const t = clamp(Math.round(target), 0, PHASES.length - 1)
    Object.assign(book, yearStart)
    resetFlow()
    clock.phase = 0
    clock.tick = 0
    makePlan()
    for (let p = 1; p <= t; p++) {
      clock.phase = p
      enterPhase(p)
    }
    clock.phase = t
    clock.tick = clamp(tick, 0, PHASES[t].ticks)
  }

  /** 改参数后立刻生效：今年原地重放，仍停在当前步骤的第几拍 */
  const replan = () => gotoPhase(clock.phase, clock.tick)

  /** 点时间轴：跳到今年某一步的开头。暂停与否由界面决定 */
  const jumpTo = (phase: number) => {
    state.done = false
    gotoPhase(phase, 0)
  }

  const enterPhase = (p: number) => {
    clock.tick = 0
    if (p === 1) {
      takeFromVault()
    } else if (p === 3) {
      /* 除权除息：股数变多、每股收益摊薄 */
      book.shares *= 1 + plan.split
      book.eps = (book.eps * (1 + plan.growth)) / (1 + plan.split)
    } else if (p === 4) {
      flow.gross = plan.dps * flow.recordShares
      flow.tax = flow.gross * TAX[state.holding]
      flow.net = flow.gross - flow.tax
      book.taxPaid += flow.tax
      book.grossPaid += flow.gross
      if (state.reinvest && flow.net > 0) {
        flow.newShares = flow.net / plan.pEx
        book.shares += flow.newShares
        book.reinvested += flow.net
      } else {
        book.pocket += flow.net
      }
    }
  }

  /** 往三条走势线里记一拍 */
  const record = () => {
    const p = priceNow()
    const w = totalWealth()
    for (const [h, v] of [
      [priceHist, p],
      [divHist, book.pocket + book.reinvested],
      [wealthHist, w],
    ] as [number[], number][]) {
      h.push(v)
      if (h.length > 60) h.shift()
    }
  }

  const tick = () => {
    if (state.done) return
    clock.tick += 1
    if (clock.tick >= PHASES[clock.phase].ticks) {
      if (clock.phase === PHASES.length - 1) {
        /* 十年跑满：停在第 10 年的年末价上（tick 留在这一拍的末尾，股价正好是年末价），不再进入下一年 */
        if (clock.year >= MAX_YEARS) {
          state.done = true
          state.playing = false
          record()
          return
        }
        rollYear()
      } else clock.phase += 1
      enterPhase(clock.phase)
    }
    record()
  }

  const lerp = (a: number, b: number, t: number) => a + (b - a) * t
  /** 当前展示用股价：在每一步的关键点之间线性过渡（水箱另有 rAF 平滑） */
  const priceNow = () => {
    const t = clamp(clock.tick / PHASES[clock.phase].ticks, 0, 1)
    if (clock.phase === 0) return lerp(book.price, plan.pRec, t)
    if (clock.phase <= 2) return plan.pRec
    if (clock.phase === 3) return lerp(plan.pRec, plan.pEx, t)
    if (clock.phase === 4) return plan.pEx
    return lerp(plan.pEx, plan.pFill, t)
  }
  /** 除权那一步里股数随股价同步过渡，市值才不会凭空跳一下 */
  const sharesNow = () => {
    if (clock.phase < 3) return book.shares
    if (clock.phase === 3) {
      return flow.recordShares * (1 + plan.split * clamp(clock.tick / PHASES[3].ticks, 0, 1))
    }
    return book.shares
  }
  const marketValue = () => sharesNow() * priceNow()
  /** 除息价逐步下调时，将同额应收股息计入资产；派息后转为税后现金。 */
  const dividendReceivable = () => {
    if (clock.phase !== 3) return 0
    const progress = clamp(clock.tick / PHASES[3].ticks, 0, 1)
    return plan.dps * flow.recordShares * progress
  }
  const totalWealth = () => marketValue() + book.pocket + dividendReceivable()

  /** 账本、时钟、走势线回到第 1 年年初（不动参数） */
  const restore = () => {
    book.shares = INIT_SHARES
    book.price = INIT_PRICE
    book.eps = INIT_EPS
    book.pocket = 0
    book.reinvested = 0
    book.taxPaid = 0
    book.grossPaid = 0
    book.vault = 0.5
    clock.year = 1
    clock.phase = 0
    clock.tick = 0
    for (const [h, v] of [
      [priceHist, INIT_PRICE],
      [divHist, 0],
      [wealthHist, INIT_WEALTH],
    ] as [number[], number][]) {
      h.length = 0
      h.push(v)
    }
  }

  const reset = () => {
    restore()
    state.roe = PRESETS.steady.roe
    state.payout = PRESETS.steady.payout
    state.split = 0
    state.holding = 'long'
    state.fill = 73
    state.reinvest = true
    state.activePreset = null
    state.done = false
    startYear()
  }

  /** 保留当前参数和情景，从第 1 年重新推演并继续播放：跑完十年后的"再放一遍"，以及跑满后改参数 */
  const restart = () => {
    restore()
    state.done = false
    state.playing = true
    startYear()
  }

  const applyPreset = (key: string) => {
    const p = PRESETS[key]
    if (!p) return
    state.roe = p.roe
    state.payout = p.payout
    state.split = p.split
    state.holding = p.holding
    state.fill = p.fill
    state.reinvest = p.reinvest
    state.activePreset = key
    state.playing = true
    /* 换情景要马上看到：十年已经跑满的从头再放；否则今年原地重放，新情景在当前这一步立刻生效 */
    if (state.done) restart()
    else gotoPhase(clock.phase, clock.tick)
  }

  /* 第一年的方案要在第一拍之前就算好，否则年初没有目标价 */
  startYear()

  return {
    state,
    book,
    clock,
    plan,
    flow,
    priceHist,
    divHist,
    wealthHist,
    tick,
    replan,
    jumpTo,
    reset,
    restart,
    applyPreset,
    priceNow,
    sharesNow,
    marketValue,
    dividendReceivable,
    totalWealth,
    clearPreset: () => {
      state.activePreset = null
    },
  }
}

type Engine = ReturnType<typeof createEngine>

/* ---------- 主组件 ---------- */

export interface StockDividendSimProps {
  /** 演示模式：页面层把宿主钉满视口，这里负责放大字号 */
  present?: boolean
  onTogglePresent?: () => void
}

export function StockDividendSim({ present = false, onTogglePresent }: StockDividendSimProps) {
  const engineRef = useRef<Engine | null>(null)
  if (!engineRef.current) engineRef.current = createEngine()
  const e = engineRef.current
  const [, force] = useReducer((x: number) => x + 1, 0)
  const uid = useId().replace(/:/g, '')
  /* 播放速度是界面偏好，不属于引擎：换情景、重置都保留 */
  const [speed, setSpeed] = useState(0)

  /* 每拍 SPEEDS[speed].ms：推进一步流程 */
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
  const p = e.plan
  const f = e.flow
  const phase = e.clock.phase
  const price = e.priceNow()
  const shares = e.sharesNow()
  const mv = e.marketValue()
  const receivable = e.dividendReceivable()
  const total = e.totalWealth()
  const po = payoutOf(s.payout)
  const fi = fillOf(s.fill)
  const noDiv = p.dps < 0.005
  const dividendYield = p.pRec > 0 ? (p.dps / p.pRec) * 100 : 0
  /* 金额口径（比率在阀门和滑杆上）：今年派现总额、其中动用老本的部分、留在公司的利润。
     家底约束把方案打折后，"留存"按实际留下的钱算，和原定的分红比例对不上才是对的 */
  const grossTotal = p.dps * f.recordShares
  const legacy = Math.max(0, grossTotal - p.profit)
  const retainedAmt = Math.max(0, p.profit - grossTotal)
  /* 年化回报：已经走过的年数（不足一年按一年算，年化 = 累计） */
  const elapsed =
    e.clock.year - 1 +
    (PHASES.slice(0, phase).reduce((a, ph) => a + ph.ticks, 0) + e.clock.tick) / PHASES.reduce((a, ph) => a + ph.ticks, 0)
  const ann = (Math.pow(Math.max(total, 1) / INIT_WEALTH, 1 / Math.max(1, elapsed)) - 1) * 100
  const pipeW = noDiv ? 1.5 : 3 + 14 * Math.min(1, po / 0.7)
  /* 哪几段管子在流水 */
  const flowing = !noDiv && phase >= 1 && phase <= 4
  const F = (n: number) => (present ? Math.round(n * 1.18) : n)

  const setField = useCallback(
    <K extends keyof DivState>(k: K, v: DivState[K]) => {
      e.state[k] = v
      e.clearPreset()
      /* 十年已跑满：新参数只在重新推演时才有意义，保留参数从头再放 */
      if (e.state.done) e.restart()
      else e.replan()
      force()
    },
    [e],
  )

  const prevPrice = e.priceHist.length > 1 ? e.priceHist[e.priceHist.length - 2] : price
  const priceColor = price > prevPrice + 0.001 ? UP : price < prevPrice - 0.001 ? DOWN : INK.text2
  const priceChg = (price / INIT_PRICE - 1) * 100
  const totalChg = (total / INIT_WEALTH - 1) * 100
  const mvChg = (mv / INIT_WEALTH - 1) * 100
  /* 除息缺口：除权前的市值水位（除权那一步和之后一年里画出来） */
  const showGap = phase >= 3 && (p.dps > 0.005 || p.split > 0)
  const gapY = TANK_Y + TANK_H - wealthLevel((f.recordShares * p.pRec) / INIT_WEALTH) * TANK_H
  const gapLabelOnLine = gapY >= TANK_Y + 104
  /* 市值相对除息前：负 = 缺口还没补完，回到 0 = 填满权 */
  const vsPreEx = (mv / (f.recordShares * p.pRec) - 1) * 100
  /* 送得出 0.5 股以上才算"有送转"（家底约束后可能只剩零头） */
  const hasSplit = p.split >= 0.05
  /* 水箱读数挂哪边：水位低时池底那行字会压在波带上，改挂到标题下面（口袋在"再买入"模式下几乎一直是空的） */
  const readY = (level: number) => (level < 0.3 ? TANK_Y + 66 : TANK_Y + TANK_H - 20)
  const vaultY = readY(e.book.vault)
  const pocketLevel = cashLevel(e.book.pocket)
  const pocketY = readY(pocketLevel)
  const mvLevel = wealthLevel(mv / INIT_WEALTH)
  const mvY = readY(mvLevel)

  /* 读数卡：标题 / 大字 / 两行注解。teal = 点亮成"送转"样式 */
  const infoCard = (c: {
    x: number
    y: number
    k: string
    v: string
    s1: string
    s2: string
    teal?: boolean
    vColor?: string
  }) => (
    <g key={`${c.x}-${c.k}`}>
      <rect
        x={c.x}
        y={c.y}
        width={INFO_W}
        height={INFO_H}
        rx={9}
        fill={c.teal ? 'rgba(79,209,197,.08)' : 'rgba(15,21,33,.72)'}
        stroke={c.teal ? 'rgba(79,209,197,.4)' : INK.border2}
        strokeWidth={1.2}
        strokeDasharray={c.teal ? '4 3' : undefined}
      />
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
      aria-label="股票分红机制 · 分红水流模拟"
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
            /* 十年跑满后，这一键 = 保留当前参数和情景，从头再放一遍 */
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
        {/* 左侧：分红水路舞台 */}
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {/* 关键数字：随时间看的四个数，各配一条走势线。画布里不再重复它们（同一个读数只出现一次） */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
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
              <Sparkline data={e.priceHist} color={INK.text2} h={F(22)} />
            </GlassPanel>
            <GlassPanel className="flex flex-col px-2.5 py-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span style={{ color: INK.text3, fontSize: F(10) }}>股息率</span>
                <span className="num" style={{ color: INK.text3, fontSize: F(10) }}>
                  每股分红 {p.dps.toFixed(2)} 元 · 税前
                </span>
              </div>
              <div className="num mt-0.5 font-bold" style={{ color: noDiv ? INK.text2 : CASH_INK, fontSize: F(17) }}>
                {dividendYield.toFixed(1)}%
              </div>
              <div style={{ color: INK.text3, fontSize: F(9.5), height: F(22), lineHeight: `${F(22)}px` }}>
                每股分红 ÷ 股权登记日股价
              </div>
            </GlassPanel>
            <GlassPanel className="flex flex-col px-2.5 py-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span style={{ color: INK.text3, fontSize: F(10) }}>累计股息</span>
                <span className="num" style={{ color: e.book.taxPaid > 0.5 ? '#ffb3b3' : INK.text3, fontSize: F(10) }}>
                  税后 · {e.book.taxPaid > 0.5 ? `累计缴税 ${fmtNum(e.book.taxPaid)}` : '免税'}
                </span>
              </div>
              <div className="num mt-0.5 font-bold" style={{ color: CASH_INK, fontSize: F(17) }}>
                {fmtNum(e.book.pocket + e.book.reinvested)} 元
              </div>
              <Sparkline data={e.divHist} color={CASH_BACK} h={F(22)} />
            </GlassPanel>
            <GlassPanel className="flex flex-col px-2.5 py-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span style={{ color: INK.text3, fontSize: F(10) }}>总资产</span>
                <span className="num" style={{ color: totalChg > 0.05 ? UP : totalChg < -0.05 ? DOWN : INK.text3, fontSize: F(10), fontWeight: 700 }}>
                  较初始 {pct(totalChg / 100)}
                </span>
              </div>
              <div className="num mt-0.5 font-bold" style={{ color: INK.text, fontSize: F(17) }}>
                {fmtNum(total)} 元
              </div>
              {receivable > 0.5 ? (
                <div style={{ color: INK.text3, fontSize: F(9.5), height: F(22), lineHeight: `${F(22)}px` }}>
                  含应收股息 {fmtNum(receivable)} 元
                </div>
              ) : (
                <Sparkline data={e.wealthHist} color={totalChg >= 0 ? UP : DOWN} h={F(22)} />
              )}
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
              aria-label="公司利润经分红水路流入股东口袋的示意图：公司金库、红利税漏斗、到手现金与持股市值三个水箱，底部为一年六步的分红流程"
            >
              <defs>
                <marker id={`${uid}-a-blue`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={BLUE} />
                </marker>
                <marker id={`${uid}-a-gold`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={GOLD} />
                </marker>
                <marker id={`${uid}-a-grey`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill="#94a3b8" />
                </marker>
                <marker id={`${uid}-a-teal`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill="#4fd1c5" />
                </marker>
              </defs>

              {/* ---- 区域标题 ---- */}
              <text x={INFO_X} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                ① 公司：钱从哪来
              </text>
              <text x={396} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                ② 分红水路：公司 → 股东
              </text>
              <text x={POCKET_X} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                ③ 到你手上：口袋与股票
              </text>
              <text x={VW - 10} y={TITLE_Y} fill={UP} fontSize={11} fontWeight={700} textAnchor="end" className="num">
                {s.done ? '十年推演完成' : `第 ${e.clock.year} 年 · ${PHASES[phase].label}`}
              </text>

              {/* ---- 左列读数卡：公司 ---- */}
              {[
                {
                  y: INFO_YS[0],
                  k: '今年利润',
                  v: `+${fmtNum(p.profit)} 元`,
                  s1: `每股收益 ${p.eps.toFixed(2)} 元`,
                  s2: `增速 ${(p.growth * 100).toFixed(1)}%`,
                },
                {
                  y: INFO_YS[1],
                  k: '利润去向',
                  v: `留存 ${fmtNum(retainedAmt)} 元`,
                  s1: '留在公司再投资',
                  s2: `占今年利润 ${Math.round((retainedAmt / p.profit) * 100)}%`,
                },
              ].map((c) => infoCard({ x: INFO_X, ...c }))}
              {/* 送转：不出水的"分饼"，今年送得出才点亮 */}
              {infoCard({
                x: INFO_X,
                y: INFO_YS[2],
                k: '送转股',
                v: hasSplit ? `10 送 ${Math.round(p.split * 10)}` : s.split > 0 ? '家底不够 · 送不出' : '今年不送转',
                s1: hasSplit ? `股数 ×${(1 + p.split).toFixed(1)} · 股价 ÷${(1 + p.split).toFixed(1)}` : '股数 ×、股价 ÷',
                s2: '市值一分不变',
                teal: hasSplit,
                vColor: hasSplit ? INK.text : INK.text3,
              })}

              {/* ---- 利润入账：经营利润 → 公司金库 ---- */}
              <path
                d={`M${INFO_X + INFO_W} ${INFO_YS[0] + INFO_H / 2} H${CO_X}`}
                stroke={phase === 0 ? BLUE : 'rgba(148,163,184,.4)'}
                strokeWidth={5}
                fill="none"
                opacity={0.9}
                markerEnd={`url(#${uid}-a-blue)`}
                className={phase === 0 ? 'sf-flow' : undefined}
              />

              {/* ---- 公司金库 ---- */}
              <Tank
                x={CO_X}
                y={TANK_Y}
                w={CO_W}
                h={TANK_H}
                level={e.book.vault}
                id={`${uid}-co`}
                ripples={[{ x: CO_X + 34, size: 26, strength: phase === 0 ? 0.9 : 0 }]}
              />
              <text x={CO_X + 14} y={TANK_Y + 26} fill={INK.text} fontSize={14} fontWeight={700} {...HALO}>
                公司金库
              </text>
              <text x={CO_X + 14} y={TANK_Y + 44} fill={INK.text3} fontSize={10.5} {...HALO}>
                留存收益 · 再投资的本钱
              </text>
              <text x={CO_X + 14} y={vaultY} fill="#dff1ff" fontSize={13} fontWeight={700} {...HALO}>
                留存水位 {Math.round(e.book.vault * 100)}%
              </text>
              <text x={CO_X + 14} y={vaultY + 14} fill={INK.text3} fontSize={10} {...HALO}>
                赚的钱留多少在公司里
              </text>

              {/* ---- 分红水路：金库 → 分红阀门 → 红利税漏斗 → 口袋 ---- */}
              <path
                d={`M${CO_X + CO_W} ${PIPE_Y} H${FUNNEL_X}`}
                stroke={noDiv ? 'rgba(148,163,184,.35)' : BLUE}
                strokeWidth={pipeW}
                fill="none"
                opacity={0.85}
                className={flowing ? 'sf-flow' : undefined}
              />
              {/* 分红阀门 */}
              <path
                d={`M${VALVE_X - 12} ${PIPE_Y - 12} L${VALVE_X} ${PIPE_Y} L${VALVE_X - 12} ${PIPE_Y + 12} Z M${VALVE_X + 12} ${PIPE_Y - 12} L${VALVE_X} ${PIPE_Y} L${VALVE_X + 12} ${PIPE_Y + 12} Z`}
                fill={noDiv ? '#556070' : BLUE}
                stroke="rgba(6,9,16,.9)"
                strokeWidth={1.5}
              />
              <text x={VALVE_X} y={PIPE_Y - 24} textAnchor="middle" fill={INK.text} fontSize={11} fontWeight={700}>
                分红阀门 · {Math.round(po * 100)}%
              </text>
              <text x={VALVE_X} y={PIPE_Y + 34} textAnchor="middle" fill={noDiv ? INK.text3 : legacy > 0.5 ? '#ffb3b3' : INK.text2} fontSize={10.5} className="num">
                {noDiv ? '今年不派现金' : `派现 ${fmtNum(grossTotal)} 元 · ${legacy > 0.5 ? '含老本' : '税前'}`}
              </text>
              {/* 红利税漏斗 */}
              <path
                d={`M${FUNNEL_X} ${PIPE_Y - 24} H${FUNNEL_X + FUNNEL_W} L${FUNNEL_X + FUNNEL_W - 26} ${PIPE_Y + 24} H${FUNNEL_X + 26} Z`}
                fill="rgba(148,163,184,.10)"
                stroke={INK.border2}
                strokeWidth={1.2}
                strokeLinejoin="round"
              />
              <text x={FUNNEL_X + FUNNEL_W / 2} y={PIPE_Y - 34} textAnchor="middle" fill={TAX[s.holding] > 0 ? '#ffb3b3' : INK.text3} fontSize={10.5} fontWeight={700}>
                红利税 {Math.round(TAX[s.holding] * 100)}%
              </text>
              {/* 漏出的税 */}
              <path
                d={`M${FUNNEL_X + FUNNEL_W / 2} ${PIPE_Y + 24} V${TAX_BOX_Y}`}
                stroke={phase === 4 && f.tax > 0 ? '#94a3b8' : 'rgba(148,163,184,.3)'}
                strokeWidth={2}
                fill="none"
                className={phase === 4 && f.tax > 0 ? 'sf-flow-slow' : undefined}
                markerEnd={`url(#${uid}-a-grey)`}
              />
              <rect x={FUNNEL_X + 6} y={TAX_BOX_Y} width={FUNNEL_W - 12} height={48} rx={8} fill="rgba(8,13,22,.72)" stroke={INK.border2} strokeWidth={1.2} />
              <text x={FUNNEL_X + FUNNEL_W / 2} y={TAX_BOX_Y + 20} textAnchor="middle" fill={f.tax > 0 ? '#ffb3b3' : INK.text3} fontSize={10.5} fontWeight={700} className="num">
                {f.tax > 0 ? `缴税 −${fmtNum(f.tax)} 元` : '免税'}
              </text>
              <text x={FUNNEL_X + FUNNEL_W / 2} y={TAX_BOX_Y + 35} textAnchor="middle" fill={INK.text3} fontSize={9.5}>
                本年红利税
              </text>
              {/* 漏斗之后：已经是税后现金，换成金色 */}
              <path
                d={`M${FUNNEL_X + FUNNEL_W} ${PIPE_Y} H${POCKET_X}`}
                stroke={noDiv ? 'rgba(148,163,184,.35)' : CASH_BACK}
                strokeWidth={pipeW}
                fill="none"
                opacity={0.9}
                className={flowing ? 'sf-flow' : undefined}
              />

              {/* ---- 你的口袋 ---- */}
              <Tank
                x={POCKET_X}
                y={TANK_Y}
                w={POCKET_W}
                h={TANK_H}
                level={cashLevel(e.book.pocket)}
                id={`${uid}-cash`}
                hi={CASH_HI}
                lo={CASH_LO}
                back={CASH_BACK}
                ripples={[{ x: POCKET_X + 30, size: 26, strength: phase === 4 && !noDiv && !s.reinvest ? 1 : 0 }]}
              />
              <text x={POCKET_X + 14} y={TANK_Y + 26} fill={CASH_INK} fontSize={14} fontWeight={700} {...HALO}>
                你的口袋
              </text>
              <text x={POCKET_X + 14} y={TANK_Y + 44} fill={INK.text3} fontSize={10.5} {...HALO}>
                到手现金 · 税后
              </text>
              <text x={POCKET_X + 14} y={pocketY} fill="#fff3c4" fontSize={13} fontWeight={700} className="num" {...HALO}>
                本年到手 +{fmtNum(f.net)} 元
              </text>
              <text x={POCKET_X + 14} y={pocketY + 14} fill={INK.text3} fontSize={10} {...HALO}>
                {s.reinvest ? `已再买入 ${fmtNum(e.book.reinvested)} 元` : '真正离开公司、属于你的钱'}
              </text>

              {/* ---- 股息再买入：口袋 → 股票（从池底绕过去） ---- */}
              {s.reinvest && (
                <>
                  <path
                    d={`M${POCKET_X + POCKET_W / 2} ${TANK_Y + TANK_H} V${REINVEST_Y} H${MV_X + 38} V${TANK_Y + TANK_H}`}
                    stroke={CASH_BACK}
                    strokeWidth={4}
                    fill="none"
                    strokeLinejoin="round"
                    opacity={0.55}
                    markerEnd={`url(#${uid}-a-gold)`}
                    className={phase === 4 && !noDiv ? 'sf-flow' : undefined}
                  />
                  <text
                    x={(POCKET_X + POCKET_W / 2 + MV_X + 38) / 2}
                    y={REINVEST_Y - 8}
                    textAnchor="middle"
                    fill={CASH_INK}
                    fontSize={10}
                    fontWeight={700}
                  >
                    股息再买入
                  </text>
                </>
              )}

              {/* ---- 送转股：钱不出公司，只把股份切细（也在池底绕，走在再买入那条的下面） ---- */}
              {hasSplit && (
                <>
                  <path
                    d={`M${CO_X + CO_W / 2} ${TANK_Y + TANK_H} V${SPLIT_Y} H${MV_X + MV_W - 38} V${TANK_Y + TANK_H}`}
                    stroke="rgba(79,209,197,.75)"
                    strokeWidth={2}
                    strokeDasharray="6 6"
                    fill="none"
                    strokeLinejoin="round"
                    className={phase === 3 ? 'sf-flow-slow' : undefined}
                    markerEnd={`url(#${uid}-a-teal)`}
                  />
                  <text x={500} y={SPLIT_Y - 8} textAnchor="middle" fill={INK.text3} fontSize={10}>
                送转不产生现金流：股数与参考价同步调整
                  </text>
                </>
              )}

              {/* ---- 你的股票（市值） ---- */}
              <Tank
                x={MV_X}
                y={TANK_Y}
                w={MV_W}
                h={TANK_H}
                level={wealthLevel(mv / INIT_WEALTH)}
                id={`${uid}-mv`}
                ripples={[{ x: MV_X + MV_W / 2, size: 26, strength: phase === 5 && fi > 0.05 ? Math.min(1, fi) : 0 }]}
              />
              {/* 除息缺口线：除息前的市值水位。水涨得太高、线贴到标题时，标注改挂到池子右上角 */}
              {showGap && (
                <>
                  <line
                    x1={MV_X + 6}
                    x2={MV_X + MV_W - 6}
                    y1={gapY}
                    y2={gapY}
                    stroke="rgba(255,93,93,.75)"
                    strokeWidth={1.2}
                    strokeDasharray="5 4"
                  />
                  <text
                    x={MV_X + MV_W - 10}
                    y={gapLabelOnLine ? gapY - 5 : TANK_Y + 62}
                    textAnchor="end"
                    fill="#ffb3b3"
                    fontSize={9.5}
                    fontWeight={700}
                    {...HALO}
                  >
                    {gapLabelOnLine ? '除息前' : '┄ 除息前'}
                  </text>
                </>
              )}
              <text x={MV_X + 14} y={TANK_Y + 26} fill={INK.text} fontSize={14} fontWeight={700} {...HALO}>
                你的股票
              </text>
              <text x={MV_X + 14} y={TANK_Y + 44} fill={INK.text3} fontSize={10.5} {...HALO}>
                市值 = 持股 × 股价
              </text>
              <text x={MV_X + 14} y={mvY} fill="#dff1ff" fontSize={13} fontWeight={700} className="num" {...HALO}>
                市值 {fmtNum(mv)} 元
              </text>
              {/* 缺口进度：除息后市值相对除息前的变化，回到 0 = 填满权 */}
              <text
                x={MV_X + 14}
                y={mvY + 14}
                fill={showGap ? (vsPreEx > 0.05 ? UP : vsPreEx < -0.05 ? '#ffb3b3' : INK.text2) : INK.text3}
                fontSize={10}
                className="num"
                {...HALO}
              >
                {showGap ? `较除息前 ${pct(vsPreEx / 100)}` : `较初始 ${pct(mvChg / 100)}`}
              </text>

              {/* ---- 右列读数卡：股东 ---- */}
              {[
                {
                  y: INFO_YS[0],
                  k: '除权除息价',
                  v: `${p.pEx.toFixed(2)} 元`,
                  s1: `股权登记日 ${p.pRec.toFixed(2)} 元`,
                  s2: `年末 ${p.pFill.toFixed(2)} 元`,
                },
                {
                  y: INFO_YS[1],
                  k: '你的持仓',
                  v: `${fmtNum(shares)} 股`,
                  s1: `初始 ${fmtNum(INIT_SHARES)} 股`,
                  s2: `成本 ${fmtNum(INIT_WEALTH)} 元`,
                },
                {
                  y: INFO_YS[2],
                  k: '年化回报',
                  v: pct(ann / 100),
                  s1: `已走过 ${elapsed.toFixed(1)} 年`,
                  s2: s.reinvest ? '分红已再买入' : '分红落袋 · 未再投入',
                  vColor: ann > 0.05 ? UP : ann < -0.05 ? DOWN : INK.text,
                },
              ].map((c) => infoCard({ x: SIDE_X, ...c }))}

              {/* ---- 当前正在发生的一步：给对应的水箱描一圈光 ---- */}
              {(
                [
                  { ph: 0, x: CO_X, w: CO_W },
                  { ph: 1, x: CO_X, w: CO_W },
                  { ph: 3, x: MV_X, w: MV_W },
                  { ph: 4, x: POCKET_X, w: POCKET_W },
                  { ph: 5, x: MV_X, w: MV_W },
                ] as { ph: number; x: number; w: number }[]
              )
                .filter((it) => it.ph === phase)
                .map((it) => (
                  <rect
                    key={it.ph}
                    x={it.x - 4}
                    y={TANK_Y - 4}
                    width={it.w + 8}
                    height={TANK_H + 8}
                    rx={11}
                    fill="none"
                    stroke={BLUE}
                    strokeWidth={1.5}
                    opacity={0.75}
                  />
                ))}

              {/* ---- 一年六步：分红流程时间轴。每一步都能点：跳过去并暂停 ---- */}
              <text x={INFO_X} y={TIMELINE_Y - 32} fill={INK.text2} fontSize={11} fontWeight={700} letterSpacing="1">
                分红机制 · 一年走一遍
              </text>
              <text x={160} y={TIMELINE_Y - 32} fill={INK.text3} fontSize={9.5}>
                点任意一步：跳过去并暂停
              </text>
              <line
                x1={70}
                x2={VW - 70}
                y1={TIMELINE_Y}
                y2={TIMELINE_Y}
                stroke={INK.border2}
                strokeWidth={1.5}
              />
              {PHASES.map((ph, i) => {
                const x = 70 + (i * (VW - 140)) / (PHASES.length - 1)
                const active = i === phase
                const done = i < phase
                const jump = () => {
                  /* 手动跳步骤：引擎把今年重放到这一步的开头，界面同时暂停，看完再按播放从这里继续 */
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
            <span style={{ color: INK.text3 }}>每股分红 =</span>
            <span style={{ color: BLUE, fontWeight: 700 }}>每股收益 × 分红比例</span>
            <span style={{ color: INK.text3 }}>·</span>
            <span style={{ color: INK.text3 }}>除息价 =</span>
            <span style={{ color: '#ffb3b3', fontWeight: 700 }}>（股价 − 每股分红）÷（1 + 送转）</span>
            <span style={{ color: INK.text3 }}>·</span>
            <span style={{ color: INK.text3 }}>到手 =</span>
            <span style={{ color: CASH_INK, fontWeight: 700 }}>分红 ×（1 − 红利税）</span>
            <span className="flex-1" />
            <span style={{ color: INK.text3 }}>增速 = ROE × 留存比例</span>
          </div>

          {/* 图例 */}
          <div
            className="flex flex-wrap items-center gap-x-4 gap-y-0.5 rounded-lg border px-3 py-1.5"
            style={{ borderColor: INK.border, background: 'rgba(8,12,20,.6)', color: INK.text3, fontSize: F(10) }}
          >
            <span>
              <span style={{ color: BLUE }}>■</span> 蓝 = 还在公司里的钱（利润 / 市值）
            </span>
            <span>
              <span style={{ color: CASH_INK }}>■</span> 金 = 已到手的现金
            </span>
            <span>
              <span style={{ color: UP }}>■</span> 红涨 <span style={{ color: DOWN }}>■</span> 绿跌
            </span>
            <span>
              <span style={{ color: '#4fd1c5' }}>┄</span> 送转不出水：股数 ×、股价 ÷、市值不变
            </span>
          </div>
        </div>

        {/* 右侧：控制台（演示模式固定间距 + 顶对齐 + 边框贴合内容，不用 justify-between 均匀铺满列高——屏幕越高空隙越大） */}
        <GlassPanel
          className={`flex shrink-0 flex-col p-2.5 ${present ? 'min-h-0 gap-4 self-start overflow-y-auto xl:w-[330px]' : 'gap-2.5 lg:w-[300px]'}`}
        >
          <SliderRow
            label="赚钱能力 ROE"
            value={s.roe}
            min={0}
            max={100}
            onChange={(v) => setField('roe', v)}
            valueText={`${(roeOf(s.roe) * 100).toFixed(0)}%`}
            hint="净资产收益率：每 100 元家当一年赚多少。增速 = ROE × 留存比例——钱留在公司能不能越滚越多，就看它。"
          />
          <SliderRow
            label="分红比例"
            value={s.payout}
            min={0}
            max={100}
            onChange={(v) => setField('payout', v)}
            valueText={`${Math.round(po * 100)}%${po > 1 ? ' · 分老本' : ''}`}
            valueColor={po > 1 ? '#ffb3b3' : undefined}
            hint="当年利润拿多少分给股东。超过 100% 表示分红超过本年利润，可能动用以前年度留存收益；是否可持续还要看现金流与经营情况。"
          />
          <SliderRow
            label="送转比例"
            value={s.split}
            min={0}
            max={100}
            onChange={(v) => setField('split', v)}
            valueText={`10 送 ${Math.round(p.split * 10)}`}
            hint="每 10 股送转几股。示意股数变多、参考价同比下调，总市值不变；本模型不模拟送转所需的会计来源。"
          />
          <div>
            <div className="mb-1 font-bold" style={{ color: INK.text2, fontSize: 12.5 }}>
              持股期限（决定红利税）
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(['short', 'mid', 'long'] as Holding[]).map((h) => (
                <Chip key={h} on={s.holding === h} onClick={() => setField('holding', h)} size={11.5} tone="amber">
                  {HOLDING_LABEL[h]} · {TAX[h] > 0 ? `税 ${Math.round(TAX[h] * 100)}%` : '免税'}
                </Chip>
              ))}
            </div>
            <p className="mt-1 leading-relaxed" style={{ color: INK.text3, fontSize: 10.5 }}>
              A 股红利税按持股期限差别化征收：分红先税后到账，拿得越久交得越少。
            </p>
          </div>
          <SliderRow
            label="除息后的市场买盘"
            value={s.fill}
            min={0}
            max={100}
            onChange={(v) => setField('fill', v)}
            valueText={fi > 0.02 ? `填权 ${Math.round(fi * 100)}%` : fi < -0.02 ? `贴权 ${Math.round(-fi * 100)}%` : '中性'}
            valueColor={fi > 0.02 ? UP : fi < -0.02 ? DOWN : undefined}
            hint="除息留下的缺口，之后一年买盘补回多少。补 = 填权，不补反跌 = 贴权。"
          />
          <div>
            <div className="mb-1 font-bold" style={{ color: INK.text2, fontSize: 12.5 }}>
              股息用途
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Chip on={!s.reinvest} onClick={() => setField('reinvest', false)} size={11.5}>
                落袋为安
              </Chip>
              <Chip on={s.reinvest} onClick={() => setField('reinvest', true)} size={11.5}>
                再买入（复利）
              </Chip>
            </div>
            <p className="mt-1 leading-relaxed" style={{ color: INK.text3, fontSize: 10.5 }}>
              把到手的分红按除息价再买入，明年的分红按更多股数算——雪球就是这么滚起来的。
            </p>
          </div>
          <div
            className="rounded-lg border px-2.5 py-2 leading-relaxed"
            style={{ borderColor: INK.border, color: INK.text3, fontSize: 10 }}
          >
            分红本身不创造价值：除息那一刻市值等额下降。
            <br />
            真正让你变富的是公司持续赚钱——留存的变成增长，分出的变成现金。
          </div>
        </GlassPanel>
      </div>
    </section>
  )
}
