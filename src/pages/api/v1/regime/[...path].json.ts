export const prerender = false

import { loadAssetPrices, loadSeries, loadTable } from '../../../../lib/data'
import { withCache } from '../../../../lib/cache'
import type { Anomaly, BacktestSnapshot, BacktestSummary } from '../../../../lib/core'

// 「一年前」基期的最大允许偏差：月频序列发布常滞后数周，超窗视为基期缺失
const YoY_WINDOW_DAYS = 45

// 同 regime.json：只在「序列无记录」时返回 null；静态文件读取失败向上抛，
// 由外层统一返回 500，避免全空 anomalies 以 200 被边缘缓存保存。
async function yoyAtDate(code: string, asOf: string, _region: string = 'US'): Promise<number | null> {
  const rows = await loadSeries(code, 0)
  const recent: { date: string; value: number }[] = []
  for (let i = rows.length - 1; i >= 0 && recent.length < 24; i--) {
    if (rows[i].date <= asOf) recent.push(rows[i])
  }
  if (recent.length < 2) return null
  const current = recent[0].value
  const asOfMs = new Date(recent[0].date).getTime()
  const yearAgoTargetMs = asOfMs - 365.25 * 24 * 3600 * 1000
  let yearAgo: number | null = null
  let minDiff = Number.POSITIVE_INFINITY
  for (const r of recent) {
    const diff = Math.abs(new Date(r.date).getTime() - yearAgoTargetMs)
    if (diff < minDiff) { minDiff = diff; yearAgo = r.value }
  }
  // 基期距「一年前」过远（序列历史不足或断档）→ 不产出失真的同比
  if (yearAgo == null || yearAgo === 0 || minDiff > YoY_WINDOW_DAYS * 24 * 3600 * 1000) return null
  return +(((current - yearAgo) / yearAgo) * 100).toFixed(2)
}

async function latestVal(code: string, _region: string = 'US'): Promise<number | null> {
  const rows = await loadSeries(code, 1)
  return rows.length ? rows[rows.length - 1].value : null
}

async function latestYoY(code: string, region: string = 'US'): Promise<number | null> {
  return yoyAtDate(code, new Date().toISOString().slice(0, 10), region)
}

async function valNDaysAgo(code: string, offset: number, _region: string = 'US'): Promise<number | null> {
  const rows = await loadSeries(code, offset + 1)
  return rows.length > offset ? rows[rows.length - 1 - offset].value : null
}

