import { zh } from './zh'
import { en } from './en'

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

/** 本轮已翻译的页面路径（英文侧），用于导航与语言切换避免死链 */
export const EN_PAGES = new Set(['/', '/method'])

/** 当前页是否存在目标语言版本；没有则回退到该语言首页 */
export function switchLangPath(pathname: string, target: Lang): string {
  const zhPath = localizedPath(pathname, 'zh')
  if (target === 'zh') return zhPath
  return EN_PAGES.has(zhPath) ? localizedPath(zhPath, 'en') : '/en'
}
