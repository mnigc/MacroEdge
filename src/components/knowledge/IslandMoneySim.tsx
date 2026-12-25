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
  useSmoothed,
  waveAt,
} from './sim-primitives'

/* =============================================================================
 * 货币创造 · 金匠银行模拟器（money-creation topic 专属，交互与另外五台同一套）
 *
 * 叙事主线：比钱更早诞生的，是银行。
 *   人们的金子   = 真实财富（积蓄；金堆高度 = 存进金库的储蓄）
 *   金匠的金库   = 银行的前身：替人保管金子，开出收据作凭证
 *   收据当钱花   = 钱诞生了！收据能兑真金，所以大家拿它当钱付款
 *   金匠的秘密   = 历史类比：可兑付收据发行量可能超过金库中的金子
 *   贷款创造存款 = 现代银行贷款时通常同时在借款人账户记入存款
 *   央行基础货币 = 现金与银行准备金；不按固定乘数自动变成贷款
 *   价签         = 1 两金子兑多少张钞票——钞票印得比金子快，钱就变毛
 *
 * 引擎（一轮 = 一年，六步 14 拍，跑满 8 年自动停；改参数/跳步骤 = 从轮初重放）：
 *   模拟引擎保留金匠收据与储备比例的简化历史模型；不是现代银行贷款乘数或 CPI 模型。
 * ============================================================================= */