async function detectAnomalies(): Promise<Anomaly[]> {
  const anomalies: Anomaly[] = []

  // 各序列读取互相独立，一次性并行发出（isolate 级缓存共享，冷启动只读一次文件）
  const [dgs10, dgs2, vix, bbb, cpi, fedfunds, cfnai, dfii10, t10yie, vixPrev] = await Promise.all([
    latestVal('DGS10'),
    latestVal('DGS2'),
    latestVal('VIXCLS'),
    latestVal('BAMLC0A4CBBB'),
    latestYoY('CPI'),
    latestVal('FEDFUNDS'),
    latestVal('CFNAI'),
    latestVal('DFII10'),
    latestVal('T10YIE'),
    valNDaysAgo('VIXCLS', 22),
  ])

  // 数据缺失的检查直接跳过，不再用硬编码默认值冒充真实数据触发/压制异常信号
  const slope = dgs10 != null && dgs2 != null ? dgs10 - dgs2 : null

  if (slope != null && slope < -0.5) {
    anomalies.push({
      id: 'yield-curve-deep-inversion',
      title: '深度收益率曲线倒挂',
      description: '10Y-2Y 利差深度倒挂，历史衰退信号',
      severity: 'high', indicator: 'DGS10, DGS2',
      currentValue: `${slope.toFixed(2)}%`, threshold: '< -0.50%',
    })
  }

  if (bbb != null && vix != null && bbb > 2.5 && vix > 25) {
    anomalies.push({
      id: 'credit-panic',
      title: '信用市场恐慌',
      description: '信用利差扩大 + 波动率飙升，系统性压力信号',
      severity: 'critical', indicator: 'BAMLC0A4CBBB, VIXCLS',
      currentValue: `BBB ${bbb.toFixed(2)}% / VIX ${vix.toFixed(1)}`,
      threshold: 'BBB > 2.5% & VIX > 25',
    })
  }

  if (cpi != null && fedfunds != null && cpi > 5 && cpi > fedfunds) {
    anomalies.push({
      id: 'inflation-out-of-control',
      title: '通胀远超政策利率',
      description: '实际利率深度为负，央行滞后于通胀曲线',
      severity: 'high', indicator: 'CPI, FEDFUNDS',
      currentValue: `CPI ${cpi.toFixed(1)}% > Fed ${fedfunds.toFixed(2)}%`,
      threshold: 'CPI > FedFunds',
    })
  }

  if (cfnai != null && cfnai < -0.7) {
    anomalies.push({
      id: 'cfnai-recession',
      title: '经济活动深度收缩',
      description: 'CFNAI 低于 -0.7，经济进入衰退区',
      severity: 'high', indicator: 'CFNAI',
      currentValue: cfnai.toFixed(3), threshold: '< -0.70',
    })
  }

  if (cfnai != null && cpi != null && cfnai < 0 && cpi > 4) {
    anomalies.push({
      id: 'stagflation-signal',
      title: '滞胀风险',
      description: '经济增长放缓 + 通胀高企，类1970s滞胀情景',
      severity: 'high', indicator: 'CFNAI, CPI',
      currentValue: `CFNAI ${cfnai.toFixed(3)} / CPI ${cpi.toFixed(1)}%`,
      threshold: 'CFNAI < 0 & CPI > 4%',
    })
  }

  if (dfii10 != null && dfii10 > 2.5) {
    anomalies.push({
      id: 'real-rate-spike',
      title: '实际利率偏高',
      description: 'TIPS 实际利率超过 2.5%，流动性收紧信号',
      severity: 'medium', indicator: 'DFII10',
      currentValue: `${dfii10.toFixed(2)}%`, threshold: '> 2.50%',
    })
  }

  if (t10yie != null && cpi != null && t10yie > 3 && cpi < 3) {
    anomalies.push({
      id: 'expectation-deanchor',
      title: '通胀预期脱锚',
      description: '盈亏平衡通胀率高于实际CPI，市场预期远超现实',
      severity: 'medium', indicator: 'T10YIE, CPI',
      currentValue: `T10YIE ${t10yie.toFixed(2)}% / CPI ${cpi.toFixed(1)}%`,
      threshold: 'T10YIE > 3% & CPI < 3%',
    })
  }

  if (vix != null && vix > 20 && vixPrev != null && vixPrev > 0) {
    const vixChange = (vix - vixPrev) / vixPrev
    if (vixChange > 0.4) {
      anomalies.push({
        id: 'volatility-shock',
        title: '波动率冲击',
        description: `VIX 一月内飙升 ${(vixChange * 100).toFixed(0)}%，市场恐慌情绪急剧升温`,
        severity: 'medium', indicator: 'VIXCLS',
        currentValue: `${vix.toFixed(1)} (${(vixChange * 100).toFixed(0)}% MoM)`,
        threshold: '月变化 > 40%',
      })
    }
  }

  return anomalies
}

export const GET = withCache(async ({ request }: { request: Request }) => {
  const url = new URL(request.url)
  const path = url.pathname
  const subPath = path.split('/').pop()

  if (subPath === 'anomalies.json') {
    return await handleAnomalies()
  } else if (subPath === 'backtest.json') {
    return await handleBacktest(url)
  }

  return new Response(
    JSON.stringify({ success: false, error: 'Not found' }),
    { status: 404, headers: { 'Content-Type': 'application/json' } }
  )
}, 600)

async function handleAnomalies(): Promise<Response> {
  try {
    const anomalies = await detectAnomalies()
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          anomalies,
          totalCount: anomalies.length,
          highCount: anomalies.filter(a => a.severity === 'high' || a.severity === 'critical').length,
          updatedAt: new Date().toISOString().slice(0, 10),
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  } catch (err: any) {
    console.error('[Anomaly]', err.message)
    return new Response(
      JSON.stringify({ success: false, error: 'Internal error' }),
      { status: 500, headers: { 'Content-Type': 'application/json', 'x-db-failed': '1' } }
    )
  }
}

