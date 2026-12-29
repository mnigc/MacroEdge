import { useState, useMemo, useEffect } from 'react'
import type { EChartsOption } from 'echarts'
import { ResponsiveChartBox } from '../charts/ChartBox'
import { useChartTheme } from '../ui/theme'
import { LoadingSkeleton } from '../ui/LoadingSkeleton'
import { EmptyState, ErrorState } from '../ui/States'
import { MacroCard } from '../ui/MacroCard'
import { StatTile } from '../ui/StatTile'
import { CURVE_SIGNAL_CN, cn } from '../../lib/labels'
import { CURVE_SIGNAL_EN, REGIME_EN } from '../../i18n/terms'
import { indexLabel } from '../../lib/regimeMeta'
import { tr, type Lang } from '../../i18n'
import { trApi } from '../../i18n/apiText'
import {
  categoryAxis, chartAnimation, chartDataZoom, chartGrid, chartLegend,
  chartTooltip, lineSeries, valueAxis, eventLine, defaultZoomStart,
} from '../../lib/chartOptions'

interface Data {
  curveHistory: { dates: string[]; tenors: { name: string; data: (number | null)[] }[] }
  spreadHistory: { date: string; spread10y2y: number | null; shape: string }[]
  regimeTransitions: { fromRegime: string; toRegime: string; date: string; spreadAtTransition: number | null }[]
  forwardReturns: ForwardBucket[]
  forwardReturnsByIndex: ForwardByIndex[]
  inversionPeriods: InversionPeriod[]
  currentSpread: { spread10y2y: number | null; percentile1y: number | null; percentile5y: number | null; zScore: number | null; inversionMonths: number; signal: string; signalDesc: string }
  updatedAt: string
}

interface ForwardBucket {
  spreadRange: string
  avgReturn1m: number | null
  avgReturn3m: number | null
  avgReturn6m: number | null
  avgReturn12m: number | null
  winRate1m: number | null
  winRate3m: number | null
  winRate6m: number | null
  winRate12m: number | null
  sampleSize: number
}

interface ForwardByIndex {
  symbol: string
  nameZh: string
  buckets: ForwardBucket[]
}

interface InversionPeriod {
  start: string
  end: string
}

const SIGNAL_ACCENT: Record<string, 'green' | 'red' | 'gold' | 'none'> = { strong_buy: 'green', buy: 'green', neutral: 'none', warning: 'gold', strong_warning: 'red' }
const SIGNAL_COLORS: Record<string, string> = { strong_buy: 'text-up', buy: 'text-up', neutral: 'text-ink-3', warning: 'text-warn', strong_warning: 'text-down' }