const TREND = 3.5
/** 一轮推演的年数 */
const MAX_YEARS = 8

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const pct = (v: number, d = 1) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(d)}%`

interface IslandState {
  /** 储蓄率 0..100：银行的弹药 + 信贷的生产性占比 */
  s1: number
  /** 信贷需求 0..100：贷款创造存款的引擎 */
  s2: number
  /** 历史金匠示意中的准备金率 0..100 → 25%..7% */
  s3: number
  /** 简化基础货币投放速度 0..100 → 年增 0..12% */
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
}

const preset = (label: string, v1: number, v2: number, v3: number, v4: number): Preset => ({ label, v1, v2, v3, v4 })

/* ---------- 一年的六步（节奏 2/2/3/2/2/3 = 14 拍） ---------- */
const PHASES = [
  { key: 'deposit', label: '金子入库', note: '积蓄存进金库', ticks: 2 },
  { key: 'receipt', label: '收据诞生', note: '凭证当钱花', ticks: 2 },
  { key: 'loan', label: '金匠放贷', note: '贷款创造存款', ticks: 3 },
  { key: 'redeposit', label: '新增存款', note: '借贷同时记账', ticks: 2 },
  { key: 'print', label: '基础货币投放', note: '现金与准备金', ticks: 2 },
  { key: 'reprice', label: '物价重估', note: '券比金快?', ticks: 3 },
] as const

const SPEEDS = [
  { label: '慢', ms: 1200 },
  { label: '中', ms: 600 },
  { label: '快', ms: 300 },
]

const CFG = {
  axisTitle: '货币创造 · 一年走一遍',
  axisHint: '贷款创造存款；央行影响基础货币与金融条件——金匠故事是历史类比',
  cornerDone: '八年推演完成',
  t1: '① 人们的金子 · 储蓄',
  t2: '② 金匠银行 · 钱在这里诞生',
  t3: '③ 央行与基础货币',
  presets: {
    barter: preset('以物易物', 20, 5, 10, 0),
    net: preset('储蓄与放贷', 70, 30, 50, 0),
    credit: preset('信贷扩张', 55, 70, 50, 10),
    fraction: preset('部分准备金', 45, 85, 95, 5),
    deanchor: preset('基础货币扩张', 45, 50, 60, 95),
    idle: preset('空转的信贷', 10, 85, 50, 40),
  },
  defaultPreset: 'net',
  sliders: [
    {
      label: '储蓄入库',
      hint: '吃剩的金子才存得进金库：储蓄是银行的锚与弹药，也决定信贷是投向生意（而不是空转）的前提。银行的起点不是放贷，是有人先存了金子。',
      value: (v: number) => `储蓄 ${Math.round(v / 10) * 10}%`,
    },
    {
      label: '信贷需求',
      hint: '想借钱扩张生意的商人越多，贷款越多——金匠放出贷款，账本上凭空多一笔存款。钱不是先有人存才有人借，是借的时候才被创造出来。',
      value: (v: number) => `需求 ${Math.round(v / 10) * 10}%`,
    },
    {
      label: '准备金率 · 历史示意',
      hint: '本旋钮仅演示金匠收据与部分准备金的历史模型。现代银行贷款不由准备金率按固定乘数机械决定，还受资本、流动性、风险、盈利和借款需求约束。',
      value: (v: number) => `准备金 ${(25 - (18 * v) / 100).toFixed(0)}%`,
    },
    {
      label: '基础货币投放',
      hint: '用简化的现金发行 / 基础货币渠道作示意。现实中基础货币变化不会按固定比例直接转成银行贷款、存款或 CPI。',
      value: (v: number) => `投放 +${Math.round(0.12 * v)}%/年`,
    },
  ],
  formula: (
    <>
      <span style={{ color: INK.text3 }}>银行放贷</span>
      <span style={{ color: UP, fontWeight: 700 }}>→ 同时创造存款</span>
      <span style={{ color: INK.text3 }}>· 还贷</span>
      <span style={{ color: BLUE, fontWeight: 700 }}>→ 存款减少</span>
      <span style={{ color: INK.text3 }}>·</span>
      <span style={{ color: '#4fd1c5', fontWeight: 700 }}>银行创造货币 ≠ 创造真实财富</span>
    </>
  ),
  panelNote: '金匠与黄金储备是帮助理解早期银行的历史类比。现代银行发放贷款时会同时创造存款，但贷款受资本、流动性、风险、盈利和借款需求约束；央行准备金并非按固定倍数自动转成贷款。本模拟器保留准备金旋钮，只演示简化的历史模型。',
} as const

/* ---------- 引擎 ---------- */

function createEngine() {
  const d0 = CFG.presets[CFG.defaultPreset]

  const state: IslandState = {
    s1: d0.v1,
    s2: d0.v2,
    s3: d0.v3,
    s4: d0.v4,
    playing: true,
    activePreset: null,
    done: false,
  }

  const book = {
    /** 金库真金储备（两）＝钞票的锚：储蓄入库增加，放贷与挤兑消耗 */
    nets: 100,
    /** 金库真金的展示口径（与 nets 同步落地） */
    fish: 100,
    /** 基础钞票（央行/政府印的原始券）与收据存款 M2 */
    base: 100,
    m2: 100,
    /** 名义物价：1 两真金兑多少张券 */
    price: 1,
    /** 上一年读数（供走势线与展示） */
    pi: 0,
  }
  const clock = { year: 1, phase: 0, tick: 0 }
  const plan = {
    m2G: 0,
    creditPart: 0,
    printPart: 0,
    creditFlow: 0,
    share: 0,
    fishG: 0,
    pi: 0,
    m2Next: 100,
    baseNext: 100,
    netsNext: 100,
    reserve: 0.16,
    multiplier: 1,
  }
  const roundStart = { nets: 100, base: 100, m2: 100, price: 1 }
  const fishHist: number[] = [100]
  const m2Hist: number[] = [100]
  const priceHist: number[] = [1]
  const multHist: number[] = [1]

  /** 本年方案：数量方程的两半 + 信贷流。所有值在轮初算好，各步按顺序落地 */
  const makePlan = () => {
    const [v1, v2, v3, v4] = [state.s1, state.s2, state.s3, state.s4]
    plan.reserve = 0.25 - (0.18 * v3) / 100
    plan.creditPart = (v2 / 100) * (1 - plan.reserve) * 0.38
    plan.printPart = (0.12 * v4) / 100
    plan.m2G = plan.creditPart + plan.printPart
    plan.creditFlow = book.m2 * (v2 / 100) * 0.3
    plan.share = 0.35 + (v1 * 0.55) / 100
    /* 真金增速：信贷流 × 生产性占比(储蓄率) ÷ 物价 → 投向生意 → 生意赚真金回流金库 × 储蓄放大 */
    const netsAdd = (plan.creditFlow * plan.share) / book.price
    plan.fishG = clamp((netsAdd / book.nets) * (1 + (v1 * 0.95) / 100), -0.4, 2)
    plan.pi = clamp(plan.m2G - plan.fishG, -8, 200)
    plan.m2Next = book.m2 * (1 + plan.m2G)
    plan.baseNext = book.base * (1 + plan.printPart)
    plan.netsNext = book.nets + netsAdd
    plan.multiplier = plan.m2Next / plan.baseNext
  }

  const startYear = () => {
    makePlan()
    Object.assign(roundStart, { nets: book.nets, base: book.base, m2: book.m2, price: book.price })
  }

  const rollYear = () => {
    clock.year += 1
    clock.phase = 0
    clock.tick = 0
    startYear()
    /* 翻年的第一拍也要落地 idx0（金子入库：今年金库真金 = 储备存量）——
       自然播放不走 gotoPhase，漏了这步真金会永远冻结在轮初重放的值上 */
    enterPhase(0)
  }

  /**
   * 一步的后果（idx 从 0 起算）：
   *   idx0 金子入库：今年的金库真金 = 储备存量落地
   *   idx2 金匠放贷：M2 按信贷增速跳一截（贷款创造存款——本页核心）
   *   idx3 信贷生金：放贷投向生意，生意赚真金回流，金库增厚
   *   idx4 印钞投放：基础钞票 + M2 的印钞部分落地
   *   idx5 物价重估：物价 = M2 ÷ 真金（其余步只重算显示）
   */
  const enterPhase = (p: number) => {
    clock.tick = 0
    if (p === 0) {
      book.fish = book.nets
    } else if (p === 2) {
      book.m2 = book.m2 * (1 + plan.creditPart)
    } else if (p === 3) {
      book.nets = plan.netsNext
    } else if (p === 4) {
      book.base = plan.baseNext
      book.m2 = book.m2 * (1 + plan.printPart)
    } else if (p === 5) {
      book.price = book.m2 / book.fish
      book.pi = plan.pi
    }
  }

  /** 走势线记录 */
  const record = () => {
    for (const [h, v] of [
      [fishHist, book.fish],
      [m2Hist, book.m2],
      [priceHist, book.price],
      [multHist, plan.multiplier],
    ] as [number[], number][]) {
      h.push(v)
      if (h.length > 60) h.shift()
    }
  }

  /** 把本年从轮初重放到第 target 步 */
  const gotoPhase = (target: number, tick: number) => {
    const t = clamp(Math.round(target), 0, PHASES.length - 1)
    Object.assign(book, roundStart)
    clock.phase = 0
    clock.tick = 0
    makePlan()
    for (let p = 0; p <= t; p++) {
      clock.phase = p
      enterPhase(p)
    }
    clock.phase = t
    clock.tick = clamp(tick, 0, PHASES[t].ticks)
  }

  const replan = () => gotoPhase(clock.phase, clock.tick)
  const jumpTo = (phase: number) => {
    state.done = false
    gotoPhase(phase, 0)
  }

  const tick = () => {
    if (state.done) return
    clock.tick += 1
    if (clock.tick >= PHASES[clock.phase].ticks) {
      if (clock.phase === PHASES.length - 1) {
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
    record()
  }

  const restore = () => {
    book.nets = 100
    book.fish = 100
    book.base = 100
    book.m2 = 100
    book.price = 1
    book.pi = 0
    clock.year = 1
    clock.phase = 0
    clock.tick = 0
    for (const [h, v] of [
      [fishHist, 100],
      [m2Hist, 100],
      [priceHist, 1],
      [multHist, 1],
    ] as [number[], number][]) {
      h.length = 0
      h.push(v)
    }
  }

  const reset = () => {
    const d = cfgDefault()
    state.s1 = d.v1
    state.s2 = d.v2
    state.s3 = d.v3
    state.s4 = d.v4
    state.activePreset = null
    state.done = false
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
    const p = (CFG.presets as Record<string, Preset>)[key]
    if (!p) return
    state.s1 = p.v1
    state.s2 = p.v2
    state.s3 = p.v3
    state.s4 = p.v4
    state.activePreset = key
    state.playing = true
    if (state.done) restart()
    else gotoPhase(clock.phase, clock.tick)
  }

  function cfgDefault() {
    return CFG.presets[CFG.defaultPreset]
  }

  startYear()

  return {
    state,
    book,
    clock,
    plan,
    fishHist,
    m2Hist,
    priceHist,
    multHist,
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

/* 人们的金堆区 */
const MOUND_X = 200
const MOUND_W = 140
const MOUND_BASE = 396

/* 金库区 */
const VAULT_X = 470
const VAULT_W = 220
const VAULT_Y = 118
const VAULT_H = 242
const WHEEL_CX = 580
const WHEEL_CY = 470
const WHEEL_R = 44

/* 商人借款区 */
const MERCHANT_X = 764
const MERCHANT_Y = 210

/* 印钞机 + 金价牌 */
const PRESS_X = 936
const PRESS_Y = 118
const PRESS_W = 180
const TAG_X = 936
const TAG_Y = 286
const TAG_W = 232

const TIMELINE_Y = 532

/* 金子色：真金的堆与金币 */
const GOLD_HI = '#f5c766'
const GOLD_DIM = 'rgba(245,199,102,.45)'

/* ---------- 主组件 ---------- */

export interface IslandMoneySimProps {
  present?: boolean
  onTogglePresent?: () => void
}

export function IslandMoneySim({ present = false, onTogglePresent }: IslandMoneySimProps) {
  const engineRef = useRef<Engine | null>(null)
  if (!engineRef.current) engineRef.current = createEngine()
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

  const s = e.state
  const b = e.book
  const p = e.plan
  const phase = e.clock.phase
  const F = (n: number) => (present ? Math.round(n * 1.18) : n)

  const priceChg = (b.price - 1) * 100
  const priceColor = priceChg > 0.5 ? UP : priceChg < -0.5 ? DOWN : INK.text2
  const multiplier = p.multiplier
  const multHot = multiplier > 6
  const wheelOn = s.s2 > 12
  const wheelDur = `${clamp(16 - s.s2 * 0.12, 1.4, 16)}s`
  /** 金库金堆高度（0..1）：随真金储备涨落 */
  const vaultLvl = useSmoothed(clamp(b.fish / 300, 0.08, 0.92))
  /** 人们的金堆高度：随储蓄率涨落（拖滑块实时变） */
  const moundLvl = useSmoothed(clamp(0.12 + (s.s1 * 0.78) / 100, 0.08, 0.92))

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

  /* 左列读数卡 */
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

  const leftCards = [
    cardAt(LEFT_YS[0], { k: '金库 · 真金储备', v: `${Math.round(b.fish)} 两`, vColor: INK.text, s1: `存金入库 年增 ${pct(p.fishG)}`, s2: s.s1 > 45 ? '储蓄厚 → 弹药足' : '储蓄薄 → 弹药少' }),
    cardAt(LEFT_YS[1], { k: '银行 · 年放贷', v: `${Math.round(p.creditFlow)} 券`, vColor: BLUE, s1: `生产性占比 ${Math.round(p.share * 100)}%（储蓄率）`, s2: s.s1 < 25 ? '低储蓄 → 空转为 ↑' : '投向生意 → 真增长' }),
    cardAt(LEFT_YS[2], { k: '基础货币存量', v: `${Math.round(b.base)} 单位`, vColor: '#fbd38d', s1: `本模型投放 +${(p.printPart * 100).toFixed(1)}%/年`, s2: s.s4 > 60 ? '投放较快' : '投放较缓' }),
  ]

  return (
    <section
      className={`sf-stage relative flex flex-col overflow-hidden rounded-xl border ${present ? 'h-full' : ''}`}
      style={{ background: STAGE_BG, borderColor: INK.border }}
      aria-label="货币创造 · 金匠银行模拟"
    >
      {/* ---------- 控制台 ---------- */}
      <div className="flex flex-wrap items-center gap-1.5 px-3 pb-1 pt-2.5">
        {(Object.keys(CFG.presets) as string[]).map((k) => (
          <Chip
            key={k}
            on={s.activePreset === k}
            tone="red"
            title={`一键演示：${(CFG.presets as Record<string, Preset>)[k].label}`}
            onClick={() => {
              e.applyPreset(k)
              force()
            }}
          >
            {(CFG.presets as Record<string, Preset>)[k].label}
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
          {/* KPI 四卡 */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <GlassPanel className="flex flex-col px-2.5 py-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span style={{ color: INK.text3, fontSize: F(10) }}>金库真金</span>
                <span className="num" style={{ color: INK.text3, fontSize: F(10) }}>
                  钞票的锚
                </span>
              </div>
              <div className="num mt-0.5 font-bold" style={{ color: INK.text, fontSize: F(17) }}>
                {Math.round(b.fish)} 两
              </div>
              <Sparkline data={e.fishHist} color="#f5c766" h={F(22)} />
            </GlassPanel>
            <GlassPanel className="flex flex-col px-2.5 py-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span style={{ color: INK.text3, fontSize: F(10) }}>存款货币 M2 · 示意</span>
                <span className="num" style={{ color: INK.text3, fontSize: F(10) }}>
                  较初始 {pct(b.m2 / 100 - 1)}
                </span>
              </div>
              <div className="num mt-0.5 font-bold" style={{ color: BLUE, fontSize: F(17) }}>
                {Math.round(b.m2)} 券
              </div>
              <Sparkline data={e.m2Hist} color={BLUE} h={F(22)} />
            </GlassPanel>
            <GlassPanel className="flex flex-col px-2.5 py-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span style={{ color: INK.text3, fontSize: F(10) }}>金价较初始</span>
                <span className="num" style={{ color: INK.text3, fontSize: F(10) }}>
                  券增速 {pct(p.m2G)} − 金增速 {pct(p.fishG)}
                </span>
              </div>
              <div className="num mt-0.5 font-bold" style={{ color: priceColor, fontSize: F(17) }}>
                {pct(priceChg / 100)}
              </div>
              <Sparkline data={e.priceHist} color={priceChg >= 0 ? UP : DOWN} h={F(22)} />
            </GlassPanel>
            <GlassPanel className="flex flex-col px-2.5 py-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span style={{ color: INK.text3, fontSize: F(10) }}>存款 / 基础货币</span>
                <span className="num" style={{ color: INK.text3, fontSize: F(10) }}>
                  准备金 {p.reserve.toFixed(2)}
                </span>
              </div>
              <div className="num mt-0.5 font-bold" style={{ color: multHot ? '#fbd38d' : INK.text, fontSize: F(17) }}>
                {multiplier.toFixed(2)}×
              </div>
              <Sparkline data={e.multHist} color={multHot ? '#fbd38d' : BLUE} h={F(22)} />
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
              aria-label="货币创造教学模拟：金匠故事用于说明历史凭证与银行存款，现代银行放贷会创造存款；基础货币投放与金匠准备金均为简化示意"
            >
              <defs>
                <marker id={`${uid}-a-blue`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={BLUE} />
                </marker>
                <marker id={`${uid}-a-gold`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={GOLD_HI} />
                </marker>
                <clipPath id={`${uid}-vault-clip`}>
                  <rect x={VAULT_X + 12} y={VAULT_Y + 34} width={VAULT_W - 24} height={150} rx={6} />
                </clipPath>
              </defs>

              {/* ---- 区域标题 ---- */}
              <text x={INFO_X} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                {CFG.t1}
              </text>
              <text x={VAULT_X} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                {CFG.t2}
              </text>
              <text x={PRESS_X} y={TITLE_Y} fill={INK.text3} fontSize={11} letterSpacing="1">
                {CFG.t3}
              </text>
              <text x={VW - 10} y={TITLE_Y} fill={UP} fontSize={11} fontWeight={700} textAnchor="end" className="num">
                {s.done ? CFG.cornerDone : `第 ${e.clock.year} / ${MAX_YEARS} 年 · ${PHASES[phase].label}`}
              </text>

              {/* ---- 左列读数卡 ---- */}
              {leftCards}

              {/* ---- 人们的金堆：积蓄存进来，堆得越高 ---- */}
              <path
                d={`M${MOUND_X - 24} ${MOUND_BASE} C ${MOUND_X - 8} ${MOUND_BASE - 26 - moundLvl * 60}, ${MOUND_X + MOUND_W + 8} ${MOUND_BASE - 26 - moundLvl * 60}, ${MOUND_X + MOUND_W + 24} ${MOUND_BASE} Z`}
                fill="rgba(245,199,102,.16)"
                stroke={GOLD_HI}
                strokeWidth={1.4}
              />
              {[
                { x: MOUND_X + 30, y: MOUND_BASE - 18 - moundLvl * 26 },
                { x: MOUND_X + 72, y: MOUND_BASE - 30 - moundLvl * 34 },
                { x: MOUND_X + 108, y: MOUND_BASE - 16 - moundLvl * 20 },
              ].map((c, i) => (
                <g key={i} transform={`translate(${c.x} ${c.y}) scale(0.8)`} opacity={0.9}>
                  <path d="M0 0 C 9 -6 22 -6 30 0 C 22 6 9 6 0 0 Z" fill={GOLD_HI} />
                  <path d="M0 0 L -9 -6 L -9 6 Z" fill={GOLD_HI} />
                </g>
              ))}
              <text x={MOUND_X + MOUND_W / 2} y={MOUND_BASE + 24} textAnchor="middle" fill="#fbd38d" fontSize={11} fontWeight={700}>
                人们的金子 · 积蓄
              </text>
              <text x={MOUND_X + MOUND_W / 2} y={MOUND_BASE + 42} textAnchor="middle" fill={INK.text3} fontSize={9.5}>
                储蓄越多 → 堆得越高
              </text>

              {/* ---- 存入箭头：金堆 → 金库 ---- */}
              <path
                d={`M${MOUND_X + MOUND_W + 28} ${MOUND_BASE - 30} H${VAULT_X - 8}`}
                stroke={GOLD_HI}
                strokeWidth={2.6}
                fill="none"
                opacity={0.8}
                markerEnd={`url(#${uid}-a-gold)`}
                className="sf-flow-slow"
              />
              <text x={(MOUND_X + MOUND_W + VAULT_X) / 2} y={MOUND_BASE - 44} textAnchor="middle" fill={INK.text2} fontSize={10} fontWeight={700}>
                存入金库 · 金匠开收据
              </text>

              {/* ---- 金匠银行（金库）：真金堆 + 两窗 + 部分准备金 ---- */}
              <rect x={VAULT_X} y={VAULT_Y} width={VAULT_W} height={VAULT_H} rx={12} fill="rgba(15,21,33,.72)" stroke={INK.border2} strokeWidth={1.4} />
              <text x={VAULT_X + VAULT_W / 2} y={VAULT_Y + 26} textAnchor="middle" fill={INK.text} fontSize={13} fontWeight={700}>
                金匠银行 · 金库
              </text>
              {/* 金库里的真金堆：堆叠高度随真金储备 */}
              <g clipPath={`url(#${uid}-vault-clip)`}>
                {(() => {
                  const h = vaultLvl * 142
                  return (
                    <g>
                      <rect x={VAULT_X + 12} y={VAULT_Y + 184 - h} width={VAULT_W - 24} height={h} fill="rgba(245,199,102,.3)" />
                      <path
                        d={waveAt(VAULT_W - 24, 5, 26, true)}
                        transform={`translate(${VAULT_X + 12} ${VAULT_Y + 184 - h})`}
                        fill="rgba(245,199,102,.5)"
                      />
                      {[0, 1, 2].map((i) =>
                        h > 44 + i * 32 ? (
                          <g key={i} transform={`translate(${VAULT_X + 40 + i * 36} ${VAULT_Y + 172 - i * 34}) scale(0.85)`}>
                            <path d="M0 0 C 9 -6 22 -6 30 0 C 22 6 9 6 0 0 Z" fill={GOLD_HI} />
                            <path d="M0 0 L -9 -6 L -9 6 Z" fill={GOLD_HI} />
                          </g>
                        ) : null,
                      )}
                    </g>
                  )
                })()}
              </g>
              {/* 两窗：金库真金 / 收据存款 */}
              <rect x={VAULT_X + 16} y={VAULT_Y + 158} width={88} height={56} rx={6} fill="rgba(8,13,22,.8)" stroke={INK.border2} strokeWidth={1} />
              <text x={VAULT_X + 60} y={VAULT_Y + 178} textAnchor="middle" fill={INK.text3} fontSize={9}>
                金库 · 真金
              </text>
              <text x={VAULT_X + 60} y={VAULT_Y + 200} textAnchor="middle" fill={GOLD_HI} fontSize={13} fontWeight={700} className="num">
                {Math.round(b.fish)} 两
              </text>
              <rect x={VAULT_X + VAULT_W - 104} y={VAULT_Y + 158} width={88} height={56} rx={6} fill="rgba(8,13,22,.8)" stroke={INK.border2} strokeWidth={1} />
              <text x={VAULT_X + VAULT_W - 60} y={VAULT_Y + 178} textAnchor="middle" fill={INK.text3} fontSize={9}>
                账本 · 收据存款
              </text>
              <text x={VAULT_X + VAULT_W - 60} y={VAULT_Y + 200} textAnchor="middle" fill="#9cc5ff" fontSize={13} fontWeight={700} className="num">
                {Math.round(b.m2)} 券
              </text>
              <text x={VAULT_X + VAULT_W / 2} y={VAULT_Y + VAULT_H + 6} textAnchor="middle" fill={INK.text3} fontSize={9.5}>
                历史模型 · 存款与储备的示意比例 {multiplier.toFixed(1)}×
              </text>

              {/* ---- 收据当钱花：金库开出的收据飞进市场（钱的诞生） ---- */}
              {[0, 1, 2].map((i) => (
                <g key={i} transform={`translate(${VAULT_X + VAULT_W + 26 + i * 26} ${VAULT_Y + 44 + (i % 2) * 14}) rotate(${-8 + i * 8})`}>
                  <rect x={0} y={0} width={24} height={15} rx={2} fill="rgba(47,140,255,.8)" stroke={BLUE} strokeWidth={0.9} />
                </g>
              ))}
              <text x={VAULT_X + VAULT_W + 60} y={VAULT_Y + 30} textAnchor="middle" fill="#9cc5ff" fontSize={10.5} fontWeight={700}>
                收据可支付 · 早期货币形态
              </text>
              <text x={VAULT_X + VAULT_W + 60} y={VAULT_Y + 48} textAnchor="middle" fill={INK.text3} fontSize={9.5}>
                金本位历史情境下，可兑付凭证可用于付款
              </text>

              {/* ---- 放贷箭头：金库 → 商人（贷款创造存款） ---- */}
              <path
                d={`M${VAULT_X + VAULT_W} ${MERCHANT_Y + 40} H${MERCHANT_X - 8}`}
                stroke={BLUE}
                strokeWidth={3.5}
                fill="none"
                opacity={0.85}
                markerEnd={`url(#${uid}-a-blue)`}
                className={wheelOn ? 'sf-flow' : undefined}
              />
              <text x={(VAULT_X + VAULT_W + MERCHANT_X) / 2} y={MERCHANT_Y + 28} textAnchor="middle" fill={INK.text2} fontSize={10} fontWeight={700}>
                放贷 · 贷款创造存款
              </text>

              {/* ---- 商人卡：借钱扩张生意 ---- */}
              <rect x={MERCHANT_X} y={MERCHANT_Y} width={150} height={130} rx={9} fill="rgba(15,21,33,.72)" stroke={INK.border2} strokeWidth={1.2} />
              <text x={MERCHANT_X + 14} y={MERCHANT_Y + 24} fill={INK.text} fontSize={12.5} fontWeight={700}>
                商人 · 借钱扩张
              </text>
              {[0, 1, 2].map((i) => (
                <g key={i} transform={`translate(${MERCHANT_X + 16 + i * 40} ${MERCHANT_Y + 36})`} opacity={s.s2 > 25 + i * 25 ? 0.9 : 0.15}>
                  <rect x={0} y={0} width={30} height={26} rx={4} fill="none" stroke="#4fd1c5" strokeWidth={1.4} />
                  <path d="M4 26 L4 10 L15 3 L26 10 L26 26" fill="none" stroke="#4fd1c5" strokeWidth={1.3} />
                </g>
              ))}
              <text x={MERCHANT_X + 14} y={MERCHANT_Y + 88} fill="#9fe3dc" fontSize={11} fontWeight={700} className="num">
                年放贷 {Math.round(p.creditFlow)} 券
              </text>
              <text x={MERCHANT_X + 14} y={MERCHANT_Y + 106} fill={INK.text3} fontSize={9.5}>
                {s.s1 < 25 ? '低储蓄 → 空转为 ↑' : '投向生意 → 真增长'}
              </text>

              {/* ---- 回流：生意赚真金 → 存回金库 ---- */}
              <path
                d={`M${MERCHANT_X} ${MERCHANT_Y + 148} H${MOUND_X + MOUND_W / 2 + 30} V${MOUND_BASE - 8}`}
                stroke={GOLD_HI}
                strokeWidth={2}
                fill="none"
                strokeDasharray="7 5"
                opacity={0.65}
                strokeLinejoin="round"
                markerEnd={`url(#${uid}-a-gold)`}
                className={p.fishG > 0.03 ? 'sf-flow-slow' : undefined}
              />
              <text x={(MERCHANT_X + MOUND_X + MOUND_W / 2) / 2} y={MERCHANT_Y + 140} textAnchor="middle" fill={GOLD_DIM} fontSize={10} fontWeight={700}>
                生意赚真金 · 存回金库
              </text>

              {/* ---- 央行：基础货币投放的简化示意 ---- */}
              <rect x={PRESS_X} y={PRESS_Y} width={PRESS_W} height={116} rx={10} fill="rgba(15,21,33,.72)" stroke={INK.border2} strokeWidth={1.2} />
              <text x={PRESS_X + PRESS_W / 2} y={PRESS_Y + 26} textAnchor="middle" fill={INK.text} fontSize={12.5} fontWeight={700}>
                央行 · 基础货币
              </text>
              <rect x={PRESS_X + 24} y={PRESS_Y + 40} width={PRESS_W - 48} height={40} rx={6} fill="rgba(8,13,22,.8)" stroke={INK.border2} strokeWidth={1} />
              {(() => {
                const rollers = Math.round(clamp(s.s4 / 18, 0, 5))
                return (
                  <g>
                    {Array.from({ length: rollers }).map((_, i) => (
                      <circle key={i} cx={PRESS_X + 40 + i * 28} cy={PRESS_Y + 60} r={11} fill="none" stroke={s.s4 > 20 ? BLUE : INK.border2} strokeWidth={2} className={s.s4 > 20 ? 'sf-flow-slow' : undefined} />
                    ))}
                    {rollers === 0 && (
                      <text x={PRESS_X + PRESS_W / 2} y={PRESS_Y + 65} textAnchor="middle" fill={INK.text3} fontSize={9.5}>
                        停机
                      </text>
                    )}
                  </g>
                )
              })()}
              <text x={PRESS_X + PRESS_W / 2} y={PRESS_Y + 102} textAnchor="middle" fill={INK.text3} fontSize={9.5} className="num">
                基础货币 {Math.round(b.base)} · 模型投放 +{(p.printPart * 100).toFixed(1)}%/年
              </text>

              {/* ---- 金价牌：1 两金 = N 券（钱变毛的速度） ---- */}
              <rect
                x={TAG_X}
                y={TAG_Y}
                width={TAG_W}
                height={124}
                rx={10}
                fill="rgba(8,13,22,.72)"
                stroke={priceChg > 8 ? 'rgba(255,138,138,.6)' : INK.border2}
                strokeWidth={priceChg > 8 ? 1.6 : 1.2}
              />
              <text x={TAG_X + TAG_W / 2} y={TAG_Y + 24} textAnchor="middle" fill={INK.text2} fontSize={11} fontWeight={700}>
                价签 · 1 两金 =
              </text>
              <text x={TAG_X + TAG_W / 2} y={TAG_Y + 70} textAnchor="middle" fill={priceColor} fontSize={F(34)} fontWeight={800} className="num">
                {b.price.toFixed(2)}
              </text>
              <text x={TAG_X + TAG_W / 2} y={TAG_Y + 94} textAnchor="middle" fill={INK.text3} fontSize={10}>
                张钞票 · 较初始 {pct(priceChg / 100)}
              </text>
              <text x={TAG_X + TAG_W / 2} y={TAG_Y + 114} textAnchor="middle" fill={priceChg > 8 ? '#ffb3b3' : INK.text3} fontSize={9.5}>
                {priceChg > 8 ? '券比金快 · 钱在变毛' : priceChg < -3 ? '金比券快 · 物价稳中带降' : '券与金大体同步'}
              </text>

              {/* ---- 乘数轮：放贷 → 存款↑ → 再放贷（转速 = 信贷需求） ---- */}
              <circle cx={WHEEL_CX} cy={WHEEL_CY} r={WHEEL_R} fill="rgba(15,21,33,.5)" stroke={INK.border2} strokeWidth={1.2} />
              {wheelOn && (
                <g className="stove-wheel" style={{ animationDuration: wheelDur }}>
                  <circle cx={WHEEL_CX} cy={WHEEL_CY} r={WHEEL_R - 12} fill="none" stroke={BLUE} strokeWidth={1.6} strokeDasharray="10 7" opacity={0.8} />
                  <path d={`M${WHEEL_CX + WHEEL_R - 12} ${WHEEL_CY - 6} L${WHEEL_CX + WHEEL_R - 4} ${WHEEL_CY} L${WHEEL_CX + WHEEL_R - 12} ${WHEEL_CY + 6} Z`} fill={BLUE} />
                </g>
              )}
              <text x={WHEEL_CX} y={WHEEL_CY + 4} textAnchor="middle" fill={wheelOn ? '#9cc5ff' : INK.text3} fontSize={11} fontWeight={800} className="num">
                {multiplier.toFixed(1)}×
              </text>
              <text x={WHEEL_CX} y={WHEEL_CY - WHEEL_R + 8} textAnchor="middle" fill={INK.text3} fontSize={9.5}>
                放贷
              </text>
              <text x={WHEEL_CX + WHEEL_R + 10} y={WHEEL_CY + 3.5} fill={INK.text3} fontSize={9.5}>
                存款↑
              </text>
              <text x={WHEEL_CX} y={WHEEL_CY + WHEEL_R + 12} textAnchor="middle" fill={INK.text3} fontSize={9.5}>
                再放贷
              </text>
              <text x={WHEEL_CX - WHEEL_R - 10} y={WHEEL_CY + 3.5} textAnchor="end" fill={INK.text3} fontSize={9.5}>
                贷款创造存款
              </text>
              <text x={WHEEL_CX} y={WHEEL_CY + WHEEL_R + 30} textAnchor="middle" fill={wheelOn ? '#9cc5ff' : INK.text3} fontSize={9.5}>
                {wheelOn ? '更多贷款与存款记账（历史示意）' : '借贷活动减弱 · 新增存款减少'}
              </text>

              {/* ---- 当前步骤高亮 ---- */}
              {(() => {
                const vaultBox = { x: VAULT_X, y: VAULT_Y, w: VAULT_W, h: VAULT_H }
                const wheelBox = { x: WHEEL_CX - WHEEL_R - 12, y: WHEEL_CY - WHEEL_R - 12, w: (WHEEL_R + 12) * 2, h: (WHEEL_R + 12) * 2 }
                const moundBox = { x: MOUND_X - 24, y: MOUND_BASE - 110, w: MOUND_W + 48, h: 140 }
                const pressBox = { x: PRESS_X, y: PRESS_Y, w: PRESS_W, h: 116 }
                const merchantBox = { x: MERCHANT_X, y: MERCHANT_Y, w: 150, h: 130 }
                const MAP: Record<number, { x: number; y: number; w: number; h: number }> = {
                  0: moundBox,
                  1: moundBox,
                  2: wheelBox,
                  3: merchantBox,
                  4: pressBox,
                  5: vaultBox,
                }
                const box = MAP[phase]
                if (!box) return null
                return (
                  <rect key={`hl-${phase}`} x={box.x - 4} y={box.y - 4} width={box.w + 8} height={box.h + 8} rx={12} fill="none" stroke={BLUE} strokeWidth={1.5} opacity={0.7} />
                )
              })()}

              {/* ---- 一年六步时间轴 ---- */}
              <text x={INFO_X} y={TIMELINE_Y - 32} fill={INK.text2} fontSize={11} fontWeight={700} letterSpacing="1">
                {CFG.axisTitle}
              </text>
              <text x={240} y={TIMELINE_Y - 32} fill={INK.text3} fontSize={9.5}>
                {CFG.axisHint}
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
            {CFG.formula}
            <span className="flex-1" />
          </div>

          {/* 图例 */}
          <div
            className="flex flex-wrap items-center gap-x-4 gap-y-0.5 rounded-lg border px-3 py-1.5"
            style={{ borderColor: INK.border, background: 'rgba(8,12,20,.6)', color: INK.text3, fontSize: F(10) }}
          >
            <span>
              <span style={{ color: GOLD_HI }}>■</span> 金 = 真金（钱的锚）
            </span>
            <span>
              <span style={{ color: BLUE }}>■</span> 蓝 = 收据/钞票（纸）
            </span>
            <span>
              <span style={{ color: BLUE }}>↻</span> 银行循环 = 贷款创造存款
            </span>
            <span>
              <span style={{ color: UP }}>■</span> 红涨 <span style={{ color: DOWN }}>■</span> 绿跌
            </span>
          </div>
        </div>

        {/* 右侧控制台 */}
        <GlassPanel
          className={`flex shrink-0 flex-col p-2.5 ${present ? 'min-h-0 gap-4 self-start overflow-y-auto xl:w-[330px]' : 'gap-2.5 lg:w-[300px]'}`}
        >
          {CFG.sliders.map((sl, i) => (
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
            {CFG.panelNote}
          </div>
        </GlassPanel>
      </div>
    </section>
  )
}