async function handleBacktest(url: URL): Promise<Response> {
  try {
    const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
    const startDate = DATE_RE.test(url.searchParams.get('startDate') || '') ? url.searchParams.get('startDate')! : '2010-01-01'
    const endDateRaw = url.searchParams.get('endDate') || ''
    const endDate = DATE_RE.test(endDateRaw) ? endDateRaw : new Date().toISOString().slice(0, 10)
    if (startDate > endDate) {
      return new Response(
        JSON.stringify({ success: false, error: 'startDate must be <= endDate' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      )
    }

    // 直接读取预计算快照，按日期区间切片
    const allSnapshots = await loadTable<any>('regime_snapshots')
    const snapshots = allSnapshots
      .filter((s) => String(s.date) >= startDate && String(s.date) <= endDate)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))

    const snapshotsFormatted: BacktestSnapshot[] = snapshots.map((s: any) => ({
      date: String(s.date).slice(0, 10),
      regime: s.regime,
      label: s.label,
      confidence: s.confidence,
      sp500Price: Number(s.sp500_price),
      // 窗口尾部未满期的前瞻收益是 NULL，必须保留 null 而非折算成 0，
      // 否则 overall 均值会被成片的假 0 系统性稀释。
      forwardReturns: {
        1: s.fwd_return_1m == null ? null : Number(s.fwd_return_1m),
        3: s.fwd_return_3m == null ? null : Number(s.fwd_return_3m),
        6: s.fwd_return_6m == null ? null : Number(s.fwd_return_6m),
        12: s.fwd_return_12m == null ? null : Number(s.fwd_return_12m),
      },
    }))

    // 多指数价格序列（与快照日期对齐：取 <= 快照日最近价，避免未来函数）
    let indexSeries: { symbol: string; nameZh: string; dates: string[]; data: (number | null)[] }[] = []
    try {
      const INDEX_LIST = [
        { symbol: '^GSPC', nameZh: '标普500指数' },
        { symbol: '^IXIC', nameZh: '纳斯达克综合指数' },
        { symbol: '^DJI', nameZh: '道琼斯工业平均' },
        { symbol: '^RUT', nameZh: '罗素2000' },
      ]
      const snapshotDates = snapshotsFormatted.map((s) => s.date)
      if (snapshotDates.length === 0) throw new Error('无快照，跳过多指数序列')
      const priceRowsList = await Promise.all(
        INDEX_LIST.map((idx) => loadAssetPrices(idx.symbol))
      )
      const sortedList = priceRowsList.map((priceRows) =>
        priceRows.map((r) => ({ date: r.date, price: r.close }))
      )
      for (const idx of INDEX_LIST) {
        const sorted = sortedList[INDEX_LIST.indexOf(idx)]
        let m = -1
        const seriesData: (number | null)[] = []
        for (const d of snapshotDates) {
          while (m + 1 < sorted.length && sorted[m + 1].date <= d) m++
          seriesData.push(m >= 0 ? sorted[m].price : null)
        }
        indexSeries.push({ symbol: idx.symbol, nameZh: idx.nameZh, dates: snapshotDates, data: seriesData })
      }
    } catch (e: any) {
      console.warn('[RegimeBacktest] 多指数价格不可用', e.message)
    }

    // 预计算汇总统计（并行，单表失败不拖垮整个接口）
    const safeSummary = async (name: string): Promise<any[]> => {
      try {
        const rows = await loadTable<any>(name)
        const inRange = rows.filter(
          (s) => String(s.period_start) >= startDate && String(s.period_end) <= endDate,
        )
        if (!inRange.length) return []
        // 只取最新一段 (period_start, period_end)：历史多次同步会留下多段区间，
        // 若不加此限定，同一指数同一体制会重复出现多行（表格"叠加"）。
        let bestEnd = '', bestStart = ''
        for (const s of inRange) {
          if (s.period_end > bestEnd || (s.period_end === bestEnd && s.period_start > bestStart)) {
            bestEnd = s.period_end
            bestStart = s.period_start
          }
        }
        return inRange.filter((s) => s.period_start === bestStart && s.period_end === bestEnd)
      } catch (e: any) {
        console.warn('[RegimeBacktest] 汇总读取失败', e.message)
        return []
      }
    }
    let indexSummaries: { symbol: string; nameZh: string; rows: BacktestSummary[] }[] = []
    let summaries: BacktestSummary[] = []
    const [idxSumRawResult, summariesRawResult] = await Promise.all([
      safeSummary('regime_index_summaries').then((rows) =>
        rows.sort((a, b) =>
          String(a.index_symbol).localeCompare(String(b.index_symbol)) || Number(b.count) - Number(a.count),
        ),
      ),
      safeSummary('regime_backtest_summaries').then((rows) =>
        rows.sort((a, b) => Number(b.count) - Number(a.count)),
      ),
    ])
    try {
      const byIndex = new Map<string, { nameZh: string; rows: BacktestSummary[] }>()
      const seenRegimes = new Map<string, Set<string>>() // symbol -> 已收录 regime，兜底防脏数据重复
      for (const s of idxSumRawResult) {
        const seen = seenRegimes.get(s.index_symbol) ?? new Set<string>()
        if (seen.has(s.regime)) continue
        seen.add(s.regime)
        seenRegimes.set(s.index_symbol, seen)

        const row: BacktestSummary = {
          regime: s.regime,
          label: s.label,
          count: s.count,
          avgConfidence: Number(s.avg_confidence) * 100,
          avgReturn1m: Number(s.avg_return_1m),
          avgReturn3m: Number(s.avg_return_3m),
          avgReturn6m: Number(s.avg_return_6m),
          avgReturn12m: Number(s.avg_return_12m),
          winRate1m: Number(s.win_rate_1m),
          winRate3m: Number(s.win_rate_3m),
          winRate6m: Number(s.win_rate_6m),
          winRate12m: Number(s.win_rate_12m),
        }
        const entry = byIndex.get(s.index_symbol) ?? { nameZh: s.index_name_zh, rows: [] as BacktestSummary[] }
        entry.rows.push(row)
        byIndex.set(s.index_symbol, entry)
      }
      indexSummaries = [...byIndex.entries()].map(([symbol, entry]) => ({ symbol, ...entry }))
    } catch (e: any) {
      console.warn('[RegimeBacktest] 多指数汇总不可用', e.message)
    }

    summaries = summariesRawResult.map((s: any) => ({
      regime: s.regime,
      label: s.label,
      count: s.count,
      avgConfidence: Number(s.avg_confidence) * 100,
      avgReturn1m: Number(s.avg_return_1m),
      avgReturn3m: Number(s.avg_return_3m),
      avgReturn6m: Number(s.avg_return_6m),
      avgReturn12m: Number(s.avg_return_12m),
      winRate1m: Number(s.win_rate_1m),
      winRate3m: Number(s.win_rate_3m),
      winRate6m: Number(s.win_rate_6m),
      winRate12m: Number(s.win_rate_12m),
    }))

    const total = snapshotsFormatted.length
    // 均值只统计该期限有有效前瞻收益的快照（null 不参与、也不占分母）
    const avgFwd = (h: 1 | 3 | 6 | 12): number => {
      const vals = snapshotsFormatted
        .map((x) => x.forwardReturns[h])
        .filter((v): v is number => v != null && Number.isFinite(v))
      return vals.length > 0 ? +(vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(4) : 0
    }
    const overall = {
      startDate,
      endDate,
      totalSnapshots: total,
      avgReturn1m: avgFwd(1),
      avgReturn3m: avgFwd(3),
      avgReturn6m: avgFwd(6),
      avgReturn12m: avgFwd(12),
    }

    return new Response(
      JSON.stringify({
        success: true,
        data: { snapshots: snapshotsFormatted, summaries, overall, indexSeries, indexSummaries },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  } catch (err: any) {
    console.error('[RegimeBacktest]', err.message)
    return new Response(
      JSON.stringify({ success: false, error: 'Internal error' }),
      { status: 500, headers: { 'Content-Type': 'application/json', 'x-db-failed': '1' } }
    )
  }
}
