import { useMemo, useState, useEffect } from 'react'
import type { EChartsOption } from 'echarts'
import { ResponsiveChartBox } from '../charts/ChartBox'
import { useChartTheme } from '../ui/theme'
import { LoadingSkeleton } from '../ui/LoadingSkeleton'
import { EmptyState, ErrorState } from '../ui/States'
import { MacroCard } from '../ui/MacroCard'
import { StatTile } from '../ui/StatTile'
import { DataTable } from '../ui/DataTable'
import { ANCHOR_CN, DIRECTION_CN, cn } from '../../lib/labels'
import { ANCHOR_EN, DIRECTION_EN } from '../../i18n/terms'
import { tr, type Lang } from '../../i18n'
import { trApi } from '../../i18n/apiText'
import {
  categoryAxis, chartAnimation, chartDataZoom, chartGrid, chartLegend,
  chartTooltip, lineSeries, valueAxis, markLine, thresholdLine, defaultZoomStart,
} from '../../lib/chartOptions'

interface Data {
  breakevenHistory: { dates: string[]; series: { name: string; tenor: string; data: (number | null)[] }[] }
  anchorDeviation: { currentDeviation10y: number | null; zScore: number | null; percentile1y: number | null; percentile5y: number | null; anchorStatus: string; anchorDesc: string }
  termStructure: { slope5y10y: number | null; fwd5y5y: number | null }
  termHistory: { dates: string[]; series: { name: string; data: (number | null)[] }[] }
  realYieldCurve: { tenors: string[]; values: (number | null)[] }
  realYieldHistory: { dates: string[]; series: { name: string; data: (number | null)[] }[] }
  zScoreHistory: { dates: string[]; data: (number | null)[] }
  inflationGap: { dates: string[]; breakeven10y: (number | null)[]; cpiYoy: (number | null)[]; gap: (number | null)[]; currentGap: number | null }
  momentum: { chg1m: number | null; chg3m: number | null; chg1y: number | null }
  forwardReturns: { devRange: string; avgReturn1m: number | null; avgReturn3m: number | null; avgReturn6m: number | null; avgReturn12m: number | null; winRate1m: number | null; winRate3m: number | null; winRate6m: number | null; winRate12m: number | null; sampleSize: number }[]
  forwardReturnsBaseline?: { avgReturn1m: number | null; avgReturn3m: number | null; avgReturn6m: number | null; avgReturn12m: number | null; sampleSize: number }
  deAnchoringEvents: { date: string; peakDeviation: number; z: number | null; ret3m: number | null; ret6m: number | null; ret12m: number | null; goldRet3m: number | null; goldRet6m: number | null; goldRet12m: number | null }[]
  currentSnapshot: { breakeven5y: number | null; breakeven10y: number | null; realYield5y: number | null; realYield10y: number | null; realYield20y: number | null; realYield30y: number | null; fedTargetPct: number }
  signal: { direction: string; strength: string; confidence: number; evidence: string[] }
  updatedAt: string
}

const STATUS_TONE: Record<string, 'neutral' | 'up' | 'warn' | 'down'> = { anchored: 'up', drifting: 'warn', deanchored: 'down' }
const STATUS_ACCENT: Record<string, 'green' | 'gold' | 'red'> = { anchored: 'green', drifting: 'gold', deanchored: 'red' }
const DIR_TONE: Record<string, 'up' | 'down' | 'neutral'> = { dovish: 'up', hawkish: 'down', neutral: 'neutral' }

const pp = (v: number | null) => v != null ? `${v >= 0 ? '+' : ''}${v.toFixed(2)}` : '--'
const pct3 = (v: any) => v == null ? '--' : `${Number(v).toFixed(3)}%`

