export const prerender = false

import { loadAnalysis } from '../../../../lib/data'
import { withCache } from '../../../../lib/cache'

const ENDPOINT = 'analysis/cross-asset-correlation'

export const GET = withCache(async () => {
  try {
    const row = await loadAnalysis(ENDPOINT)
    if (!row) {
      return new Response(JSON.stringify({
        success: false, error: '分析数据尚未生成，请等待首次同步完成'
      }), { status: 503, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response(JSON.stringify({
      success: true,
      data: row.payload,
      meta: { computedAt: row.computedAt, validFrom: row.validFrom }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  } catch (err: any) {
    console.error('[AnalysisCrossAsset]', err?.message || err)
    return new Response(JSON.stringify({ success: false, error: 'Internal error' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
}, 300)
