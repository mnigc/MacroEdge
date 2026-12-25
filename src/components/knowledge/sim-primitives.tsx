import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'

/* =============================================================================
 * 知识图谱模拟器 · 共用部件（演播厅锁定深色，不随站内主题切换）
 *   股票涨跌逻辑（StockFlowSim）与股票分红机制（StockDividendSim）共用：
 *   颜色与墨色、数字格式化、迷你走势线、玻璃面板 / 芯片 / 滑杆、SVG 水箱（波形 + 涟漪）。
 *   改这里会同时影响所有模拟器——动完把各模拟器页面都看一眼。
 * ============================================================================= */

export const UP = '#ff5d5d'
export const DOWN = '#2fd58f'
export const BLUE = '#5fa5ff'
export const WATER_HI = '#63b4f2'
export const WATER_LO = '#1d6fd6'
export const AMBER = '#f5b84c'
/** 两融（借来的水） */
export const VIOLET = '#a78bfa'
/** 分红·回购活水 */
export const TEAL = '#4fd1c5'
/** 国家队·汇金 */
export const GOLD = '#fbbf24'

export const INK = {
  text: '#e8eef7',
  text2: '#b9c5d6',
  text3: '#8d9bb0',
  border: 'rgba(148,163,184,.16)',
  border2: 'rgba(148,163,184,.32)',
  panel: 'rgba(11,16,26,.82)',
} as const

export const STAGE_BG =
  'radial-gradient(1100px 520px at 72% -12%, rgba(96,165,250,.10), transparent 62%), ' +
  'radial-gradient(900px 460px at 8% 112%, rgba(167,139,250,.07), transparent 58%), ' +
  'linear-gradient(180deg, #060911 0%, #0a1019 100%)'

/* ---------- 展示辅助 ---------- */

export function fmtNum(v: number) {
  return Math.round(v).toLocaleString('en-US')
}
/** 指数点位：一位小数 + 千分位（10,962.3） */
export function fmtIdx(v: number) {
  return v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
}

/** 指数迷你走势：最近 60 拍（约一分钟）的点位连线，虚线是开盘点位。
 *  历史不足 60 拍时左侧补平，像刚开盘；横向随卡片拉伸，所以描边用 non-scaling 保持粗细 */
export function Sparkline({ data, color, h }: { data: number[]; color: string; h: number }) {
  const N = 60
  const W = 120
  const first = data[0] ?? 0
  const full = [...Array<number>(Math.max(0, N - data.length)).fill(first), ...data.slice(-N)]
  let lo = Math.min(...full)
  let hi = Math.max(...full)
  if (hi - lo < 1e-9) {
    lo -= 0.5
    hi += 0.5
  }
  const y = (v: number) => 3 + (1 - (v - lo) / (hi - lo)) * (h - 6)
  const pts = full.map((v, i) => `${((i / (N - 1)) * W).toFixed(2)},${y(v).toFixed(2)}`).join(' ')
  const open = y(first)
  return (
    <svg viewBox={`0 0 ${W} ${h}`} preserveAspectRatio="none" className="block w-full" style={{ height: h }} aria-hidden>
      <line x1={0} x2={W} y1={open} y2={open} stroke="rgba(148,163,184,.4)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
      <polygon points={`0,${h} ${pts} ${W},${h}`} fill={color} opacity={0.1} />
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.4} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/* ---------- 通用小件 ---------- */

export function GlassPanel({ children, className = '', style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div
      className={className}
      style={{ background: 'rgba(15,21,33,.62)', border: `1px solid ${INK.border}`, borderRadius: 12, ...style }}
    >
      {children}
    </div>
  )
}

export function Chip({
  on,
  onClick,
  children,
  title,
  tone = 'blue',
  size = 12.5,
}: {
  on: boolean
  onClick: () => void
  children: ReactNode
  title?: string
  tone?: 'blue' | 'red' | 'amber'
  size?: number
}) {
  const tones = {
    blue: { onBg: '#5fa5ff', onText: '#06101f', offBorder: 'rgba(95,165,255,.4)', offText: '#9cc5ff' },
    red: { onBg: '#ff5d5d', onText: '#fff', offBorder: 'rgba(255,93,93,.35)', offText: '#ffb3b3' },
    amber: { onBg: '#f5b84c', onText: '#221600', offBorder: 'rgba(245,184,76,.35)', offText: '#fbd38d' },
  }
  const t = tones[tone]
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-semibold transition-all duration-150 ease-terminal"
      style={
        on
          ? { background: t.onBg, color: t.onText, borderColor: 'transparent' }
          : { background: 'transparent', color: t.offText, borderColor: t.offBorder }
      }
    >
      <span style={{ fontSize: size }}>{children}</span>
    </button>
  )
}

