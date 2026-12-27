import { useEffect, useMemo, useState } from 'react'
import { MacroCard } from './ui/MacroCard'
import { LoadingSkeleton } from './ui/LoadingSkeleton'
import { lastValue, yoySeries, type Point } from '../lib/seriesMath'

type Point2 = { date: string; value: number | null }

interface LiquidityData {
  current?: { netLiquidityTrn?: number | null; weeklyChangeTrn?: number | null }
  signal?: { direction?: string }
}
interface CommodityData {
  series: { code: string; data: Point2[] }[]
  spreads: { date: string; brentWti: number | null; goldOilRatio: number | null }[]
}
interface CpiData {
  series: { code: string; data: Point2[] }[]
}
interface LeadingData {
  series: { code: string; data: Point2[]; unit: string }[]
  sahmSignal: { value: number | null; triggered: boolean; status: string }
}

interface CardState {
  loading: boolean
  error: string
  values: { label: string; value: string; sub?: string }[]
}

function clean(series: { data: Point2[] } | undefined): Point[] {
  return (series?.data ?? [])
    .filter((p): p is { date: string; value: number } => p.value != null)
    .map((p) => ({ date: p.date, value: p.value }))
}

function latest(series: { data: Point2[] } | undefined): number | null {
  return lastValue(clean(series))
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url)
  const j = await r.json()
  if (!r.ok || !j.success) throw new Error(j.error || `HTTP ${r.status}`)
  return j.data as T
}

const EMPTY: CardState = { loading: true, error: '', values: [] }

/**
 * 指标总览：并行拉四个指标接口，各取 2–3 个最关键的当前读数。
 * 任一模块失败只影响自己那张卡，其余照常显示。
 */
