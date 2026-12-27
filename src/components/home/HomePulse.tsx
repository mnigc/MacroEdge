import { useEffect, useState } from 'react'
import { t, type Lang } from '../../i18n'
import { DIRECTION_EN, REGIME_EN, REGIME_SIGNAL_EN } from '../../i18n/terms'

/**
 * 首页首屏「实时状态面板」。
 *
 * 只取三个轻量端点（合计约 65KB），不碰 gold/correlation（1.8MB）与
 * global-liquidity（500KB）这类重端点；所有数值来自实时 API，
 * 取不到就显示「数据源未就绪 / Data source unavailable」，绝不补数或编造。
 */
interface RegimeSignal {
  name: string
  value: string | number
  score: -1 | 0 | 1
  detail?: string
}

interface PulseData {
  consensus: {
    overall: number
    confidence: number
    direction: string
    riskSeries: number[]
  } | null
  regime: {
    regime: string
    label: string
    confidence: number
    updatedAt: string
    signals: RegimeSignal[]
  } | null
  liquidity: {
    percentile5y: number
    netLiquidityTrn: number
    statusDesc: string
    asOf: string
  } | null
}

const EMPTY: PulseData = { consensus: null, regime: null, liquidity: null }

async function getJson(url: string, signal: AbortSignal) {
  const r = await fetch(url, { signal })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const j = await r.json()
  if (!j?.success || !j?.data) throw new Error(j?.error || 'empty')
  return j.data
}

function Sparkline({ values, tone }: { values: number[]; tone: 'up' | 'down' | 'neutral' }) {
  const pts = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  if (pts.length < 2) return <div className="hp-spark hp-spark--empty" />

  const w = 160
  const h = 40
  const min = Math.min(...pts)
  const max = Math.max(...pts)
  const span = max - min || 1
  const coords = pts.map((v, i) => [
    (i / (pts.length - 1)) * w,
    h - 4 - ((v - min) / span) * (h - 8),
  ])
  const line = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')
  const area = `${line} L${w} ${h} L0 ${h} Z`
  const [lx, ly] = coords[coords.length - 1]

  return (
    <svg className="hp-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={`hpFill-${tone}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#hpFill-${tone})`} />
      <path className="hp-spark-line" d={line} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={lx} cy={ly} r="2.6" fill="currentColor" />
    </svg>
  )
}

/** 数字入场滚动；尊重 prefers-reduced-motion */
function useCountUp(target: number | null, decimals = 0) {
  const [value, setValue] = useState<number | null>(null)
  useEffect(() => {
    if (target == null || !Number.isFinite(target)) {
      setValue(null)
      return
    }
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduce) {
      setValue(target)
      return
    }
    const dur = 650
    const t0 = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / dur)
      const eased = 1 - Math.pow(1 - p, 3)
      setValue(+(target * eased).toFixed(decimals))
      if (p < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [target, decimals])
  return value
}

function directionLabel(lang: Lang, direction: string): string {
  if (lang === 'en') return DIRECTION_EN[direction] ?? direction
  return direction === 'bullish' ? '偏多' : direction === 'bearish' ? '偏空' : '中性'
}

function ConsensusTile({ d, lang }: { d: PulseData['consensus']; lang: Lang }) {
  const shown = useCountUp(d?.overall ?? null)
  const tone = d == null ? 'neutral' : d.overall >= 15 ? 'up' : d.overall <= -15 ? 'down' : 'neutral'
  const series = (d?.riskSeries ?? []).filter((v): v is number => typeof v === 'number' && Number.isFinite(v)).slice(-48)

  return (
    <a className="hp-tile" href={lang === 'en' ? '/en/method#consensus' : '/analysis/macro-consensus'}>
      <div className="hp-tile-head">
        <span className="hp-label">{t(lang, 'pulse.consensus')}</span>
        <span className="hp-arrow" aria-hidden="true">↗</span>
      </div>
      <div className="hp-tile-body">
        <div className="hp-value-wrap">
          {shown == null ? (
            <span className="hp-na">{t(lang, 'pulse.pending')}</span>
          ) : (
            <div className="hp-value num">
              {shown}
              <span className="hp-unit">/100</span>
            </div>
          )}
          <div className="hp-sub">
            {d
              ? `${t(lang, 'pulse.confidence', { n: d.confidence })} · ${directionLabel(lang, d.direction)}`
              : t(lang, 'pulse.unready')}
          </div>
        </div>
        <div className={`hp-spark-wrap hp-tone-${tone}`}>
          <Sparkline values={series} tone={tone} />
        </div>
      </div>
      <div className="hp-bar">
        <span className="hp-bar-fill" style={{ width: d ? `${Math.max(2, Math.min(100, d.overall))}%` : '0%' }} />
      </div>
    </a>
  )
}

