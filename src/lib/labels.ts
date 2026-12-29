/**
 * 接口枚举值 → 中文展示的统一映射。
 *
 * 各预计算脚本（sync/sync_*.py）产出的 direction / strength / status 等字段是英文枚举，
 * 之前有页面直接 .toUpperCase() 或原样输出到中文界面里。所有展示层统一走这里，
 * 新增枚举值只需补一张表；未登记的 key 原样返回，不会变成空白。
 */

export const DIRECTION_CN: Record<string, string> = {
  bullish: '偏多',
  bearish: '偏空',
  neutral: '中性',
  risk_on: '风险偏好',
  risk_off: '风险规避',
  expansion: '扩张',
  contraction: '收缩',
  dovish: '偏鸽',
  hawkish: '偏鹰',
  positive: '偏多',
  negative: '偏空',
}

export const STRENGTH_CN: Record<string, string> = {
  weak: '弱',
  moderate: '中等',
  strong: '强',
  extreme: '极强',
}

/** 信用压力合并状态 */
export const STRESS_CN: Record<string, string> = {
  normal: '正常',
  elevated: '偏高',
  high_stress: '高压',
}

/** 通胀预期锚定状态 */
export const ANCHOR_CN: Record<string, string> = {
  anchored: '锚定',
  drifting: '漂移',
  deanchored: '脱锚',
  unknown: '数据不足',
}

/** 收益率曲线形态信号 */
export const CURVE_SIGNAL_CN: Record<string, string> = {
  strong_buy: '强偏多',
  buy: '偏多',
  neutral: '中性',
  warning: '警示',
  strong_warning: '强警示',
}

/** 跨资产联动体制 */
export const CROSS_REGIME_CN: Record<string, string> = {
  normal_correlation: '常态相关',
  flight_to_quality: '避险切换',
  contagion: '联动传染',
}

export function cn(map: Record<string, string>, key: string | null | undefined, fallback = '--'): string {
  if (!key) return fallback
  return map[key] ?? key
}
