import rss from '@astrojs/rss'
import type { APIContext } from 'astro'

// 构建期生成：pubDate 固定在构建时刻（每次部署更新一次），
// 不再每次请求都取 new Date() —— 否则阅读器会把全部条目当成「刚刚更新」反复提醒。
export const prerender = true

const items = [
  {
    title: '组合信号板 · 每日更新',
    description: '黄金价格、宏观体制、风险异常、信用利差、收益率曲线等多源信号加权综合评分与配置倾向。',
    link: '/signal-board',
  },
  {
    title: '每周结论摘要 · 评分变化与关键信号',
    description: '宏观共识评分一周变化、当前体制与历史战绩、黄金/流动性信号方向。',
    link: '/weekly',
  },
  {
    title: '黄金决策 · 实际利率 + 美元指数残差信号',
    description: '黄金-美元滚动相关、定价残差 z-score、央行购金、20/60 日动量、事件回测。',
    link: '/signals/gold',
  },
  {
    title: '宏观体制研判 · 六大体制实时判定',
    description: 'CFNAI / CPI / 联邦利率 / VIX / 信用利差 / 期限利差六维信号加权，映射到金发女孩/风险偏好/过热/滞胀/风险规避/复苏。',
    link: '/signals/regime',
  },
  {
    title: '全球流动性监测 · 美联储 + 欧央行 + 日央行',
    description: '总资产、RRP、TGA、净流动性、准备金、SOFR vs IORB、M1/M2 剪刀差。',
    link: '/indicators/global-liquidity',
  },
  {
    title: 'CPI 通胀数据 · CPI / 核心 CPI / PCE / PPI',
    description: '美国通胀全套价格指数：CPI、核心 CPI、PCE、核心 PCE、PPI 同比与最新值。',
    link: '/indicators/cpi',
  },
  {
    title: '大宗商品 · 原油 / 天然气 / 铜 / 铁矿石',
    description: 'WTI、布伦特、Henry Hub 天然气、铜、铁矿石与 IMF 全球商品价格指数，布伦特-WTI 价差、金油比。',
    link: '/indicators/commodities',
  },
  {
    title: '领先指标与衰退预警 · Sahm Rule + NFCI',
    description: '周频初请失业金、NFCI 金融状况指数；月度失业率、工业产出、营建许可、密歇根信心。',
    link: '/indicators/leading',
  },
  {
    title: '收益率曲线 · 10Y-2Y 利差与曲线形态',
    description: '利差历史分位、Nelson-Siegel 三因子、倒挂与体制切换的历史前瞻收益。',
    link: '/analysis/yield-curve',
  },
  {
    title: '信用压力 · 投资级与高收益利差',
    description: 'BBB / 高收益利差水平、历史分位、变化与历史信用压力事件回测。',
    link: '/analysis/credit-stress',
  },
  {
    title: '跨资产联动 · 相关性矩阵与体制检测',
    description: '股债商品黄金滚动相关性、分散化评分与联动体制判定。',
    link: '/analysis/cross-asset',
  },
]

export async function GET(context: APIContext) {
  const site = context.site?.toString() ?? 'https://macroedge.soulcreator.cn/'
  // 在 GET 内取时间：prerender 下 GET 只在构建期执行一次，pubDate 即构建时刻
  const buildTime = new Date()

  return rss({
    title: 'MACRO EDGE · 宏观投资研究终端',
    description:
      '黄金 / 流动性 / 信用 / 收益率曲线 / 宏观体制 / 跨资产联动 — 每日更新的宏观研究指标与信号板。',
    site,
    items: items.map((it) => ({ ...it, pubDate: buildTime })),
    customData: '<language>zh-CN</language>',
  })
}
