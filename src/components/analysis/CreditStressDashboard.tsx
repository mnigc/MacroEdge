import { useMemo, useState, useEffect } from 'react'
import type { EChartsOption } from 'echarts'
import { ResponsiveChartBox } from '../charts/ChartBox'
import { useChartTheme } from '../ui/theme'
import { LoadingSkeleton } from '../ui/LoadingSkeleton'
import { EmptyState, ErrorState } from '../ui/States'
import { MacroCard } from '../ui/MacroCard'
import { StatTile } from '../ui/StatTile'
import { STRESS_CN, cn } from '../../lib/labels'
import { STRESS_EN } from '../../i18n/terms'
import { tr, type Lang } from '../../i18n'
import { trApi } from '../../i18n/apiText'
import { DataTable } from '../ui/DataTable'
import {
  categoryAxis, chartAnimation, chartDataZoom, chartGrid, chartLegend,
  chartTooltip, lineSeries, valueAxis, defaultZoomStart,
} from '../../lib/chartOptions'

interface Data {
  spreadHistory: { dates: string[]; series: { name: string; data: (number | null)[] }[] }
  corrHistory: { dates: string[]; series: { name: string; data: (number | null)[] }[] }
  combinedStress: { creditStress: number | null; rateStress: number | null; combinedIndex: number | null; status: string; statusDesc: string }
  currentSpread: { bbbSpread: number | null; hyOas: number | null; aaaSpread: number | null; wedge: number | null; spreadZScore: number | null; percentile5y: number | null; percentileWindow?: string }
  forwardReturns: { spreadRange: string; avgReturn1m: number | null; avgReturn3m: number | null; avgReturn6m: number | null; avgReturn12m: number | null; winRate1m: number | null; winRate3m: number | null; winRate6m: number | null; winRate12m: number | null; sampleSize: number }[]
  forwardReturnsBaseline?: { avgReturn1m: number | null; avgReturn3m: number | null; avgReturn6m: number | null; avgReturn12m: number | null; sampleSize: number }
  stressEvents: { date: string; peakSpread: number; ret3m: number | null; ret6m: number | null; ret12m: number | null }[]
  thresholds: { median: number | null; p90: number | null }
  rateCreditCorr: number | null
  signal: { direction: string; strength: string; confidence: number; evidence: string[] }
  updatedAt: string
}

const STATUS_ACCENT: Record<string, 'green' | 'gold' | 'red'> = { normal: 'green', elevated: 'gold', high_stress: 'red' }
const STATUS_COLORS: Record<string, string> = { normal: 'text-up', elevated: 'text-warn', high_stress: 'text-down' }
const STATUS_TILE_TONE: Record<string, 'up' | 'warn' | 'down'> = { normal: 'up', elevated: 'warn', high_stress: 'down' }