export function IndicatorsOverview() {
  const [state, setState] = useState<Record<string, CardState>>({
    liquidity: EMPTY,
    commodities: EMPTY,
    cpi: EMPTY,
    leading: EMPTY,
  })

  useEffect(() => {
    let alive = true
    const set = (key: string, patch: Partial<CardState>) =>
      alive && setState((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }))

    getJson<LiquidityData>('/api/v1/analysis/liquidity.json')
      .then((d) => {
        const cur = d.current
        const dir = d.signal?.direction
        const dirText = dir === 'expansion' ? '扩张' : dir === 'contraction' ? '收缩' : dir ? '中性' : '--'
        set('liquidity', {
          loading: false,
          values: [
            {
              label: '净流动性',
              value: cur?.netLiquidityTrn != null ? `${cur.netLiquidityTrn.toFixed(2)}T` : '--',
              sub:
                cur?.weeklyChangeTrn != null
                  ? `周 ${cur.weeklyChangeTrn >= 0 ? '+' : ''}${cur.weeklyChangeTrn.toFixed(2)}T`
                  : undefined,
            },
            { label: '流动性方向', value: dirText },
          ],
        })
      })
      .catch((e: any) => set('liquidity', { loading: false, error: e?.message || '加载失败' }))

    getJson<CommodityData>('/api/v1/commodities.json')
      .then((d) => {
        const byCode = new Map(d.series.map((s) => [s.code, s]))
        const wti = latest(byCode.get('WTI'))
        const lastSpread = [...(d.spreads ?? [])].reverse().find((p) => p.brentWti != null || p.goldOilRatio != null)
        set('commodities', {
          loading: false,
          values: [
            { label: 'WTI 原油', value: wti != null ? `$${wti.toFixed(2)}` : '--' },
            {
              label: '布伦特 − WTI',
              value: lastSpread?.brentWti != null ? `$${lastSpread.brentWti.toFixed(2)}` : '--',
            },
            {
              label: '金油比',
              value: lastSpread?.goldOilRatio != null ? lastSpread.goldOilRatio.toFixed(1) : '--',
            },
          ],
        })
      })
      .catch((e: any) => set('commodities', { loading: false, error: e?.message || '加载失败' }))

    getJson<CpiData>('/api/v1/cpi.json')
      .then((d) => {
        const byCode = new Map(d.series.map((s) => [s.code, s]))
        const yoyOf = (code: string) => {
          const pts = clean(byCode.get(code))
          return pts.length ? lastValue(yoySeries(pts)) : null
        }
        const cpi = yoyOf('CPI')
        const core = yoyOf('CPILFESL')
        const pce = yoyOf('PCEPILFE')
        set('cpi', {
          loading: false,
          values: [
            { label: 'CPI 同比', value: cpi != null ? `${cpi.toFixed(2)}%` : '--' },
            { label: '核心 CPI 同比', value: core != null ? `${core.toFixed(2)}%` : '--' },
            { label: '核心 PCE 同比', value: pce != null ? `${pce.toFixed(2)}%` : '--' },
          ],
        })
      })
      .catch((e: any) => set('cpi', { loading: false, error: e?.message || '加载失败' }))

    getJson<LeadingData>('/api/v1/leading.json')
      .then((d) => {
        const byCode = new Map(d.series.map((s) => [s.code, s]))
        const sahm = d.sahmSignal
        const nfci = latest(byCode.get('NFCI'))
        const icsa = latest(byCode.get('ICSA'))
        set('leading', {
          loading: false,
          values: [
            {
              label: 'Sahm Rule',
              value: sahm?.value != null ? sahm.value.toFixed(2) : '--',
              sub: sahm?.triggered ? '已触发（≥ 0.5）' : '阈值 0.5',
            },
            {
              label: 'NFCI 金融状况',
              value: nfci != null ? nfci.toFixed(3) : '--',
              sub: nfci != null ? (nfci >= 0 ? '偏紧' : '偏松') : undefined,
            },
            {
              label: '初请失业金',
              value: icsa != null ? `${(icsa / 10000).toFixed(1)} 万` : '--',
            },
          ],
        })
      })
      .catch((e: any) => set('leading', { loading: false, error: e?.message || '加载失败' }))

    return () => {
      alive = false
    }
  }, [])

  const cards = useMemo(
    () => [
      {
        key: 'liquidity',
        title: '全球流动性',
        href: '/indicators/global-liquidity',
        desc: '美联储 / 欧央行 / 日央行资产负债表、RRP、TGA、净流动性、准备金、SOFR−IORB、M1/M2 剪刀差。',
      },
      {
        key: 'commodities',
        title: '大宗商品',
        href: '/indicators/commodities',
        desc: 'WTI、布伦特、Henry Hub 天然气、铜、铁矿石、IMF 全球商品价格指数，布伦特−WTI 价差与金油比。',
      },
      {
        key: 'cpi',
        title: 'CPI 通胀',
        href: '/indicators/cpi',
        desc: 'CPI、核心 CPI、PCE、核心 PCE、PPI 同比与最新值，CPI vs PCE 差异与通胀温度计。',
      },
      {
        key: 'leading',
        title: '领先指标 · 衰退预警',
        href: '/indicators/leading',
        desc: 'Sahm Rule、NFCI、初请失业金、非农、工业产出、营建许可、密歇根消费者信心。',
      },
    ],
    [],
  )

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {cards.map((c) => {
        const st = state[c.key] ?? EMPTY
        return (
          <MacroCard key={c.key} padding="md" interactive>
            <a href={c.href} className="group block">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-md font-semibold text-ink group-hover:text-accent-hover">{c.title}</h3>
                <span className="shrink-0 text-2xs text-info">进入 →</span>
              </div>
              <p className="mt-1 text-2xs leading-relaxed text-ink-3">{c.desc}</p>
            </a>
            <div className="mt-3 border-t border-line pt-2.5">
              {st.loading ? (
                <LoadingSkeleton type="number" />
              ) : st.error ? (
                <p className="text-2xs text-ink-3">数据暂不可用（{st.error}）</p>
              ) : (
                <dl className="grid grid-cols-3 gap-2">
                  {st.values.map((v) => (
                    <div key={v.label} className="min-w-0">
                      <dt className="truncate text-2xs text-ink-3" title={v.label}>
                        {v.label}
                      </dt>
                      <dd className="num truncate text-base font-semibold text-ink" title={v.value}>
                        {v.value}
                      </dd>
                      {v.sub && (
                        <dd className="truncate text-2xs text-ink-3" title={v.sub}>
                          {v.sub}
                        </dd>
                      )}
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </MacroCard>
        )
      })}
    </div>
  )
}