/** 速度开关：「速度 · 慢」这样的芯片，点一下换一档、循环。有哪几档由各模拟器自己的 SPEEDS 决定；
 *  当前是第几档属于界面偏好，由使用方用 state 持有（换情景、重置都保留） */
export function SpeedChip({
  speeds,
  index,
  onChange,
}: {
  speeds: { label: string; ms: number }[]
  index: number
  onChange: (next: number) => void
}) {
  return (
    <Chip on={false} tone="blue" title="自动播放的速度，点一下换一档" onClick={() => onChange((index + 1) % speeds.length)}>
      速度 · {speeds[index].label}
    </Chip>
  )
}

export function SliderRow({
  label,
  value,
  min,
  max,
  onChange,
  hint,
  valueText,
  valueColor,
}: {
  label: string
  value: number
  min: number
  max: number
  onChange: (v: number) => void
  hint: string
  valueText: string
  valueColor?: string
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span className="font-semibold" style={{ color: INK.text2, fontSize: 12.5 }}>
          {label}
        </span>
        <span className="num font-bold" style={{ color: valueColor ?? '#9cc5ff', fontSize: 12.5 }}>
          {valueText}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(parseInt(e.target.value, 10))}
        className="sf-range mt-1 w-full"
      />
      <p className="mt-0.5 leading-relaxed" style={{ color: INK.text3, fontSize: 10.5 }}>
        {hint}
      </p>
    </div>
  )
}

/* ---------- SVG 水箱 ---------- */

/** 正面波的振幅与周期（viewBox 单位）。周期须与 global.css 里 .sf-wavec 的位移距离一致，循环才无缝 */
export const WAVE_AMP = 9
export const WAVE_P = 26

/** 文字描边底：账户池水位高时顶部读数会泡在水里，垫一圈深色边，任何水位下都读得清 */
export const HALO = { paintOrder: 'stroke', stroke: 'rgba(6,10,18,.92)', strokeWidth: 3.2, strokeLinejoin: 'round' } as const

/** 一段起伏线（二次贝塞尔拼接）。close=true 向下闭合成带状水体，false 只留波峰线（做高光 / 体内微光） */
export function waveD(w: number, y: number, amp: number, period: number, close: boolean) {
  let d = `M0 ${y}`
  for (let x = 0; x < w; x += period) {
    d += ` q ${period / 4} ${-amp} ${period / 2} 0 q ${period / 4} ${amp} ${period / 2} 0`
  }
  return close ? `${d} L${w} ${y + amp} L0 ${y + amp} Z` : d
}

/** 以水面为 0 点的波形路径缓存：路径只取决于（宽, 振幅, 周期），水位涨落由整组平移完成 */
const waveCache = new Map<string, string>()
export function waveAt(w: number, amp: number, period: number, close: boolean) {
  const key = `${w}|${amp}|${period}|${close ? 1 : 0}`
  let d = waveCache.get(key)
  if (!d) {
    d = waveD(w, 0, amp, period, close)
    waveCache.set(key, d)
  }
  return d
}

/** 平滑水位：模型每拍（默认 950ms，可调）跳变一次目标值，这里用 rAF 指数逼近让水面连续涨落；
 *  贴近目标后自动停帧，静止时不耗性能 */
