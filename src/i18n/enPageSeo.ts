/** 英文镜像页的 SEO 元数据；面包屑与相关搜索复用 pageNav.ts，由 Layout 自动翻译并本地化。 */
export interface EnPageSeo {
  title: string
  description: string
  jsonLd: Record<string, unknown>
}

export const EN_PAGE_SEO: Record<string, EnPageSeo> = {
  '/indicators': {
    title: 'Macro Indicators Overview · Liquidity / Commodities / CPI / Leading - MACRO EDGE',
    description:
      'Macro Indicators Overview: global liquidity (net liquidity, reserves, SOFR−IORB), commodities (WTI, Brent, natural gas, copper, iron ore, gold/oil ratio), CPI inflation (CPI / core CPI / PCE / PPI) and leading indicators (Sahm Rule, NFCI, initial claims).',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: 'Macro Indicators Overview',
      inLanguage: 'en',
      hasPart: [
        { '@type': 'WebPage', name: 'Global Liquidity', url: '/indicators/global-liquidity' },
        { '@type': 'WebPage', name: 'Commodities', url: '/indicators/commodities' },
        { '@type': 'WebPage', name: 'CPI Inflation', url: '/indicators/cpi' },
        { '@type': 'WebPage', name: 'Leading Indicators · Recession Watch', url: '/indicators/leading' },
      ],
    },
  },
  '/indicators/cpi': {
    title: 'CPI Inflation Data · US CPI / PCE / PPI - MACRO EDGE',
    description:
      'US CPI (Consumer Price Index) monitoring: headline CPI YoY, core CPI YoY, PCE YoY, core PCE YoY, PPI YoY historical series and latest readings, CPI vs PCE gap, inflation thermometer and Fed reaction function.',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'US CPI Inflation Dataset',
      keywords: 'CPI,core CPI,PCE,core PCE,PPI,inflation data,US CPI,inflation expectations',
      creator: { '@type': 'Organization', name: 'MACRO EDGE' },
      distribution: { '@type': 'DataDownload', encodingFormat: 'text/html' },
      variableMeasured: [
        { '@type': 'PropertyValue', name: 'CPIAUCSL', unitText: 'index' },
        { '@type': 'PropertyValue', name: 'CPILFESL', unitText: 'index' },
        { '@type': 'PropertyValue', name: 'PCEPI', unitText: 'index' },
        { '@type': 'PropertyValue', name: 'PCEPILFE', unitText: 'index' },
        { '@type': 'PropertyValue', name: 'PPIACO', unitText: 'index' },
      ],
      temporalCoverage: '1947-01-01/..',
    },
  },
  '/indicators/commodities': {
    title: 'Commodities · WTI / Brent / Natural Gas / Copper / Iron Ore - MACRO EDGE',
    description:
      'Commodity monitoring: WTI and Brent crude, Henry Hub natural gas, global copper, iron ore, Brent−WTI spread, gold/oil ratio and the IMF global commodity price index.',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'Commodities Dataset',
      keywords: 'WTI,Brent,natural gas,copper,iron ore,gold/oil ratio,IMF,commodities,crude oil',
      creator: { '@type': 'Organization', name: 'MACRO EDGE' },
      distribution: { '@type': 'DataDownload', encodingFormat: 'text/html' },
      variableMeasured: [
        { '@type': 'PropertyValue', name: 'WTI', unitText: 'USD/barrel' },
        { '@type': 'PropertyValue', name: 'Brent', unitText: 'USD/barrel' },
        { '@type': 'PropertyValue', name: 'Henry Hub', unitText: 'USD/MMBtu' },
        { '@type': 'PropertyValue', name: 'LME Copper', unitText: 'USD/ton' },
        { '@type': 'PropertyValue', name: 'Iron Ore', unitText: 'USD/ton' },
      ],
      temporalCoverage: '2000-01-01/..',
    },
  },
  '/indicators/global-liquidity': {
    title: 'Global Liquidity Monitor · Fed Balance Sheet / RRP / TGA / Net Liquidity - MACRO EDGE',
    description:
      'Global liquidity monitoring: Fed balance sheet, overnight reverse repo (RRP), Treasury General Account (TGA), net liquidity, bank reserves (WRESBAL), SOFR vs IORB spread and the M1/M2 wedge.',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'Global Liquidity Dataset',
      keywords: 'Fed balance sheet,RRP,TGA,net liquidity,SOFR,IORB,bank reserves,M1,M2,global liquidity',
      creator: { '@type': 'Organization', name: 'MACRO EDGE' },
      distribution: { '@type': 'DataDownload', encodingFormat: 'text/html' },
      variableMeasured: [
        { '@type': 'PropertyValue', name: 'WALCL', unitText: 'million USD' },
        { '@type': 'PropertyValue', name: 'RRPONTSYAWARD', unitText: 'million USD' },
        { '@type': 'PropertyValue', name: 'WTREGEN', unitText: 'million USD' },
        { '@type': 'PropertyValue', name: 'WRESBAL', unitText: 'million USD' },
        { '@type': 'PropertyValue', name: 'SOFR', unitText: 'percent' },
        { '@type': 'PropertyValue', name: 'IORB', unitText: 'percent' },
        { '@type': 'PropertyValue', name: 'M1SL', unitText: 'billion USD' },
        { '@type': 'PropertyValue', name: 'M2SL', unitText: 'billion USD' },
      ],
      temporalCoverage: '2002-01-01/..',
    },
  },
  '/indicators/leading': {
    title: 'Leading Indicators · Recession Watch · Sahm Rule - MACRO EDGE',
    description:
      'Leading indicators and recession watch: Sahm Rule, NFCI financial conditions index, initial jobless claims (ICSA), core capital goods orders, building permits, Michigan consumer sentiment, capacity utilization and nonfarm payrolls.',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'Leading Indicators & Recession Watch Dataset',
      keywords: 'recession watch,Sahm Rule,NFCI,initial jobless claims,building permits,recession',
      creator: { '@type': 'Organization', name: 'MACRO EDGE' },
      distribution: { '@type': 'DataDownload', encodingFormat: 'text/html' },
      variableMeasured: [
        { '@type': 'PropertyValue', name: 'NFCI', unitText: 'index' },
        { '@type': 'PropertyValue', name: 'ICSA', unitText: 'persons' },
        { '@type': 'PropertyValue', name: 'UNRATE', unitText: 'percent' },
        { '@type': 'PropertyValue', name: 'INDPRO', unitText: 'index' },
        { '@type': 'PropertyValue', name: 'PERMIT', unitText: 'thousand units' },
        { '@type': 'PropertyValue', name: 'UMCSENT', unitText: 'index' },
      ],
      temporalCoverage: '1960-01-01/..',
    },
  },
  '/analysis': {
    title: 'Macro Analysis Overview · Yield Curve / Inflation Anchor / Credit Stress / Cross-Asset - MACRO EDGE',
    description:
      'Macro Analysis Overview: yield curve (10Y−2Y spread, Nelson-Siegel factors), inflation anchor (breakeven inflation and z-score), credit stress (BBB / high-yield spreads), cross-asset linkage (correlation matrix and regimes) and macro consensus (five-signal z-score).',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: 'Macro Analysis Overview',
      inLanguage: 'en',
      hasPart: [
        { '@type': 'WebPage', name: 'Yield Curve Regime', url: '/analysis/yield-curve' },
        { '@type': 'WebPage', name: 'Inflation Anchor', url: '/analysis/inflation-anchor' },
        { '@type': 'WebPage', name: 'Credit Stress', url: '/analysis/credit-stress' },
        { '@type': 'WebPage', name: 'Cross-Asset Correlation', url: '/analysis/cross-asset' },
        { '@type': 'WebPage', name: 'Macro Consensus', url: '/analysis/macro-consensus' },
      ],
    },
  },
  '/analysis/yield-curve': {
    title: 'Yield Curve Regime · 10Y-2Y Spread & Recession Watch - MACRO EDGE',
    description:
      'Yield curve regime analysis: 10Y−2Y term spread, Nelson-Siegel level/slope/curvature factors, inversion duration and forward equity returns after regime shifts.',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'Yield Curve Regime Dataset',
      keywords: 'yield curve,10Y-2Y spread,Nelson-Siegel,inversion,recession,term premium',
      creator: { '@type': 'Organization', name: 'MACRO EDGE' },
      distribution: { '@type': 'DataDownload', encodingFormat: 'text/html' },
      temporalCoverage: '1970-01-01/..',
    },
  },
  '/analysis/inflation-anchor': {
    title: 'Inflation Expectations Anchor · Breakeven & Z-Score - MACRO EDGE',
    description:
      'Inflation expectations anchor: 10Y breakeven deviation from the 2% target, rolling z-score and percentile, 5Y5Y forward expectations, TIPS real-yield curve and expected-minus-realised gap.',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'Inflation Expectations Anchor Dataset',
      keywords: 'inflation expectations,breakeven,TIPS,5Y5Y forward,z-score,de-anchor',
      creator: { '@type': 'Organization', name: 'MACRO EDGE' },
      distribution: { '@type': 'DataDownload', encodingFormat: 'text/html' },
      temporalCoverage: '2003-01-01/..',
    },
  },
  '/analysis/credit-stress': {
    title: 'Credit Stress · BBB / High-Yield Spreads - MACRO EDGE',
    description:
      'Credit stress monitoring: BBB and high-yield OAS levels, historical percentiles and changes, rate–credit cross stress and forward S&P 500 performance after high-stress episodes.',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'Credit Stress Dataset',
      keywords: 'credit spread,BBB,high yield,OAS,credit stress,financial conditions',
      creator: { '@type': 'Organization', name: 'MACRO EDGE' },
      distribution: { '@type': 'DataDownload', encodingFormat: 'text/html' },
      temporalCoverage: '1996-01-01/..',
    },
  },
  '/analysis/cross-asset': {
    title: 'Cross-Asset Correlation · Linkage Matrix & Regimes - MACRO EDGE',
    description:
      'Cross-asset linkage: 63-day rolling correlations across equities, bonds, gold, commodities and the dollar, correlation matrix, diversification score and linkage regimes.',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'Cross-Asset Correlation Dataset',
      keywords: 'cross-asset correlation,diversification,contagion,flight to quality,correlation regime',
      creator: { '@type': 'Organization', name: 'MACRO EDGE' },
      distribution: { '@type': 'DataDownload', encodingFormat: 'text/html' },
      temporalCoverage: '2005-01-01/..',
    },
  },
  '/analysis/macro-consensus': {
    title: 'Macro Consensus Score · Five-Signal Z-Score - MACRO EDGE',
    description:
      'Macro consensus scoring: weighted z-score across Fed balance sheet, VIX, 10Y−2Y spread, 10Y inflation expectations and BBB credit spread, with GDP nowcast cross-check.',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'Macro Consensus Dataset',
      keywords: 'macro consensus,z-score,Fed balance sheet,VIX,inflation expectations,GDP nowcast',
      creator: { '@type': 'Organization', name: 'MACRO EDGE' },
      distribution: { '@type': 'DataDownload', encodingFormat: 'text/html' },
      temporalCoverage: '2010-01-01/..',
    },
  },
}