function RegimeTile({ d, lang }: { d: PulseData['regime']; lang: Lang }) {
  const pos = d?.signals.filter((s) => s.score === 1).length ?? 0
  const neg = d?.signals.filter((s) => s.score === -1).length ?? 0
  const label = d ? (lang === 'en' ? REGIME_EN[d.regime] ?? d.label : d.label) : null

  return (
    <a className="hp-tile" href={lang === 'en' ? '/en/method#regime' : '/signals/regime'}>
      <div className="hp-tile-head">
        <span className="hp-label">{t(lang, 'pulse.regime')}</span>
        <span className="hp-arrow" aria-hidden="true">↗</span>
      </div>
      <div className="hp-tile-body">
        <div className="hp-value-wrap">
          {label ? (
            <div className="hp-value hp-value--text">{label}</div>
          ) : (
            <span className="hp-na">{t(lang, 'pulse.pending')}</span>
          )}
          <div className="hp-sub">
            {d ? `${t(lang, 'pulse.confidence', { n: d.confidence })} · ${d.updatedAt}` : t(lang, 'pulse.unready')}
          </div>
        </div>
        <div className="hp-votes">
          <span className="hp-vote hp-vote--up num">{pos} {t(lang, 'pulse.bullish')}</span>
          <span className="hp-vote hp-vote--down num">{neg} {t(lang, 'pulse.bearish')}</span>
        </div>
      </div>
      <div className="hp-dots" aria-hidden="true">
        {(d?.signals ?? []).slice(0, 8).map((s, i) => (
          <span key={`${s.name}-${i}`} className={`hp-dot hp-dot--${s.score === 1 ? 'up' : s.score === -1 ? 'down' : 'flat'}`} />
        ))}
        {!d && Array.from({ length: 8 }, (_, i) => <span key={i} className="hp-dot hp-dot--flat" />)}
      </div>
    </a>
  )
}

function LiquidityTile({ d, lang }: { d: PulseData['liquidity']; lang: Lang }) {
  const shown = useCountUp(d?.percentile5y ?? null, 1)
  const tone = d == null ? 'neutral' : d.percentile5y >= 60 ? 'up' : d.percentile5y <= 40 ? 'down' : 'neutral'

  return (
    <a className="hp-tile" href={lang === 'en' ? '/en/method#liquidity' : '/indicators/global-liquidity'}>
      <div className="hp-tile-head">
        <span className="hp-label">{t(lang, 'pulse.liquidity')}</span>
        <span className="hp-arrow" aria-hidden="true">↗</span>
      </div>
      <div className="hp-tile-body">
        <div className="hp-value-wrap">
          {shown == null ? (
            <span className="hp-na">{t(lang, 'pulse.pending')}</span>
          ) : (
            <div className={`hp-value num ${tone === 'down' ? 'hp-value--down' : tone === 'up' ? 'hp-value--up' : ''}`}>
              {shown}
              <span className="hp-unit">%</span>
            </div>
          )}
          <div className="hp-sub">
            {d
              ? `${d.netLiquidityTrn.toFixed(2)} ${t(lang, 'pulse.trillion')} · ${d.asOf}`
              : t(lang, 'pulse.unready')}
          </div>
        </div>
        <div className="hp-ring" aria-hidden="true">
          <svg viewBox="0 0 44 44">
            <circle className="hp-ring-track" cx="22" cy="22" r="17" />
            <circle
              className={`hp-ring-fill hp-tone-${tone}`}
              cx="22" cy="22" r="17"
              strokeDasharray={`${d ? (d.percentile5y / 100) * 106.8 : 0} 106.8`}
            />
          </svg>
        </div>
      </div>
      <div className="hp-foot">{d && lang === 'zh' ? d.statusDesc : t(lang, 'pulse.footFallback')}</div>
    </a>
  )
}

