import { env } from 'cloudflare:workers'

/**
 * 静态数据读取层（替代原 db.ts 的 PostgreSQL WebSocket 连接）。
 *
 * 数据来源：sync/ 每日同步产出的 public/data/**.json，随 Workers Static Assets 一起发布。
 * 读取走 ASSETS 绑定（同 colo 本地读取，不产生数据库连接、不跨网络），
 * 本地 dev 则回退到 Vite 静态服务。
 *
 * 单个部署内数据不可变，因此可用 isolate 级 Promise 缓存：
 * 并发请求共享同一次读取，且完全规避原 WebSocket 不能跨请求复用的问题。
 */
const cache = new Map<string, Promise<unknown>>()

async function readJson<T = any>(rel: string): Promise<T> {
  const path = `/data/${rel}`
  const hit = cache.get(path)
  if (hit) return hit as Promise<T>

  const promise = (async (): Promise<T> => {
    const assets = (env as Record<string, any>)?.ASSETS as
      | { fetch?: (input: string) => Promise<Response> }
      | undefined
    if (assets?.fetch) {
      const res = await assets.fetch(`https://assets.macroedge.local${path}`)
      if (res.ok) return (await res.json()) as T
    }
    const origin = import.meta.env?.SITE || 'http://localhost:4321'
    const res = await fetch(new URL(path, origin))
    if (!res.ok) throw new Error(`[data] 读取 ${path} 失败: HTTP ${res.status}`)
    return (await res.json()) as T
  })()

  cache.set(path, promise)
  // 读取失败不钉住缓存，允许后续请求重试
  promise.catch(() => cache.delete(path))
  return promise
}

export interface SeriesPoint {
  date: string
  value: number
}

export interface IndicatorDef {
  code: string
  region: string
  nameZh: string
  nameEn: string
  category: string
  subCategory: string
  unit: string
  frequency: string
  source: string
  description: string
  isActive: number
}

export interface AssetPricePoint {
  date: string
  close: number
}

export interface GoldHistoryPoint {
  date: string
  close: number
  source: string
  currency: string
  unit: string
}

export interface AnalysisResult {
  endpoint: string
  computedAt: string
  validFrom: string
  payload: any
  version: number
}

/** 与 Python sync_base.safe_symbol 保持一致的符号→文件名映射 */
export function safeSymbol(symbol: string): string {
  return symbol.replace(/[^A-Za-z0-9_-]/g, '_')
}

/** 指标序列，升序、已剔除 null、最多取最后 limitDays 条 */
export async function loadSeries(code: string, limitDays = 1825): Promise<SeriesPoint[]> {
  const rows = await readJson<SeriesPoint[]>(`series/${code}.json`)
  if (!Array.isArray(rows)) return []
  const valid = rows.filter((r) => r != null && r.value != null && Number.isFinite(Number(r.value)))
  return (limitDays > 0 ? valid.slice(-limitDays) : valid).map((r) => ({
    date: String(r.date).slice(0, 10),
    value: Number(r.value),
  }))
}

/** 资产收盘价序列，升序 */
export async function loadAssetPrices(symbol: string, limit?: number): Promise<AssetPricePoint[]> {
  const rows = await readJson<AssetPricePoint[]>(`assets/${safeSymbol(symbol)}.json`)
  if (!Array.isArray(rows)) return []
  const valid = rows.filter((r) => r != null && r.close != null && Number(r.close) > 0)
  return (limit && limit > 0 ? valid.slice(-limit) : valid).map((r) => ({
    date: String(r.date).slice(0, 10),
    close: Number(r.close),
  }))
}

/** 金价多源原始记录（预计算用优先级去重，商品页用按日均值） */
export async function loadGoldHistory(): Promise<GoldHistoryPoint[]> {
  const rows = await readJson<GoldHistoryPoint[]>('gold_price_history.json')
  return Array.isArray(rows) ? rows : []
}

/** 指标元信息，key 为 "CODE/REGION" */
export async function loadIndicatorDefs(): Promise<Record<string, IndicatorDef>> {
  return (await readJson<Record<string, IndicatorDef>>('indicators.json')) ?? {}
}

/** 预计算分析结果（7 个重分析端点共用） */
export async function loadAnalysis(endpoint: string): Promise<AnalysisResult | null> {
  return readJson<AnalysisResult | null>(`analysis/${endpoint.replace('/', '__')}.json`)
}

/** 通用表数据：regime_snapshots / regime_backtest_summaries / regime_index_summaries / nowcast_snapshots / data_sync_logs */
export async function loadTable<T = any>(name: string): Promise<T[]> {
  const rows = await readJson<T[]>(`tables/${name}.json`)
  return Array.isArray(rows) ? rows : []
}

export async function loadManifest(): Promise<Record<string, any> | null> {
  return readJson<Record<string, any> | null>('manifest.json')
}

/** 与指标类 API 原 meta 查询等价的元信息 + 最新观测日期 */
export async function loadIndicatorMeta(codes: string[]): Promise<
  { code: string; unit: string; frequency: string; last_update: string | null }[]
> {
  const defs = await loadIndicatorDefs()
  const byCode = new Map<string, IndicatorDef>()
  for (const def of Object.values(defs)) {
    if (!byCode.has(def.code)) byCode.set(def.code, def)
  }
  return Promise.all(
    codes.map(async (code) => {
      const rows = await readJson<SeriesPoint[]>(`series/${code}.json`)
      const last = Array.isArray(rows) && rows.length ? String(rows[rows.length - 1].date).slice(0, 10) : null
      const def = byCode.get(code)
      return {
        code,
        unit: def?.unit ?? '',
        frequency: def?.frequency ?? '',
        last_update: last,
      }
    }),
  )
}
