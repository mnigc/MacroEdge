import { useEffect, useState } from 'react'

/**
 * 顶栏三档主题切换：跟随系统 / 浅色（纸面）/ 深色（夜墨）。
 *
 * 与 Layout.astro 的无闪烁引导脚本共用同一套 localStorage 键 'theme'
 * 与 html[data-theme] / html[data-theme-pref] 约定；切换后 ECharts
 * （useChartTheme）与 <em-stations> 都会自动跟随，无需广播事件。
 */
type Pref = 'auto' | 'light' | 'dark'

const ORDER: Pref[] = ['auto', 'light', 'dark']
const LABELS: Record<Pref, string> = {
  auto: '主题：跟随系统',
  light: '主题：浅色',
  dark: '主题：深色',
}
const THEME_COLORS = { light: '#F7F4EE', dark: '#111310' }

function resolve(pref: Pref): 'light' | 'dark' {
  if (pref !== 'auto') return pref
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function apply(pref: Pref) {
  const doc = document.documentElement
  const theme = resolve(pref)
  doc.dataset.themePref = pref
  doc.dataset.theme = theme
  try {
    localStorage.setItem('theme', pref)
  } catch {
    /* 隐私模式禁用存储时仅在当前会话生效 */
  }
  const meta = document.querySelector("meta[name='theme-color']")
  meta?.setAttribute('content', THEME_COLORS[theme])
}

function ThemeIcon({ pref }: { pref: Pref }) {
  if (pref === 'light') {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4.5" />
        <path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6" />
      </svg>
    )
  }
  if (pref === 'dark') {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8Z" />
      </svg>
    )
  }
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" opacity="0.4" />
      <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function ThemeToggle() {
  // SSR 与客户端首帧都渲染 'auto'，避免 hydration 不一致；挂载后由引导脚本写入的
  // data-theme-pref 同步真实偏好。
  const [pref, setPref] = useState<Pref>('auto')

  useEffect(() => {
    const initial = document.documentElement.dataset.themePref
    setPref(initial === 'light' || initial === 'dark' ? initial : 'auto')

    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    const onSystemChange = () => {
      if (document.documentElement.dataset.themePref === 'auto') apply('auto')
    }
    mq?.addEventListener?.('change', onSystemChange)
    return () => mq?.removeEventListener?.('change', onSystemChange)
  }, [])

  const toggle = () => {
    const next = ORDER[(ORDER.indexOf(pref) + 1) % ORDER.length]
    apply(next)
    setPref(next)
  }

  return (
    <button
      type="button"
      data-theme-toggle
      onClick={toggle}
      title={LABELS[pref]}
      aria-label={LABELS[pref]}
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-transparent text-ink-3 transition-colors duration-1 ease-terminal hover:border-line-strong hover:bg-surface-2 hover:text-ink"
    >
      <ThemeIcon pref={pref} />
    </button>
  )
}