export default function HomePulse({ lang = 'zh' }: { lang?: Lang }) {
  const [data, setData] = useState<PulseData>(EMPTY)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 12000)

    Promise.allSettled([
      getJson('/api/v1/analysis/macro-consensus.json', ctrl.signal),
      getJson('/api/v1/regime.json', ctrl.signal),
      getJson('/api/v1/analysis/liquidity.json', ctrl.signal),
    ]).then(([consensus, regime, liquidity]) => {
      const c = consensus.status === 'fulfilled' ? consensus.value : null
      const r = regime.status === 'fulfilled' ? regime.value : null
      const l = liquidity.status === 'fulfilled' ? liquidity.value : null
      setData({
        consensus: c ? {
          overall: Number(c.consensusScore?.overall ?? NaN),
          confidence: Number(c.consensusScore?.confidence ?? NaN),
          direction: String(c.consensusScore?.direction ?? ''),
          riskSeries: Array.isArray(c.historicalConsensus?.risk) ? c.historicalConsensus.risk : [],
        } : null,
        regime: r ? {
          regime: String(r.regime ?? 'UNKNOWN'),
          label: String(r.label ?? '未知'),
          confidence: Number(r.confidence ?? 0),
          updatedAt: String(r.updatedAt ?? ''),
          signals: Array.isArray(r.signals) ? r.signals : [],
        } : null,
        liquidity: l ? {
          percentile5y: Number(l.current?.percentile5y ?? NaN),
          netLiquidityTrn: Number(l.current?.netLiquidityTrn ?? NaN),
          statusDesc: String(l.signal?.statusDesc ?? ''),
          asOf: String(l.current?.asOf ?? ''),
        } : null,
      })
      setReady(true)
    }).finally(() => clearTimeout(timer))

    return () => {
      ctrl.abort()
      clearTimeout(timer)
    }
  }, [])

  const signals = data.regime?.signals ?? []

  return (
    <div className="hp-root" data-ready={ready ? '1' : '0'}>
      <div className="hp-instrument-head">
        <span className="hp-live"><span className="hp-live-dot" /> {t(lang, 'pulse.head')}</span>
        <span className="hp-instrument-meta">{t(lang, 'pulse.meta')}</span>
      </div>

      <div className="hp-grid">
        <ConsensusTile d={Number.isFinite(data.consensus?.overall ?? NaN) ? data.consensus : null} lang={lang} />
        <RegimeTile d={data.regime} lang={lang} />
        <LiquidityTile d={Number.isFinite(data.liquidity?.percentile5y ?? NaN) ? data.liquidity : null} lang={lang} />
      </div>

      <div className="hp-tape" aria-label={t(lang, 'pulse.tapeLabel')}>
        <span className="hp-tape-label">{t(lang, 'pulse.tapeLabel')}</span>
        <div className="hp-tape-items">
          {signals.length > 0 ? signals.map((s) => (
            <span key={s.name} className="hp-tape-item" title={s.detail || s.name}>
              <i className={`hp-dot hp-dot--${s.score === 1 ? 'up' : s.score === -1 ? 'down' : 'flat'}`} />
              <span className="hp-tape-name">{lang === 'en' ? REGIME_SIGNAL_EN[s.name] ?? s.name : s.name}</span>
              <b className="num">{s.value}</b>
            </span>
          )) : (
            <span className="hp-tape-empty">{t(lang, 'pulse.tapeLoading')}</span>
          )}
        </div>
      </div>
    </div>
  )
}
