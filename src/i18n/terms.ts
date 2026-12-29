/**
 * 固定术语表（中 → 英）
 *
 * 作为全站英文译法的唯一事实来源：词条翻译、仪表盘文案、后续接入翻译 API
 * 时都应优先命中这张表，避免同一个宏观概念出现多种译法。
 * 这里不参与运行时渲染，只作校对与自动化翻译的术语约束。
 */
export const TERMS: Record<string, string> = {
  // 品牌与站点
  '经济说明书': 'Economy Manual',
  '专业站': 'Research station',
  '组合信号板': 'Composite Signal Board',
  '宏观信号板': 'Macro Signal Board',
  '每周摘要': 'Weekly Digest',
  '方法说明': 'Methodology',
  '更新日志': 'Changelog',
  '数据与口径变更日志': 'Data & Methodology Changelog',

  // 导航分组
  '信号': 'Signals',
  '指标': 'Indicators',
  '分析': 'Analysis',
  '资料': 'Resources',

  // 宏观概念
  '宏观体制': 'Macro Regime',
  '全球流动性': 'Global Liquidity',
  '净流动性': 'Net Liquidity',
  '宏观共识': 'Macro Consensus',
  '宏观一致性评分': 'Macro Consensus Score',
  '信用压力': 'Credit Stress',
  '收益率曲线': 'Yield Curve',
  '通胀预期': 'Inflation Expectations',
  '通胀预期锚定': 'Inflation Anchor',
  '跨资产联动': 'Cross-Asset Correlation',
  '领先指标': 'Leading Indicators',
  '衰退预警': 'Recession Watch',
  '大宗商品': 'Commodities',
  '黄金决策': 'Gold Decision',
  'GDP 现在预测': 'GDP Nowcast',
  'GDPNow': 'GDPNow',
  '盈亏平衡通胀': 'Breakeven Inflation',
  '期限利差': 'Term Spread',
  '实际利率': 'Real Yield',
  '隔夜逆回购': 'Overnight Reverse Repo (RRP)',
  '财政部一般账户': 'Treasury General Account (TGA)',
  '联邦基金利率': 'Federal Funds Rate',
  '滚动 z-score': 'Rolling z-score',
  '分位': 'Percentile',
  '同比': 'YoY',
  '环比': 'MoM',

  // 体制名称（与 REGIME_LABELS 对齐）
  '金发女孩': 'Goldilocks',
  '风险偏好': 'Risk-On',
  '过热': 'Overheat',
  '滞胀': 'Stagflation',
  '风险规避': 'Risk-Off',
  '复苏': 'Recovery',
  '不确定': 'Uncertain',

  // 方向与状态
  '偏多': 'Bullish',
  '偏空': 'Bearish',
  '中性': 'Neutral',
  '偏鸽': 'Dovish',
  '偏鹰': 'Hawkish',
  '扩张': 'Expansion',
  '收缩': 'Contraction',
  '锚定': 'Anchored',
  '漂移': 'Drifting',
  '脱锚': 'De-anchored',
  '正常': 'Normal',
  '偏高': 'Elevated',
  '高压': 'High Stress',
  '强': 'Strong',
  '中等': 'Moderate',
  '弱': 'Weak',
  '极强': 'Extreme',

  // 通用 UI
  '当前站点': 'Current station',
  '数据来源': 'Sources',
  '截至日期': 'As of',
  '研究参考': 'For research only',
  '不构成投资建议': 'Not investment advice',
  '取不到就留空': 'Leave blank when data is unavailable',
  '不补数、不编造': 'No imputation, no fabrication',
  '每交易日同步': 'Synced every trading day',
  '公开只读': 'Public read-only',
  '支持项目': 'Support this project',
}

/** 体制枚举 → 英文标签（API 返回英文枚举，可直接查表） */
export const REGIME_EN: Record<string, string> = {
  GOLDILOCKS: 'Goldilocks',
  RISK_ON: 'Risk-On',
  OVERHEAT: 'Overheat',
  STAGFLATION: 'Stagflation',
  RISK_OFF: 'Risk-Off',
  RECOVERY: 'Recovery',
  UNKNOWN: 'Uncertain',
}

/** /api/v1/regime.json 的信号中文名 → 英文标签 */
export const REGIME_SIGNAL_EN: Record<string, string> = {
  'CFNAI 景气': 'CFNAI Activity',
  'CPI 通胀': 'CPI Inflation',
  '联邦利率': 'Fed Funds Rate',
  '10Y 收益率': '10Y Yield',
  '2Y 收益率': '2Y Yield',
  '盈亏平衡通胀': 'Breakeven Inflation',
  'VIX 波动率': 'VIX Volatility',
  '信用利差 (BBB)': 'BBB Credit Spread',
  'TIPS 实际利率': 'TIPS Real Yield',
  'SP500 市盈率': 'S&P 500 P/E',
  '股权风险溢价': 'Equity Risk Premium',
  '期限利差 (10Y-2Y)': '10Y−2Y Spread',
}

/** 共识/信号方向英文枚举 → 英文标签 */
export const DIRECTION_EN: Record<string, string> = {
  bullish: 'Bullish',
  bearish: 'Bearish',
  neutral: 'Neutral',
  risk_on: 'Risk-On',
  risk_off: 'Risk-Off',
  expansion: 'Expansion',
  contraction: 'Contraction',
  dovish: 'Dovish',
  hawkish: 'Hawkish',
  positive: 'Positive',
  negative: 'Negative',
}

/** 信号强度英文枚举 */
export const STRENGTH_EN: Record<string, string> = {
  weak: 'Weak',
  moderate: 'Moderate',
  strong: 'Strong',
  extreme: 'Extreme',
}

/** 信用压力合并状态英文枚举 */
export const STRESS_EN: Record<string, string> = {
  normal: 'Normal',
  elevated: 'Elevated',
  high_stress: 'High Stress',
}

/** 通胀预期锚定状态英文枚举 */
export const ANCHOR_EN: Record<string, string> = {
  anchored: 'Anchored',
  drifting: 'Drifting',
  deanchored: 'De-anchored',
  unknown: 'Insufficient data',
}

/** 收益率曲线信号英文枚举 */
export const CURVE_SIGNAL_EN: Record<string, string> = {
  strong_buy: 'Strong Bullish',
  buy: 'Bullish',
  neutral: 'Neutral',
  warning: 'Warning',
  strong_warning: 'Strong Warning',
}

/** 跨资产联动体制英文枚举 */
export const CROSS_REGIME_EN: Record<string, string> = {
  normal_correlation: 'Normal Correlation',
  flight_to_quality: 'Flight to Quality',
  contagion: 'Contagion',
}