export function useSmoothed(target: number) {
  const [v, setV] = useState(target)
  const cur = useRef(target)
  useEffect(() => {
    let raf = 0
    const step = () => {
      const next = cur.current + (target - cur.current) * 0.07
      if (Math.abs(target - next) < 0.0004) {
        cur.current = target
        setV(target)
        return
      }
      cur.current = next
      setV(next)
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [target])
  return v
}

/** 入水口涟漪：三圈错相扩散、渐隐，落点跟随水面 */
export function Ripple({ x, y, size, strength }: { x: number; y: number; size: number; strength: number }) {
  if (strength < 0.05) return null
  return (
    <g transform={`translate(${x} ${y})`} opacity={strength}>
      {[0, 1, 2].map((i) => (
        <ellipse
          key={i}
          className="sf-ripple"
          cx={0}
          cy={0}
          rx={size}
          ry={size * 0.26}
          fill="none"
          stroke="#eaf6ff"
          strokeWidth={1.6}
          /* 负延迟：三圈一开始就各处一个相位，不会先静止一整圈再动 */
          style={{ animationDelay: `${-i * 0.75}s` }}
        />
      ))}
    </g>
  )
}

export function Tank({
  x,
  y,
  w,
  h,
  level,
  id,
  hot,
  dim,
  ripples = [],
  hi = WATER_HI,
  lo = WATER_LO,
  back = '#3d93e6',
}: {
  x: number
  y: number
  w: number
  h: number
  /** 水位 0..1 */
  level: number
  id: string
  hot?: boolean
  dim?: boolean
  /** 入水口：viewBox 绝对 x 坐标 + 水流强度 0..1（强度太低不画涟漪） */
  ripples?: { x: number; size: number; strength: number }[]
  /** 水色：渐变顶部 / 底部与背面波描边。默认是"资金蓝"；要区分另一种钱（如已到手的现金）时换色 */
  hi?: string
  lo?: string
  back?: string
}) {
  /* 池口留 10% 空间：水位再高波峰也露在池内，不会被池口裁成一刀平 */
  const fill = Math.max(0.03, Math.min(0.9, useSmoothed(level))) * h
  const waveY = y + h - fill
  const shimmerDepth = Math.min(fill - 5, Math.max(8, fill * 0.42))
  return (
    <g opacity={dim ? 0.5 : 1}>
      <defs>
        <clipPath id={`${id}-clip`}>
          <rect x={x} y={y} width={w} height={h} rx={8} />
        </clipPath>
        {/* 渐变按池内坐标取值：水体顶边是波形而不是直线，波带与主体共用同一条渐变才接得上色 */}
        <linearGradient id={`${id}-grad`} gradientUnits="userSpaceOnUse" x1={0} y1={-WAVE_AMP / 2} x2={0} y2={fill}>
          <stop offset="0%" stopColor={hi} />
          <stop offset="100%" stopColor={lo} />
        </linearGradient>
      </defs>
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx={8}
        fill="rgba(8,13,22,.72)"
        stroke={hot ? 'rgba(255,93,93,.55)' : INK.border2}
        strokeWidth={hot ? 2 : 1.2}
      />
      <g clipPath={`url(#${id}-clip)`}>
        {/* 组内一律用池内坐标（x 自池左沿起算、y 以水面为 0）：波形按（宽, 振幅, 周期）缓存后都是从 x=0 画起的，
            必须由这个组整体平移到池位 + 水位——只平移纵向的话波形会落在池外被裁掉。每帧只改这一个 transform，不重建路径 */}
        <g transform={`translate(${x} ${waveY})`}>
          {/* 水体主体：矩形顶边伸进波带里（而不是与波带边对边相接，那会留下一道抗锯齿接缝），
              池内看到的水面完全由波形构成——顶边若取直线，波谷会被它填平，整条水面看着就是一把尺 */}
          <rect x={0} y={WAVE_AMP / 2} width={w} height={Math.max(0, fill - WAVE_AMP / 2)} fill={`url(#${id}-grad)`} />
          {/* 正面波：可见的水面 + 一线白色高光 */}
          <g className="sf-wavec">
            <path d={waveAt(w + WAVE_P, WAVE_AMP, WAVE_P, true)} fill={`url(#${id}-grad)`} />
            <path d={waveAt(w + WAVE_P, WAVE_AMP, WAVE_P, true)} transform={`translate(${WAVE_P},0)`} fill={`url(#${id}-grad)`} />
            <path d={waveAt(w + WAVE_P, WAVE_AMP, WAVE_P, false)} stroke="rgba(255,255,255,.55)" strokeWidth={1.4} fill="none" />
            <path d={waveAt(w + WAVE_P, WAVE_AMP, WAVE_P, false)} transform={`translate(${WAVE_P},0)`} stroke="rgba(255,255,255,.55)" strokeWidth={1.4} fill="none" />
          </g>
          {/* 体内微光：水面下方一道很淡的起伏，给水体层次 */}
          {fill > 16 && (
            <g transform={`translate(0 ${shimmerDepth})`}>
              <g className="sf-wave-slow">
                <path d={waveAt(w + 34, 6, 34, false)} stroke="rgba(255,255,255,.12)" strokeWidth={1.2} fill="none" />
                <path d={waveAt(w + 34, 6, 34, false)} transform="translate(34,0)" stroke="rgba(255,255,255,.12)" strokeWidth={1.2} fill="none" />
              </g>
            </g>
          )}
          {/* 背面波：周期更长、走得更慢，和正面波交错穿行 → 水面有起伏层次 */}
          <g className="sf-wave-slow">
            <path d={waveAt(w + 34, 14, 34, false)} stroke={back} strokeWidth={2.4} fill="none" strokeLinecap="round" />
            <path d={waveAt(w + 34, 14, 34, false)} transform="translate(34,0)" stroke={back} strokeWidth={2.4} fill="none" strokeLinecap="round" />
          </g>
          {ripples.map((r, i) => (
            <Ripple key={i} x={r.x - x} y={0} size={r.size} strength={r.strength} />
          ))}
        </g>
      </g>
    </g>
  )
}
