import { tr, type Lang } from './index'

/**
 * 翻译 API 返回的中文证据/说明字符串。
 * 固定文案先查词条词典；含动态数值的证据用模式匹配替换，
 * 未命中的条目直接回退原文，避免模板分支硬编码。
 */
const PATTERNS: [RegExp, (m: RegExpMatchArray, lang: Lang) => string][] = [
  [
    /^双因子定价残差 z = (.+)（5Y 分位 (.+)）$/,
    (m) => `Two-factor pricing residual z = ${m[1]} (5Y percentile ${m[2]})`,
  ],
  [
    /^黄金-美元收益率滚动相关（60 日）：(.+)，解析为「(.+)」$/,
    (m, lang) =>
      `Rolling 60D gold–USD return correlation: ${m[1]}, classified as "${tr(lang, m[2])}"`,
  ],
  [
    /^最新金价 (.+) \/ DXY (.+)$/,
    (m) => `Latest gold ${m[1]} / DXY ${m[2]}`,
  ],
  [
    /^关注相关性「(.+)」：传统美元定价逻辑失效，金价可能由地缘\/其他因素独立定价$/,
    (m, lang) =>
      `Watch correlation "${tr(lang, m[1])}": the traditional dollar pricing logic has broken down; gold may be driven by geopolitical or other factors`,
  ],
  [
    /^净流动性 (.+) 万亿美元$/,
    (m) => `Net liquidity $${m[1]}T`,
  ],
  [
    /^周变化 (.+) 万亿$/,
    (m) => `Weekly change ${m[1]}T`,
  ],
  [
    /^(\d+) 周趋势 (.+)T$/,
    (m) => `${m[1]}-week trend ${m[2]}T`,
  ],
  [
    /^5Y z-score (.+)（(扩张|收缩)）$/,
    (m, lang) => `5Y z-score ${m[1]} (${tr(lang, m[2])})`,
  ],
  [
    /^5Y 分位 (.+)%$/,
    (m) => `5Y percentile ${m[1]}%`,
  ],
  // ── 收益率曲线 ──
  [/^曲线形态(.+)$/, (m, lang) => `Curve shape: ${tr(lang, m[1])}`],
  [/^10Y-2Y 利差 (.+)%$/, (m) => `10Y−2Y spread ${m[1]}%`],
  [/^利差处于 (\d+) 年 (\d+)% 分位$/, (m) => `Spread at the ${m[2]}th percentile over ${m[1]}Y`],
  [
    /^曲线(倒挂|陡峭)时 S&P500 未来 3M 均值 (.+)%（(\d+) 个样本）$/,
    (m, lang) =>
      `When the curve is ${tr(lang, m[1] === '倒挂' ? '倒挂' : '陡峭')}, S&P 500 forward 3M average ${m[2]}% (${m[3]} samples)`,
  ],
  [/^收益率曲线倒挂 (.+)%$/, (m) => `Yield curve inverted ${m[1]}%`],
  [/^倒挂已持续约 (\d+) 个月$/, (m) => `Inversion has lasted about ${m[1]} months`],
  [/^利差处于 (1|5) 年 (\d+)% 分位$/, (m) => `Spread at the ${m[2]}th percentile over ${m[1]}Y`],
  [/^分散化评分 (\d+)，资产配置效果较好$/, (m) => `Diversification score ${m[1]}; portfolio diversification is working well`],
  // ── 通胀锚定 ──
  [/^10Y通胀预期接近联储目标（(.+)%）$/, (m) => `10Y inflation expectations near the Fed target (${m[1]}%)`],
  [/^10Y通胀预期高于联储目标 (.+)%$/, (m) => `10Y inflation expectations above the Fed target ${m[1]}%`],
  [/^10Y通胀预期低于联储目标 (.+)%$/, (m) => `10Y inflation expectations below the Fed target ${m[1]}%`],
  [/^10Y 偏差滚动 Z-Score (.+)（1 年分位 (.+)）$/, (m) => `10Y deviation rolling z-score ${m[1]} (1Y percentile ${m[2]})`],
  [/^5Y5Y 远期通胀预期 (.+)%（2×10Y−5Y 换算）$/, (m) => `5Y5Y forward inflation expectations ${m[1]}% (2×10Y−5Y)`],
  [/^5Y-10Y 期限斜率 (.+)%（长端预期(.+)）$/, (m, lang) => `5Y−10Y term slope ${m[1]}% (long-end expectations ${tr(lang, m[2] === '更高' ? '更高' : '更低')})`],
  [/^10Y 预期高于已实现 CPI YoY (.+)%（通胀预期溢价）$/, (m) => `10Y expected inflation above realised CPI YoY by ${m[1]}% (inflation expectation premium)`],
  [/^10Y 盈亏平衡近 1 月变动 (.+)%$/, (m) => `10Y breakeven 1M change ${m[1]}%`],
  [
    /^近 (\d+) 年出现 (\d+) 次脱锚事件（\|偏差\|≥(.+)%，最近峰值 (.+)%）$/,
    (m) => `${m[2]} de-anchor events in the past ${m[1]} years (|deviation| ≥ ${m[3]}%, latest peak ${m[4]}%)`,
  ],
  // ── 跨资产相关 ──
  [/^(.+) 相关系数 (.+)$/, (m, lang) => `${tr(lang, m[1])} correlation ${m[2]}`],
  // ── 信用压力 ──
  [/^BBB信用利差当前 (.+)%$/, (m) => `BBB credit spread currently ${m[1]}%`],
  [/^HY OAS当前 (.+)%$/, (m) => `HY OAS currently ${m[1]}%`],
  [/^BBB-HY溢价（信用溢价）(.+)%$/, (m) => `BBB−HY wedge (credit premium) ${m[1]}%`],
  [/^BBB利差处于 5 年约 (.+)% 分位$/, (m) => `BBB spread at approximately the ${m[1]}th percentile over 5Y`],
  [/^信用利差与利率变化负相关 (.+)$/, (m) => `Credit spread negatively correlated with rate changes ${m[1]}`],
  [/^近10年曾 (\d+) 次进入高压力区间（峰值利差 (.+)%）$/, (m) => `Entered high-stress territory ${m[1]} times in the past 10 years (peak spread ${m[2]}%)`],
]

export function trApi(lang: Lang, text: string): string {
  if (lang === 'zh' || !text) return text
  const exact = tr(lang, text)
  if (exact !== text) return exact
  for (const [re, render] of PATTERNS) {
    const m = text.match(re)
    if (m) return render(m, lang)
  }
  return text
}
