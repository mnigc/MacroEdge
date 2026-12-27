/** 指标与分析页面的共享面包屑与相关搜索配置（中文原文；英文由 Layout / RelatedSearches 自动翻译并本地化链接） */
export const PAGE_NAV: Record<string, { breadcrumb: { label: string; href?: string }[]; relatedSearches?: { groups: { title: string; links: { href: string; label: string }[] }[]; universal?: { href: string; label: string }[] } }> = {
  '/indicators/commodities': {
    breadcrumb: [
  { label: '首页', href: '/' },
  { label: '指标', href: '/indicators' },
  { label: '大宗商品' },
],
    relatedSearches: {
  groups: [
    {
      title: '商品相关',
      links: [
        { href: '/analysis/inflation-anchor', label: '通胀预期 实际利率' },
        { href: '/signals/regime', label: '宏观体制' },
        { href: '/signals/gold', label: '黄金价格' },
        { href: '/analysis/cross-asset', label: '跨资产联动' },
      ],
    },
    {
      title: '其他指标',
      links: [
        { href: '/indicators/cpi', label: 'CPI 通胀' },
        { href: '/indicators/global-liquidity', label: '美联储利率' },
        { href: '/indicators/leading', label: '衰退预警' },
      ],
    },
  ],
  universal: [
    { href: '/signals/gold', label: '黄金价格' },
    { href: '/indicators/global-liquidity', label: '全球流动性' },
    { href: '/indicators/cpi', label: 'CPI 通胀' },
    { href: '/indicators/leading', label: '衰退预警' },
  ],
},
  },
  '/indicators/cpi': {
    breadcrumb: [
  { label: '首页', href: '/' },
  { label: '指标', href: '/indicators' },
  { label: 'CPI 通胀数据' },
],
    relatedSearches: {
  groups: [
    {
      title: '通胀相关',
      links: [
        { href: '/indicators/commodities', label: '大宗商品' },
        { href: '/analysis/inflation-anchor', label: '通胀预期锚定' },
        { href: '/signals/regime', label: '宏观体制' },
        { href: '/signals/gold', label: '黄金价格' },
      ],
    },
    {
      title: '其他',
      links: [
        { href: '/indicators/global-liquidity', label: '全球流动性' },
        { href: '/indicators/commodities', label: '大宗商品' },
        { href: '/indicators/leading', label: '衰退预警' },
      ],
    },
  ],
  universal: [
    { href: '/signals/gold', label: '黄金价格' },
    { href: '/indicators/global-liquidity', label: '全球流动性' },
    { href: '/indicators/commodities', label: '大宗商品' },
    { href: '/indicators/leading', label: '衰退预警' },
  ],
},
  },
  '/indicators/global-liquidity': {
    breadcrumb: [
  { label: '首页', href: '/' },
  { label: '指标', href: '/indicators' },
  { label: '全球流动性' },
],
    relatedSearches: {
  groups: [
    {
      title: '流动性相关',
      links: [
        { href: '/indicators/cpi', label: 'CPI 通胀' },
        { href: '/signals/regime', label: '宏观体制' },
        { href: '/analysis/macro-consensus', label: '信号一致性' },
      ],
    },
    {
      title: '其他指标',
      links: [
        { href: '/indicators/cpi', label: 'CPI 通胀' },
        { href: '/signals/gold', label: '黄金价格' },
        { href: '/indicators/leading', label: '衰退预警' },
      ],
    },
  ],
  universal: [
    { href: '/signals/gold', label: '黄金价格' },
    { href: '/indicators/cpi', label: 'CPI 通胀' },
    { href: '/indicators/commodities', label: '大宗商品' },
    { href: '/indicators/leading', label: '衰退预警' },
  ],
},
  },
  '/indicators': {
    breadcrumb: [],
    relatedSearches: {
  groups: [
    {
      title: '指标明细',
      links: [
        { href: '/indicators/global-liquidity', label: '全球流动性' },
        { href: '/indicators/commodities', label: '大宗商品' },
        { href: '/indicators/cpi', label: 'CPI 通胀' },
        { href: '/indicators/leading', label: '领先指标 · 衰退预警' },
      ],
    },
    {
      title: '指标怎么读',
      links: [
        { href: '/method', label: '方法说明' },
        { href: '/analysis', label: '分析总览' },
        { href: '/changelog', label: '更新日志' },
      ],
    },
  ],
  universal: [
    { href: '/signal-board', label: '组合信号板' },
    { href: '/analysis', label: '分析总览' },
    { href: '/indicators/cpi', label: 'CPI 通胀' },
    { href: '/indicators/leading', label: '衰退预警' },
  ],
},
  },
  '/indicators/leading': {
    breadcrumb: [
  { label: '首页', href: '/' },
  { label: '指标', href: '/indicators' },
  { label: '领先指标 衰退预警' },
],
    relatedSearches: {
  groups: [
    {
      title: '衰退相关',
      links: [
        { href: '/analysis/yield-curve', label: '收益率曲线倒挂' },
        { href: '/analysis/credit-stress', label: '信用利差' },
        { href: '/signals/regime', label: '宏观体制' },
      ],
    },
    {
      title: '数据明细',
      links: [
        { href: '/indicators/global-liquidity', label: '全球流动性' },
        { href: '/indicators/cpi', label: 'CPI 通胀' },
        { href: '/indicators/commodities', label: '大宗商品' },
      ],
    },
  ],
  universal: [
    { href: '/signals/gold', label: '黄金价格' },
    { href: '/indicators/global-liquidity', label: '全球流动性' },
    { href: '/indicators/cpi', label: 'CPI 通胀' },
    { href: '/indicators/commodities', label: '大宗商品' },
  ],
},
  },
  '/analysis/credit-stress': {
    breadcrumb: [
  { label: '首页', href: '/' },
  { label: '分析', href: '/analysis' },
  { label: '信用-利率压力' },
],
    relatedSearches: {
  groups: [
    {
      title: '信用相关',
      links: [
        { href: '/indicators/leading', label: '领先指标 · 衰退预警' },
        { href: '/analysis/yield-curve', label: '收益率曲线' },
        { href: '/analysis/macro-consensus', label: '信号一致性' },
        { href: '/indicators/leading', label: '衰退预警' },
      ],
    },
    {
      title: '其他',
      links: [
        { href: '/signals/gold', label: '黄金价格' },
        { href: '/signals/regime', label: '宏观体制' },
        { href: '/indicators/global-liquidity', label: '全球流动性' },
      ],
    },
  ],
  universal: [
    { href: '/signals/gold', label: '黄金价格' },
    { href: '/indicators/global-liquidity', label: '全球流动性' },
    { href: '/indicators/cpi', label: 'CPI 通胀' },
    { href: '/indicators/commodities', label: '大宗商品' },
    { href: '/indicators/leading', label: '衰退预警' },
  ],
},
  },
  '/analysis/cross-asset': {
    breadcrumb: [
  { label: '首页', href: '/' },
  { label: '分析', href: '/analysis' },
  { label: '跨资产联动' },
],
    relatedSearches: {
  groups: [
    {
      title: '相关',
      links: [
        { href: '/signal-board', label: '宏观信号板' },
        { href: '/signals/regime', label: '宏观体制' },
        { href: '/analysis/macro-consensus', label: '信号一致性' },
      ],
    },
    {
      title: '其他',
      links: [
        { href: '/signals/gold', label: '黄金价格' },
        { href: '/indicators/global-liquidity', label: '全球流动性' },
        { href: '/indicators/leading', label: '衰退预警' },
      ],
    },
  ],
  universal: [
    { href: '/signals/gold', label: '黄金价格' },
    { href: '/indicators/global-liquidity', label: '全球流动性' },
    { href: '/indicators/cpi', label: 'CPI 通胀' },
    { href: '/indicators/commodities', label: '大宗商品' },
    { href: '/indicators/leading', label: '衰退预警' },
  ],
},
  },
  '/analysis': {
    breadcrumb: [{ label: '首页', href: '/' }, { label: '分析' }],
    relatedSearches: {
  groups: [
    {
      title: '分析模块',
      links: [
        { href: '/analysis/yield-curve', label: '收益率曲线' },
        { href: '/analysis/inflation-anchor', label: '通胀预期锚定' },
        { href: '/analysis/credit-stress', label: '信用压力' },
        { href: '/analysis/cross-asset', label: '跨资产联动' },
        { href: '/analysis/macro-consensus', label: '宏观一致性' },
      ],
    },
    {
      title: '底层指标',
      links: [
        { href: '/indicators', label: '指标总览' },
        { href: '/indicators/cpi', label: 'CPI 通胀' },
        { href: '/indicators/leading', label: '领先指标' },
        { href: '/indicators/global-liquidity', label: '全球流动性' },
      ],
    },
  ],
  universal: [
    { href: '/signal-board', label: '组合信号板' },
    { href: '/indicators', label: '指标总览' },
    { href: '/method', label: '方法说明' },
    { href: '/weekly', label: '每周摘要' },
  ],
},
  },
  '/analysis/inflation-anchor': {
    breadcrumb: [
  { label: '首页', href: '/' },
  { label: '分析', href: '/analysis' },
  { label: '通胀锚定' },
],
    relatedSearches: {
  groups: [
    {
      title: '通胀相关',
      links: [
        { href: '/indicators/commodities', label: '大宗商品' },
        { href: '/indicators/cpi', label: 'CPI 通胀数据' },
        { href: '/signals/gold', label: '黄金价格' },
        { href: '/signals/regime', label: '宏观体制' },
      ],
    },
    {
      title: '其他',
      links: [
        { href: '/analysis/yield-curve', label: '收益率曲线' },
        { href: '/analysis/credit-stress', label: '信用压力' },
        { href: '/indicators/global-liquidity', label: '全球流动性' },
      ],
    },
  ],
  universal: [
    { href: '/signals/gold', label: '黄金价格' },
    { href: '/indicators/global-liquidity', label: '全球流动性' },
    { href: '/indicators/cpi', label: 'CPI 通胀' },
    { href: '/indicators/commodities', label: '大宗商品' },
    { href: '/indicators/leading', label: '衰退预警' },
  ],
},
  },
  '/analysis/macro-consensus': {
    breadcrumb: [
  { label: '首页', href: '/' },
  { label: '分析', href: '/analysis' },
  { label: '信号一致性' },
],
    relatedSearches: {
  groups: [
    {
      title: '相关',
      links: [
        { href: '/signal-board', label: '宏观信号板' },
        { href: '/signals/regime', label: '宏观体制' },
        { href: '/analysis/credit-stress', label: '信用压力' },
        { href: '/analysis/cross-asset', label: '跨资产联动' },
      ],
    },
    {
      title: '其他',
      links: [
        { href: '/signals/gold', label: '黄金价格' },
        { href: '/indicators/global-liquidity', label: '全球流动性' },
        { href: '/indicators/leading', label: '衰退预警' },
      ],
    },
  ],
  universal: [
    { href: '/signals/gold', label: '黄金价格' },
    { href: '/indicators/global-liquidity', label: '全球流动性' },
    { href: '/indicators/cpi', label: 'CPI 通胀' },
    { href: '/indicators/commodities', label: '大宗商品' },
    { href: '/indicators/leading', label: '衰退预警' },
  ],
},
  },
  '/analysis/yield-curve': {
    breadcrumb: [
  { label: '首页', href: '/' },
  { label: '分析', href: '/analysis' },
  { label: '收益率曲线' },
],
    relatedSearches: {
  groups: [
    {
      title: '曲线相关',
      links: [
        { href: '/indicators/leading', label: '领先指标 · 衰退预警' },
        { href: '/analysis/credit-stress', label: '信用压力' },
        { href: '/indicators/global-liquidity', label: '美联储利率' },
        { href: '/analysis/inflation-anchor', label: '通胀锚定' },
      ],
    },
    {
      title: '其他',
      links: [
        { href: '/signals/regime', label: '宏观体制' },
        { href: '/signals/gold', label: '黄金价格' },
        { href: '/indicators/leading', label: '衰退预警' },
        { href: '/analysis/cross-asset', label: '跨资产联动' },
      ],
    },
  ],
  universal: [
    { href: '/signals/gold', label: '黄金价格' },
    { href: '/indicators/global-liquidity', label: '全球流动性' },
    { href: '/indicators/cpi', label: 'CPI 通胀' },
    { href: '/indicators/commodities', label: '大宗商品' },
    { href: '/indicators/leading', label: '衰退预警' },
  ],
},
  },
}