export default function YieldCurveRegimeDashboard({ lang = 'zh' }: { lang?: Lang }) {
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [summaryIndex, setSummaryIndex] = useState('^GSPC')
  const t = useChartTheme()

  useEffect(() => {
    let alive = true
    fetch('/api/v1/analysis/yield-curve-regime.json')
      .then(r => r.json())
      .then(j => { if (!alive) return; if (j.success) setData(j.data); else setError(j.error || tr(lang, '加载失败')) })
      .catch(e => alive && setError(e.message))
      .finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [lang])

  const regimeName = (code: string) =>
    lang === 'en' ? REGIME_EN[code] ?? code : code

  const spreadOption = useMemo<EChartsOption | null>(() => {
    if (!data?.spreadHistory) return null
    const dates = data.spreadHistory.map(p => p.date)
    const spreadData = data.spreadHistory.map(p => p.spread10y2y)
    const total = dates.length
    const defaultStart = defaultZoomStart(total)
    return {
      ...chartAnimation,
      tooltip: chartTooltip(t, { valueFormatter: (v: any) => v == null ? '--' : `${Number(v).toFixed(3)}%` }),
      grid: chartGrid({ top: 14, bottom: 32 }),
      xAxis: categoryAxis(t, dates),
      yAxis: valueAxis(t, { name: '%', nameTextStyle: { color: t.text3, fontSize: 10 } }),
      dataZoom: [chartDataZoom(t, { start: defaultStart, end: 100 })],
        series: [{
          name: '10Y-2Y',
          type: 'line',
          data: spreadData,
          smooth: true,
          showSymbol: false,
          lineStyle: { width: 1.2, color: t.series[2] },
        itemStyle: { color: t.series[2] },
        markArea: {
          silent: true,
          data: (data.inversionPeriods ?? []).map((iv) => [
            {
              xAxis: iv.start,
              itemStyle: { color: t.downBg },
              label: { show: false },
            },
            { xAxis: iv.end },
          ]),
        },
        markLine: {
          silent: true,
          symbol: ['none', 'none'],
          animation: false,
          data: [
            { yAxis: 0, lineStyle: { color: t.border, type: 'dashed' }, label: { show: false } },
            ...(data.regimeTransitions ?? [])
              .slice(-8)
              .map((r) => {
                const isRiskOff = r.toRegime === 'RISK_OFF' || r.toRegime === 'STAGFLATION'
                return eventLine(r.date, isRiskOff ? t.down : t.up, `${regimeName(r.fromRegime)}→${regimeName(r.toRegime)}`)
              }),
          ],
        },
      }],
    } as EChartsOption
  }, [data, t, lang])

  const curveOption = useMemo<EChartsOption | null>(() => {
    if (!data?.curveHistory) return null
    const { dates, tenors } = data.curveHistory
    const total = dates.length
    const defaultStart = defaultZoomStart(total)
    return {
      ...chartAnimation,
      tooltip: chartTooltip(t, { valueFormatter: (v: any) => v == null ? '--' : `${Number(v).toFixed(3)}%` }),
      legend: chartLegend(t, tenors.map(tn => tr(lang, tn.name))),
      grid: chartGrid({ top: 32, bottom: 32 }),
      xAxis: categoryAxis(t, dates),
      yAxis: valueAxis(t, { name: '%', nameTextStyle: { color: t.text3, fontSize: 10 } }),
      dataZoom: [chartDataZoom(t, { start: defaultStart, end: 100 })],
      series: tenors.map((tn, i) => lineSeries(tr(lang, tn.name), tn.data, t.series[i % t.series.length], { lineStyle: { width: i === 0 ? 1 : 1.2 } })),
    } as EChartsOption
  }, [data, t, lang])

  if (loading) return <LoadingSkeleton type="chart" lang={lang} />
  if (error) return <ErrorState message={error} />
  if (!data) return <EmptyState title={tr(lang, '暂无数据')} />

  const sigTone = SIGNAL_COLORS[data.currentSpread.signal] || 'text-ink-3'
  const signalLabel = lang === 'en'
    ? cn(CURVE_SIGNAL_EN, data.currentSpread.signal)
    : cn(CURVE_SIGNAL_CN, data.currentSpread.signal)

  const forwardByIndex = data.forwardReturnsByIndex ?? []
  const currentForward =
    forwardByIndex.find((f) => f.symbol === summaryIndex) ?? forwardByIndex[0] ?? null

  return (
    <div className="space-y-4">
      <MacroCard accent={SIGNAL_ACCENT[data.currentSpread.signal] || 'none'}>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <StatTile label={tr(lang, '10Y-2Y 利差')} value={data.currentSpread.spread10y2y != null ? `${data.currentSpread.spread10y2y.toFixed(2)}%` : '--'} tone={data.currentSpread.spread10y2y != null && data.currentSpread.spread10y2y < 0 ? 'down' : 'neutral'} />
          <StatTile label={tr(lang, '1Y 百分位')} value={data.currentSpread.percentile1y != null ? `${data.currentSpread.percentile1y.toFixed(0)}%` : '--'} />
          <StatTile label={tr(lang, '5Y 百分位')} value={data.currentSpread.percentile5y != null ? `${data.currentSpread.percentile5y.toFixed(0)}%` : '--'} />
          <StatTile label="Z-Score" value={data.currentSpread.zScore != null ? data.currentSpread.zScore.toFixed(2) : '--'} tone={Math.abs(data.currentSpread.zScore ?? 0) > 1 ? 'warn' : 'neutral'} />
          <StatTile label={tr(lang, '倒挂月数')} value={`${data.currentSpread.inversionMonths}`} tone={data.currentSpread.inversionMonths > 0 ? 'down' : 'neutral'} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <span className={`rounded-sm border border-line bg-surface-2 px-2 py-0.5 text-2xs font-bold ${sigTone}`}>
            {signalLabel}
          </span>
          <span className="text-xs leading-relaxed text-ink-2">{trApi(lang, data.currentSpread.signalDesc)}</span>
        </div>
        <div className="mt-2 grid gap-1 text-2xs leading-relaxed text-ink-3">
          <span>{tr(lang, '分位：1/5 年 ')}{data.currentSpread.percentile1y != null ? `${data.currentSpread.percentile1y.toFixed(0)}%` : '--'} / {data.currentSpread.percentile5y != null ? `${data.currentSpread.percentile5y.toFixed(0)}%` : '--'}{tr(lang, '，越接近 100% 越逼近历史极端。')}</span>
          <span>{tr(lang, 'Z-Score：')}{data.currentSpread.zScore != null ? data.currentSpread.zScore.toFixed(2) : '--'}{tr(lang, '，|Z| > 1 视为对中枢显著偏离。')}</span>
          <span>{tr(lang, '倒挂月数：')}{data.currentSpread.inversionMonths}{tr(lang, ' 个月；> 3 个月需警惕衰退，> 6 个月历史上多预示风险。')}</span>
        </div>
      </MacroCard>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <MacroCard title={tr(lang, '10Y-2Y 利差走势')} padding="sm">
          <ResponsiveChartBox option={spreadOption} deps={[spreadOption]} />
          {data.regimeTransitions.length > 0 && (
            <p className="mt-2 text-2xs leading-relaxed text-ink-3">
              <span className="text-down">{tr(lang, '红色背景带')}</span>{tr(lang, '：倒挂区间（利差 < 0）；')}
              <span className="text-up">{tr(lang, '绿色竖线')}</span>{tr(lang, '：转向风险偏好体制；')}
              <span className="text-down">{tr(lang, '红色竖线')}</span>{tr(lang, '：转向风险规避/滞胀；观察信号后利差是否持续倒挂或回升。')}
            </p>
          )}
        </MacroCard>
        <MacroCard title={tr(lang, '收益率曲线')} padding="sm">
          <ResponsiveChartBox option={curveOption} deps={[curveOption]} />
        </MacroCard>
      </div>

      {data.regimeTransitions.length > 0 && (
        <MacroCard title={tr(lang, '近期体制转换')} padding="sm">
          <div className="space-y-1.5">
            {[...data.regimeTransitions].slice(-5).reverse().map((r, i) => (
              <div key={i} className="flex justify-between items-center py-1.5 border-b border-line last:border-0 text-xs">
                <span className="text-ink-2">{r.date}</span>
                <span className="text-ink-3">{regimeName(r.fromRegime)} → {regimeName(r.toRegime)}</span>
                {r.spreadAtTransition != null && <span className="num">{r.spreadAtTransition.toFixed(2)}%</span>}
              </div>
            ))}
          </div>
        </MacroCard>
      )}

      <MacroCard
        title={tr(lang, '利差区间前瞻收益')}
        padding="sm"
        badge={
          forwardByIndex.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {forwardByIndex.map((idx) => (
                <button
                  key={idx.symbol}
                  type="button"
                  onClick={() => setSummaryIndex(idx.symbol)}
                  className={`rounded-sm border px-2 py-0.5 text-2xs transition-colors duration-1 ease-terminal ${
                    currentForward?.symbol === idx.symbol
                      ? 'border-accent bg-accent/15 text-ink'
                      : 'border-line bg-surface-2 text-ink-3 hover:text-ink-2'
                  }`}
                >
                  {indexLabel(lang, idx.symbol, idx.nameZh)}
                </button>
              ))}
            </div>
          ) : undefined
        }
      >
        <p className="mb-3 text-2xs leading-relaxed text-ink-3">
          {tr(lang, '历史上当 10Y-2Y 利差落在各区间时，')}
          {currentForward ? indexLabel(lang, currentForward.symbol, currentForward.nameZh) : 'S&P 500'}
          {tr(lang, ' 在 1/3/6 个月后的平均收益；胜率列为该区间 12 个月后上涨的比例。以下为历史统计、非预测，且不同指数口径有差异。')}
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-line text-ink-3">
                <th className="py-1.5 text-left font-medium">{tr(lang, '区间')}</th>
                <th className="py-1.5 text-right font-medium">{tr(lang, '1M 均值')}</th>
                <th className="py-1.5 text-right font-medium">{tr(lang, '3M 均值')}</th>
                <th className="py-1.5 text-right font-medium">{tr(lang, '6M 均值')}</th>
                <th className="py-1.5 text-right font-medium">{tr(lang, '胜率(12M)')}</th>
                <th className="py-1.5 text-right font-medium">{tr(lang, '样本')}</th>
              </tr>
            </thead>
            <tbody>
              {(currentForward?.buckets ?? []).filter(r => r.sampleSize > 0).map((r, i) => (
                <tr key={i} className="border-b border-line last:border-0">
                  <td className="py-1.5 text-ink-2">{trApi(lang, r.spreadRange)}</td>
                  <td className="py-1.5 text-right num">{r.avgReturn1m != null ? `${r.avgReturn1m.toFixed(2)}%` : '--'}</td>
                  <td className="py-1.5 text-right num">{r.avgReturn3m != null ? `${r.avgReturn3m.toFixed(2)}%` : '--'}</td>
                  <td className="py-1.5 text-right num">{r.avgReturn6m != null ? `${r.avgReturn6m.toFixed(2)}%` : '--'}</td>
                  <td className="py-1.5 text-right num">{r.winRate12m != null ? `${(r.winRate12m * 100).toFixed(0)}%` : '--'}</td>
                  <td className="py-1.5 text-right num text-ink-3">{r.sampleSize}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </MacroCard>
    </div>
  )
}