export default function CreditStressDashboard({ lang = 'zh' }: { lang?: Lang }) {
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const t = useChartTheme()

  useEffect(() => {
    let alive = true
    fetch('/api/v1/analysis/credit-stress.json')
      .then(r => r.json())
      .then(j => { if (!alive) return; if (j.success) setData(j.data); else setError(j.error || tr(lang, '加载失败')) })
      .catch(e => alive && setError(e.message))
      .finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [lang])

  const spreadOption = useMemo<EChartsOption | null>(() => {
    if (!data?.spreadHistory) return null
    const { dates, series } = data.spreadHistory
    const total = dates.length
    const defaultStart = defaultZoomStart(total)
    const thLine = (v: number | null, color: string, label?: string): any =>
      v == null ? null : { yAxis: v, lineStyle: { color, type: 'dashed', width: 1 }, symbol: ['none', 'none'], animation: false, label: { show: !!label, formatter: label, position: 'insideEndTop', fontSize: 9, color } }
    return {
      ...chartAnimation,
      tooltip: chartTooltip(t, { valueFormatter: (v: any) => v == null ? '--' : `${Number(v).toFixed(3)}%` }),
      legend: chartLegend(t, series.map(s => tr(lang, s.name))),
      grid: chartGrid({ top: 32, bottom: 32 }),
      xAxis: categoryAxis(t, dates),
      yAxis: valueAxis(t, { name: '%', nameTextStyle: { color: t.text3, fontSize: 10 } }),
      dataZoom: [chartDataZoom(t, { start: defaultStart, end: 100 })],
      series: series.map((s, i) =>
        lineSeries(tr(lang, s.name), s.data, t.series[i], {
          lineStyle: { width: i === 0 ? 1.3 : 1.2 },
          markLine: i === 0
            ? {
                silent: true,
                symbol: ['none', 'none'],
                animation: false,
                data: [
                  thLine(data.thresholds?.median, t.borderSoft, tr(lang, '10年中位')),
                  thLine(data.thresholds?.p90, t.warn, tr(lang, '90%分位')),
                  ...data.stressEvents.slice(-12).map((e) => ({
                    xAxis: e.date,
                    lineStyle: { color: t.down, type: 'solid', width: 1, opacity: 0.9 },
                    label: {
                      show: true,
                      formatter: e.date,
                      position: 'insideEndTop',
                      rotate: 90,
                      fontSize: 8,
                      color: t.down,
                      distance: 2,
                    },
                  })),
                ].filter(Boolean),
              }
            : undefined,
        }),
      ),
    } as EChartsOption
  }, [data, t, lang])

  const wedgeOption = useMemo<EChartsOption | null>(() => {
    if (!data?.spreadHistory) return null
    const { dates, series } = data.spreadHistory
    const wedge = series.find(s => s.name === 'BBB-HY溢价')
    if (!wedge) return null
    const total = dates.length
    const defaultStart = defaultZoomStart(total)
    return {
      ...chartAnimation,
      tooltip: chartTooltip(t, { valueFormatter: (v: any) => v == null ? '--' : `${Number(v).toFixed(3)}%` }),
      grid: chartGrid({ top: 14, bottom: 32 }),
      xAxis: categoryAxis(t, dates),
      yAxis: valueAxis(t, { name: '%', nameTextStyle: { color: t.text3, fontSize: 10 } }),
      dataZoom: [chartDataZoom(t, { start: defaultStart, end: 100 })],
      series: [
        lineSeries(tr(lang, wedge.name), wedge.data, t.series[2], {
          lineStyle: { width: 1.2 },
          markLine: {
            silent: true,
            symbol: ['none', 'none'],
            animation: false,
            data: [{
              yAxis: 0,
              lineStyle: { color: t.border, type: 'dashed' },
              label: { show: false },
            }],
          },
        }),
      ],
    } as EChartsOption
  }, [data, t, lang])

  const corrOption = useMemo<EChartsOption | null>(() => {
    if (!data?.corrHistory) return null
    const { dates, series } = data.corrHistory
    const total = dates.length
    const defaultStart = defaultZoomStart(total)
    return {
      ...chartAnimation,
      tooltip: chartTooltip(t, { valueFormatter: (v: any) => v == null ? '--' : Number(v).toFixed(3) }),
      legend: chartLegend(t, series.map(s => tr(lang, s.name))),
      grid: chartGrid({ top: 32, bottom: 32 }),
      xAxis: categoryAxis(t, dates),
      yAxis: valueAxis(t, { min: -1, max: 1 }),
      dataZoom: [chartDataZoom(t, { start: defaultStart, end: 100 })],
      series: series.map((s, i) =>
        lineSeries(tr(lang, s.name), s.data, t.series[i], {
          lineStyle: { width: 1.2 },
          markLine: i === 0
            ? {
                silent: true,
                symbol: ['none', 'none'],
                animation: false,
                label: { show: false },
                data: [
                  { yAxis: 0, lineStyle: { color: t.border, type: 'dashed', width: 1 } },
                  { yAxis: 0.3, lineStyle: { color: t.borderSoft, type: 'dashed', width: 1 } },
                  { yAxis: -0.3, lineStyle: { color: t.borderSoft, type: 'dashed', width: 1 } },
                ],
              }
            : undefined,
        }),
      ),
    } as EChartsOption
  }, [data, t, lang])

  if (loading) return <LoadingSkeleton type="chart" lang={lang} />
  if (error) return <ErrorState message={error} />
  if (!data) return <EmptyState title={tr(lang, '暂无数据')} />

  const statusClass = STATUS_COLORS[data.combinedStress.status] || 'text-ink-3'
  const statusTone = STATUS_TILE_TONE[data.combinedStress.status] || 'neutral'
  // 量纲不同：percentile5y 是 0-100 分位值（与其余分析模块一致），
  // winRate 是 0-1 比率。此前共用同一个 pct() 导致分位显示成 5000%。
  const pctRank = (v: number) => v.toFixed(0)
  const pctRate = (v: number) => (v * 100).toFixed(0)
  const fmtAvg = (v: number | null) => v == null
    ? <span className="text-ink-3">--</span>
    : <span className={v >= 0 ? 'text-up' : 'text-down'}>{v.toFixed(2)}%</span>
  const fmtWin = (v: number | null) => v == null
    ? <span className="text-ink-3">--</span>
    : <span className={v >= 0.5 ? 'text-up' : 'text-down'}>{pctRate(v)}%</span>
  const statusLabel = lang === 'en'
    ? cn(STRESS_EN, data.combinedStress.status)
    : cn(STRESS_CN, data.combinedStress.status)

  return (
    <div className="space-y-4">
      <MacroCard accent={STATUS_ACCENT[data.combinedStress.status] || 'none'}>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          <StatTile label={tr(lang, 'BBB 利差')} value={data.currentSpread.bbbSpread != null ? `${data.currentSpread.bbbSpread.toFixed(2)}%` : '--'} />
          <StatTile label={tr(lang, 'HY OAS')} value={data.currentSpread.hyOas != null ? `${data.currentSpread.hyOas.toFixed(2)}%` : '--'} />
          <StatTile label={tr(lang, 'BBB-HY 溢价')} value={data.currentSpread.wedge != null ? `${data.currentSpread.wedge.toFixed(2)}%` : '--'} sub={tr(lang, 'HY − BBB，走阔=风险资产要求更高补偿')} />
          <StatTile label={tr(lang, '历史分位')} value={data.currentSpread.percentile5y != null ? `${pctRank(data.currentSpread.percentile5y)}%` : '--'} sub={[data.currentSpread.percentileWindow, data.currentSpread.spreadZScore != null ? `Z: ${data.currentSpread.spreadZScore.toFixed(2)}` : null].filter(Boolean).join(' · ') || undefined} />
          <StatTile label={tr(lang, '复合指数')} value={data.combinedStress.combinedIndex != null ? data.combinedStress.combinedIndex.toFixed(3) : '--'} tone={statusTone} />
          <StatTile label={tr(lang, '状态')} value={statusLabel} sub={data.updatedAt} />
        </div>
        <div className="mt-3 flex items-center gap-3 text-xs text-ink-3">
          <span className={`font-semibold ${statusClass}`}>{statusLabel}</span>
          <span>{trApi(lang, data.combinedStress.statusDesc)}</span>
        </div>
      </MacroCard>

      <MacroCard title={tr(lang, '信用利差与高收益债利差走势')} padding="sm">
        <ResponsiveChartBox option={spreadOption} deps={[spreadOption]} />
        <p className="mt-2 text-2xs leading-relaxed text-ink-3">
          <span className="text-warn">{tr(lang, '90% 分位虚线')}</span>{tr(lang, ' = 历史高压力线；')}<span className="text-down">{tr(lang, '红竖线')}</span>{tr(lang, ' = BBB 利差突破该线进入高压区间时的尖峰日期（见下方"历史信用压力事件"）。')}
        </p>
      </MacroCard>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <MacroCard title={tr(lang, 'BBB-HY 溢价（信用溢价）')} padding="sm">
          <ResponsiveChartBox option={wedgeOption} deps={[wedgeOption]} />
        </MacroCard>
        <MacroCard title={tr(lang, '利差-利率滚动相关（日变动）')} padding="sm">
          <ResponsiveChartBox option={corrOption} deps={[corrOption]} />
        </MacroCard>
      </div>

      <MacroCard title={tr(lang, 'BBB 利差分档下 S&P500 前瞻表现')}>
        {data.forwardReturns.length > 0 ? (
          <>
            <p className="mb-3 text-2xs leading-relaxed text-ink-3">
              {tr(lang, '近 10 年 BBB 信用利差处于不同区间时，S&P500 未来 1/3/6/12 个月的平均收益率与胜率；按持有期做非重叠抽样，样本为独立样本数。')}
            </p>
            {data.forwardReturnsBaseline && (
              <p className="mb-3 text-2xs leading-relaxed text-ink-3">
                {tr(lang, '无条件基线（1M / 3M / 6M / 12M）：')}
                {[data.forwardReturnsBaseline.avgReturn1m, data.forwardReturnsBaseline.avgReturn3m, data.forwardReturnsBaseline.avgReturn6m, data.forwardReturnsBaseline.avgReturn12m]
                  .map((v) => v == null ? '--' : `${v.toFixed(2)}%`).join(' / ')}
              </p>
            )}
            <DataTable
              columns={[
                { key: 'spreadRange', header: tr(lang, '利差档位'), render: (r) => trApi(lang, r.spreadRange) },
                { key: 'sampleSize', header: tr(lang, '独立样本'), numeric: true, render: (r) => `${r.sampleSize}${tr(lang, ' 个')}` },
                { key: 'avgReturn1m', header: tr(lang, '1M 均值'), numeric: true, render: (r) => fmtAvg(r.avgReturn1m) },
                { key: 'avgReturn3m', header: tr(lang, '3M 均值'), numeric: true, render: (r) => fmtAvg(r.avgReturn3m) },
                { key: 'avgReturn6m', header: tr(lang, '6M 均值'), numeric: true, render: (r) => fmtAvg(r.avgReturn6m) },
                { key: 'avgReturn12m', header: tr(lang, '12M 均值'), numeric: true, render: (r) => fmtAvg(r.avgReturn12m) },
                { key: 'winRate3m', header: tr(lang, '3M 胜率'), numeric: true, render: (r) => fmtWin(r.winRate3m) },
              ]}
              rows={data.forwardReturns.filter(r => r.sampleSize > 0)}
              rowKey={(r) => r.spreadRange}
            />
          </>
        ) : (
          <p className="py-3 text-xs text-ink-3">{tr(lang, '数据同步后将自动生成前瞻统计。')}</p>
        )}
      </MacroCard>

      <MacroCard title={tr(lang, '历史信用压力事件')} padding="sm">
        {data.stressEvents.length > 0 ? (
          <>
            <p className="mb-2 text-2xs leading-relaxed text-ink-3">
              {tr(lang, '近 10 年中 BBB 利差突破 90% 分位的尖峰事件及 S&P500 随后表现。')}
            </p>
            <ul className="space-y-1.5">
              {[...data.stressEvents].reverse().map((e, i) => (
                <li key={i} className="flex justify-between items-center rounded-md border border-line bg-surface-2 px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <span className="text-ink-2">{e.date}</span>
                    <span className="ml-2 text-ink-3">{tr(lang, '峰值 ')}<span className="num">{e.peakSpread.toFixed(2)}%</span></span>
                  </div>
                  <div className="flex items-center gap-3 num shrink-0">
                    {[
                      ['3M', e.ret3m],
                      ['6M', e.ret6m],
                      ['12M', e.ret12m],
                    ].map(([label, v]) => (
                      <span key={label as string} className={(v as number) != null && (v as number) >= 0 ? 'text-up' : 'text-down'}>
                        {label} {(v as number | null) != null ? `${(v as number).toFixed(1)}%` : '--'}
                      </span>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="py-3 text-xs text-ink-3">{tr(lang, '近 10 年尚未出现高压力事件，或数据同步中。')}</p>
        )}
      </MacroCard>

      <MacroCard title={tr(lang, '分析依据')} padding="sm">
        <ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-ink-2">
          {data.signal.evidence.map((e, i) => <li key={i}>{trApi(lang, e)}</li>)}
          {data.signal.evidence.length === 0 && <li className="text-ink-3">{tr(lang, '暂无显著信号')}</li>}
        </ul>
      </MacroCard>
    </div>
  )
}
