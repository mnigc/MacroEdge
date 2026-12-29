import { loadSeries as readSeries, type SeriesPoint } from './data'

/* =============================================================================
 * 指标序列取数（服务端专用）
 *
 * 只放需要读取静态数据的 loadSeries。纯计算函数（asOfLookup / yoySeries /
 * mergeByDate / sahmRule）都在 seriesMath.ts —— 客户端组件要复用它们，
 * 从那里导入才不会把 lib/data 打进浏览器包。
 * ========================================================================== */

/**
 * 拉取单条指标序列，返回按日期**升序**排列的点。
 * 与 Python 侧 indicators.py 的增量同步共用同一份 series/<CODE>.json。
 */
export async function loadSeries(code: string, limitDays = 1825): Promise<SeriesPoint[]> {
  return readSeries(code, limitDays)
}