export default function InflationAnchorDashboard({ lang = 'zh' }: { lang?: Lang }) {
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const t = useChartTheme()

  useEffect(() => {
    let alive = true
    fetch('/api/v1/analysis/inflation-anchor.json')
      .then(r => r.json())
      .then(j => { if (!alive) return; if (j.success) setData(j.data); else setError(j.error || tr(lang, '加载失败')) })
      .catch(e => alive && setError(e.message))
      .finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [lang])

  const zoom = defaultZoomStart

  const beOption = useMemo<EChartsOption | null>(() => {
    if (!data?.breakevenHistory) return null
    const { dates, series } = data.breakevenHistory
    return {
      ...chartAnimation,
      tooltip: chartTooltip(t, { valueFormatter: pct3 }),
      legend: chartLegend(t, series.map(s => trApi(lang, s.name))),
      grid: chartGrid({ top: 32, bottom: 32 }),
      xAxis: categoryAxis(t, dates),
      yAxis: valueAxis(t, { name: '%', nameTextStyle: { color: t.text3, fontSize: 10 } }),
      dataZoom: [chartDataZoom(t, { start: zoom(dates.length), end: 100 })],
      series: series.map((s, i) =>
        lineSeries(trApi(lang, s.name), s.data, t.series[i], {
          lineStyle: { width: 1.2 },
          markLine: i === 0 ? markLine([
            thresholdLine(data.currentSnapshot.fedTargetPct, t.accent, tr(lang, '联储目标 2%')),
          ]) : undefined,
        }),
      ),
    } as EChartsOption
  }, [data, t, lang])

  const devOption = useMemo<EChartsOption | null>(() => {
    if (!data?.breakevenHistory) return null
    const { dates } = data.breakevenHistory
    const devData = data.breakevenHistory.series.find(s => s.tenor === '10Y')?.data.map(v => v != null ? +(v - (data.currentSnapshot?.fedTargetPct ?? 2.0)).toFixed(3) : null) ?? []
    return {
      ...chartAnimation,
      tooltip: chartTooltip(t, { valueFormatter: (v: any) => v == null ? '--' : `${Number(v).toFixed(3)}%` }),
      grid: chartGrid({ top: 14, bottom: 32 }),
      xAxis: categoryAxis(t, dates),
      yAxis: valueAxis(t),
      dataZoom: [chartDataZoom(t, { start: zoom(dates.length), end: 100 })],
      series: [{
        name: tr(lang, '偏差'),
        type: 'bar',
        data: devData.map(v => ({ value: v, itemStyle: { color: v != null && v >= 0 ? t.downSoft : t.upSoft } })),
        markLine: markLine([
          thresholdLine(0, t.border),
          thresholdLine(0.3, t.warn, '±0.3%'),
          thresholdLine(-0.3, t.warn),
          thresholdLine(0.8, t.down, '±0.8%'),
          thresholdLine(-0.8, t.down),
        ]),
      }],
    } as EChartsOption
  }, [data, t, lang])

  const termOption = useMemo<EChartsOption | null>(() => {
    if (!data?.termHistory) return null
    const { dates, series } = data.termHistory
    return {
      ...chartAnimation,
      tooltip: chartTooltip(t, { valueFormatter: pct3 }),
      legend: chartLegend(t, series.map(s => trApi(lang, s.name))),
      grid: chartGrid({ top: 32, bottom: 32 }),
      xAxis: categoryAxis(t, dates),
      yAxis: valueAxis(t, { name: '%', nameTextStyle: { color: t.text3, fontSize: 10 } }),
      dataZoom: [chartDataZoom(t, { start: zoom(dates.length), end: 100 })],
      series: series.map((s, i) => lineSeries(trApi(lang, s.name), s.data, t.series[i], {
        lineStyle: { width: 1.2 },
      })),
    } as EChartsOption
  }, [data, t, lang])

  const ryOption = useMemo<EChartsOption | null>(() => {
    if (!data?.realYieldHistory) return null
    const { dates, series } = data.realYieldHistory
    return {
      ...chartAnimation,
      tooltip: chartTooltip(t, { valueFormatter: pct3 }),
      legend: chartLegend(t, series.map(s => trApi(lang, s.name))),
      grid: chartGrid({ top: 32, bottom: 32 }),
      xAxis: categoryAxis(t, dates),
      yAxis: valueAxis(t, { name: '%', nameTextStyle: { color: t.text3, fontSize: 10 } }),
      dataZoom: [chartDataZoom(t, { start: zoom(dates.length), end: 100 })],
      series: series.map((s, i) => lineSeries(trApi(lang, s.name), s.data, t.series[i], {
        lineStyle: { width: 1.2 },
      })),
    } as EChartsOption
  }, [data, t, lang])

  const gapOption = useMemo<EChartsOption | null>(() => {
    if (!data?.inflationGap) return null
    const { dates, breakeven10y, cpiYoy, gap } = data.inflationGap
    const legend = ['10Y 盈亏平衡', 'CPI YoY', '预期-实际缺口'].map((s) => tr(lang, s))
    return {
      ...chartAnimation,
      tooltip: chartTooltip(t, { valueFormatter: (v: any) => v == null ? '--' : `${Number(v).toFixed(2)}%` }),
      legend: chartLegend(t, legend),
      grid: chartGrid({ top: 32, bottom: 32 }),
      xAxis: categoryAxis(t, dates),
      yAxis: valueAxis(t, { name: '%', nameTextStyle: { color: t.text3, fontSize: 10 } }),
      dataZoom: [chartDataZoom(t, { start: zoom(dates.length), end: 100 })],
      series: [
        lineSeries(legend[0], breakeven10y, t.series[0], { lineStyle: { width: 1.3 } }),
        lineSeries(legend[1], cpiYoy, t.series[1], { lineStyle: { width: 1.2, type: 'dashed' } }),
        {
          name: legend[2],
          type: 'bar',
          data: gap.map(v => ({ value: v, itemStyle: { color: v != null && v >= 0 ? t.downSoft : t.upSoft } })),
        },
      ],
    } as EChartsOption
  }, [data, t, lang])

  const zOption = useMemo<EChartsOption | null>(() => {
    if (!data?.zScoreHistory) return null
    const { dates, data: arr } = data.zScoreHistory
    return {
      ...chartAnimation,
      tooltip: chartTooltip(t, { valueFormatter: (v: any) => v == null ? '--' : Number(v).toFixed(2) }),
      grid: chartGrid({ top: 14, bottom: 32 }),
      xAxis: categoryAxis(t, dates),
      yAxis: valueAxis(t),
      dataZoom: [chartDataZoom(t, { start: zoom(dates.length), end: 100 })],
      series: [lineSeries(tr(lang, '滚动 Z-Score'), arr, t.accent, {
        lineStyle: { width: 1.3 },
        markLine: markLine([
          thresholdLine(0, t.border),
          thresholdLine(1, t.warn, '+1σ'),
          thresholdLine(-1, t.warn, '±1σ'),
          thresholdLine(2, t.down, '+2σ'),
          thresholdLine(-2, t.down, '±2σ'),
        ]),
      })],
    } as EChartsOption
  }, [data, t, lang])

  if (loading) return <LoadingSkeleton type="chart" lang={lang} />
  if (error) return <ErrorState message={error} />
  if (!data) return <EmptyState title={tr(lang, '暂无数据')} />

  const a = data.anchorDeviation
  const statusTone = STATUS_TONE[a.anchorStatus] || 'neutral'
  const fmtAvg = (v: number | null) => v == null
    ? <span className="text-ink-3">--</span>
    : <span className={v >= 0 ? 'text-up' : 'text-down'}>{v.toFixed(2)}%</span>
  const fmtWin = (v: number | null) => v == null
    ? <span className="text-ink-3">--</span>
    : <span className={v >= 0.5 ? 'text-up' : 'text-down'}>{(v * 100).toFixed(0)}%</span>
  const dirTone = DIR_TONE[data.signal.direction] || 'neutral'
  const zTone: 'neutral' | 'warn' | 'down' = Math.abs(a.zScore ?? 0) >= 2 ? 'down' : Math.abs(a.zScore ?? 0) >= 1 ? 'warn' : 'neutral'
  const pct = (v: number | null) => v != null ? `${v.toFixed(0)}%` : '--'
  const rY = data.realYieldCurve.values.map(v => v != null ? `${v.toFixed(2)}%` : '--').join(' / ')
  const cur = data.currentSnapshot
  const anchorStatusLabel = lang === 'en'
    ? cn(ANCHOR_EN, a.anchorStatus)
    : cn(ANCHOR_CN, a.anchorStatus)
  const dirLabel = lang === 'en'
    ? cn(DIRECTION_EN, data.signal.direction)
    : cn(DIRECTION_CN, data.signal.direction)

  return (
    <div className="space-y-4">
      <MacroCard accent={STATUS_ACCENT[a.anchorStatus] || 'none'}>
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-4">
          <StatTile label={tr(lang, '5Y 盈亏平衡')} value={cur.breakeven5y != null ? `${cur.breakeven5y.toFixed(2)}%` : '--'} sub={cur.realYield5y != null ? `${tr(lang, '实际利率 ')}${cur.realYield5y.toFixed(2)}%` : undefined} />
          <StatTile label={tr(lang, '10Y 盈亏平衡')} value={cur.breakeven10y != null ? `${cur.breakeven10y.toFixed(2)}%` : '--'} sub={cur.realYield10y != null ? `${tr(lang, '实际利率 ')}${cur.realYield10y.toFixed(2)}%` : undefined} />
          <StatTile label={tr(lang, '10Y 偏差')} value={a.currentDeviation10y != null ? `${pp(a.currentDeviation10y)}%` : '--'} sub={tr(lang, '偏离联储 2% 目标')} tone={statusTone} />
          <StatTile label="Z-Score" value={a.zScore != null ? a.zScore.toFixed(2) : '--'} sub={tr(lang, '252 日滚动')} tone={zTone} />
          <StatTile label={tr(lang, '1Y 分位')} value={pct(a.percentile1y)} sub={a.percentile5y != null ? `${tr(lang, '5Y 分位 ')}${a.percentile5y.toFixed(0)}%` : undefined} />
          <StatTile label={tr(lang, '5Y5Y 远期')} value={data.termStructure.fwd5y5y != null ? `${data.termStructure.fwd5y5y.toFixed(2)}%` : '--'} sub={tr(lang, '2×10Y − 5Y 换算')} />
          <StatTile label={tr(lang, '5Y-10Y 斜率')} value={pp(data.termStructure.slope5y10y)} sub={`${tr(lang, '近1M ')}${pp(data.momentum.chg1m)}pp`} tone={data.termStructure.slope5y10y != null && data.termStructure.slope5y10y >= 0 ? 'warn' : 'info'} />
          <StatTile label={tr(lang, '状态')} value={anchorStatusLabel} sub={data.updatedAt} tone={statusTone} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-ink-3">
          <span className={`font-semibold ${dirTone === 'up' ? 'text-up' : dirTone === 'down' ? 'text-down' : ''}`}>{dirLabel}</span>
          <span>{tr(lang, '置信度 ')}{data.signal.confidence}%</span>
          <span>{trApi(lang, a.anchorDesc)}</span>
          {data.inflationGap.currentGap != null && (
            <span>{tr(lang, '预期溢价 ')}<span className="num">{data.inflationGap.currentGap.toFixed(2)}%</span></span>
          )}
          <span>{tr(lang, '实际利率曲线 ')}{rY}</span>
        </div>
      </MacroCard>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <MacroCard title={tr(lang, '盈亏平衡通胀率')} padding="sm">
          <ResponsiveChartBox option={beOption} deps={[beOption]} />
        </MacroCard>
        <MacroCard title={tr(lang, '10Y 偏离联储2%目标')} padding="sm">
          <ResponsiveChartBox option={devOption} deps={[devOption]} />
          <p className="mt-2 text-2xs leading-relaxed text-ink-3">
            <span className="text-warn">±0.3%</span>{tr(lang, ' = 锚定容忍带；')}<span className="text-down">±0.8%</span>{tr(lang, ' = 脱锚边界（对应状态机 anchored / drifting / deanchored）。')}
          </p>
        </MacroCard>
        <MacroCard title={tr(lang, '期限结构：5Y5Y 远期 vs 5Y-10Y 斜率')} padding="sm">
          <ResponsiveChartBox option={termOption} deps={[termOption]} />
          <p className="mt-2 text-2xs leading-relaxed text-ink-3">
            {tr(lang, '5Y5Y 远期（2×10Y−5Y）衡量 5 年后 5 年期的隐含通胀预期；斜率为正（10Y>5Y）表示市场认为长端通胀更高，反之短期压力更大。')}
          </p>
        </MacroCard>
        <MacroCard title={tr(lang, '实际利率期限结构（TIPS Real Yield）')} padding="sm">
          <ResponsiveChartBox option={ryOption} deps={[ryOption]} />
        </MacroCard>
        <MacroCard title={tr(lang, '预期 vs 已实现：10Y 盈亏平衡 vs CPI YoY')} padding="sm">
          <ResponsiveChartBox option={gapOption} deps={[gapOption]} />
          <p className="mt-2 text-2xs leading-relaxed text-ink-3">
            {tr(lang, '虚线为 CPI 同比（月频填充）。柱状为"预期−实际"缺口：正值=市场预期高于现实（通胀预期溢价），负值=预期低于现实。')}
          </p>
        </MacroCard>
        <MacroCard title={tr(lang, '10Y 偏差 252 日滚动 Z-Score')} padding="sm">
          <ResponsiveChartBox option={zOption} deps={[zOption]} />
          <p className="mt-2 text-2xs leading-relaxed text-ink-3">
            <span className="text-warn">±1σ</span>{tr(lang, ' 常态化区间边缘，')}<span className="text-down">±2σ</span>{tr(lang, ' 视为偏差脱轨信号。')}
          </p>
        </MacroCard>
      </div>

      <MacroCard title={tr(lang, '偏差分档下 S&P500 前瞻表现')}>
        {data.forwardReturns.length > 0 ? (
          <>
            <p className="mb-3 text-2xs leading-relaxed text-ink-3">
              {tr(lang, '近 10 年 10Y 通胀预期偏差处于不同区间时，S&P500 未来 1/3/6/12 个月的平均收益率与胜率；按持有期做非重叠抽样，样本为独立样本数。')}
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
                { key: 'devRange', header: tr(lang, '偏差档位'), render: (r) => trApi(lang, r.devRange) },
                { key: 'sampleSize', header: tr(lang, '独立样本'), numeric: true, render: (r) => `${r.sampleSize}${tr(lang, ' 个')}` },
                { key: 'avgReturn1m', header: tr(lang, '1M 均值'), numeric: true, render: (r) => fmtAvg(r.avgReturn1m) },
                { key: 'avgReturn3m', header: tr(lang, '3M 均值'), numeric: true, render: (r) => fmtAvg(r.avgReturn3m) },
                { key: 'avgReturn6m', header: tr(lang, '6M 均值'), numeric: true, render: (r) => fmtAvg(r.avgReturn6m) },
                { key: 'avgReturn12m', header: tr(lang, '12M 均值'), numeric: true, render: (r) => fmtAvg(r.avgReturn12m) },
                { key: 'winRate3m', header: tr(lang, '3M 胜率'), numeric: true, render: (r) => fmtWin(r.winRate3m) },
              ]}
              rows={data.forwardReturns.filter(r => r.sampleSize > 0)}
              rowKey={(r) => r.devRange}
            />
          </>
        ) : (
          <p className="py-3 text-xs text-ink-3">{tr(lang, '数据同步后将自动生成前瞻统计。')}</p>
        )}
      </MacroCard>

      <MacroCard title={tr(lang, '历史脱锚事件（|偏差| ≥ 0.8%）')} padding="sm">
        {data.deAnchoringEvents.length > 0 ? (
          <>
            <p className="mb-2 text-2xs leading-relaxed text-ink-3">
              {tr(lang, '近 10 年中通胀预期偏离 2% 目标 ±0.8% 的尖峰事件，及随后股票 / 黄金表现（%）。')}
            </p>
            <ul className="space-y-1.5">
              {[...data.deAnchoringEvents].reverse().map((e, i) => (
                <li key={i} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md border border-line bg-surface-2 px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <span className="text-ink-2">{e.date}</span>
                    <span className={`ml-2 font-semibold num ${e.peakDeviation >= 0 ? 'text-down' : 'text-up'}`}>{e.peakDeviation >= 0 ? '+' : ''}{e.peakDeviation.toFixed(2)}%</span>
                    {e.z != null && <span className="ml-2 text-ink-3">Z {e.z.toFixed(2)}</span>}
                  </div>
                  <div className="flex flex-wrap items-center gap-4 num">
                    <span className="text-ink-3">{tr(lang, '股票')}</span>
                    {[['3M', e.ret3m], ['6M', e.ret6m], ['12M', e.ret12m]].map(([label, v]) => (
                      <span key={label as string} className={(v as number) != null && (v as number) >= 0 ? 'text-up' : 'text-down'}>
                        {label} {(v as number | null) != null ? `${(v as number).toFixed(1)}%` : '--'}
                      </span>
                    ))}
                    <span className="text-ink-3">{tr(lang, '黄金')}</span>
                    {[['3M', e.goldRet3m], ['6M', e.goldRet6m], ['12M', e.goldRet12m]].map(([label, v]) => (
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
          <p className="py-3 text-xs text-ink-3">{tr(lang, '近 10 年尚未出现 |偏差|≥0.8% 的脱锚事件，或数据同步中。')}</p>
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
