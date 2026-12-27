import { zh } from './zh'
import { en } from './en'
import { EN_BY_SOURCE } from './enBySource'

export type Lang = 'zh' | 'en'

export const DICTIONARIES: Record<Lang, Record<string, string>> = { zh, en }

/** 去掉构建期预渲染产物的 .html 后缀，统一为运行时 URL 形态 */
export function cleanPath(pathname: string): string {
  return pathname.replace(/\.html$/, '') || '/'
}

/** 按 URL 路径判定语言：/en 与 /en/* 为英文，其余为中文 */
export function getLang(pathname: string): Lang {
  const p = cleanPath(pathname)
  return p === '/en' || p.startsWith('/en/') ? 'en' : 'zh'
}

/** 把中文路径映射到目标语言的规范路径（无尾斜杠） */
export function localizedPath(path: string, lang: Lang): string {
  const input = cleanPath(path)
  const clean = input.startsWith('/') ? input : `/${input}`
  const zhPath = clean === '/en' || clean.startsWith('/en/') ? clean.slice(3) || '/' : clean
  if (lang === 'zh') return zhPath === '/' ? '/' : zhPath.replace(/\/$/, '')
  return zhPath === '/' ? '/en' : `/en${zhPath.replace(/\/$/, '')}`
}

/** 取词条；英文缺失时回退中文，支持 {var} 占位符替换 */
export function t(lang: Lang, key: string, vars?: Record<string, string | number>): string {
  const raw = DICTIONARIES[lang][key] ?? DICTIONARIES.zh[key] ?? key
  if (!vars) return raw
  return raw.replace(/\{(\w+)\}/g, (m, name: string) =>
    name in vars ? String(vars[name]) : m,
  )
}

/**
 * 按中文原文查英文译文（仪表盘与页面文案的渐进式翻译通道）。
 * 未登记的条目直接回退中文，保证翻译过程中界面不会破损；
 * 后续接翻译 API 时可按缺失 key 批量补词，无需改组件结构。
 */
export function tr(lang: Lang, source: string): string {
  if (lang === 'zh') return source
  return EN_BY_SOURCE[source] ?? source
}

/** 客户端读取 <html lang>，供模块级常量/辅助函数调用（SSR 时回退中文） */
export function pageLang(): Lang {
  if (typeof document === 'undefined') return 'zh'
  return document.documentElement.lang === 'en' ? 'en' : 'zh'
}

/** 本轮已翻译的页面路径（英文侧），用于导航与语言切换避免死链 */
export const EN_PAGES = new Set([
  '/', '/method', '/weekly', '/signal-board', '/signals/regime', '/signals/gold',
  '/indicators', '/indicators/cpi', '/indicators/commodities',
  '/indicators/global-liquidity', '/indicators/leading',
  '/analysis', '/analysis/yield-curve', '/analysis/inflation-anchor',
  '/analysis/credit-stress', '/analysis/cross-asset', '/analysis/macro-consensus',
])

/** 当前页是否存在目标语言版本；没有则回退到该语言首页 */
export function switchLangPath(pathname: string, target: Lang): string {
  const zhPath = localizedPath(pathname, 'zh')
  if (target === 'zh') return zhPath
  return EN_PAGES.has(zhPath) ? localizedPath(zhPath, 'en') : '/en'
}
