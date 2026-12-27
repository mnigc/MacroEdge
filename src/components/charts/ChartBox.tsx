import type { EChartsOption } from 'echarts'
import { useChart } from './useChart'
import { tr, type Lang } from '../../i18n'

interface Props {
  option: EChartsOption | null
  /** 像素高度 */
  height?: number
  className?: string
  /** 用于 useChart 的依赖数组，调用方应传 [option] */
  deps?: unknown[]
}

/** 图表右上角的导出工具：下载 PNG / CSV，悬停或键盘聚焦时出现 */
function ChartTools({
  getPng,
  getCsv,
}: {
  getPng: () => string | null
  getCsv?: () => string | null
}) {
  const stamp = () => {
    const d = new Date()
    const p = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
  }
  // ChartTools 仅在客户端渲染，可直接读取 <html lang> 免去逐层传参
  const lang: Lang = typeof document !== 'undefined' && document.documentElement.lang === 'en' ? 'en' : 'zh'
  const btn =
    'rounded-sm border border-line bg-surface px-1.5 py-0.5 font-mono text-2xs text-ink-3 transition-colors duration-1 ease-terminal hover:border-line-strong hover:bg-surface-2 hover:text-ink focus-visible:opacity-100'

  const downloadPng = () => {
    const url = getPng()
    if (!url) return
    const a = document.createElement('a')
    a.href = url
    a.download = `macroedge-chart-${stamp()}.png`
    a.click()
  }

  const downloadCsv = () => {
    const csv = getCsv?.()
    if (!csv) return
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `macroedge-data-${stamp()}.csv`
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div className="pointer-events-none absolute right-0 top-0 z-10 flex gap-1 opacity-70 transition-opacity duration-1 group-hover/chart:opacity-100 sm:opacity-0 sm:group-hover/chart:opacity-100 sm:focus-within:opacity-100">
      <button
        type="button"
        onClick={downloadPng}
        className={`pointer-events-auto ${btn}`}
        title={tr(lang, '下载图表图片 (PNG)')}
        aria-label={tr(lang, '下载图表图片')}
      >
        PNG
      </button>
      {getCsv && (
        <button
          type="button"
          onClick={downloadCsv}
          className={`pointer-events-auto ${btn}`}
          title={tr(lang, '下载图表数据 (CSV)')}
          aria-label={tr(lang, '下载图表数据')}
        >
          CSV
        </button>
      )}
    </div>
  )
}

/**
 * 图表容器。集中处理尺寸、圆角与导出工具，避免每个仪表盘各写一遍内联样式。
 * 调用方负责用 useMemo 缓存 option。
 */
export function ChartBox({ option, height = 320, className, deps }: Props) {
  const { ref, getPng, getCsv } = useChart(option, deps ?? [option])
  const canCsv = !!option && 'xAxis' in option
  return (
    <div className="group/chart relative">
      <div
        ref={ref}
        className={['w-full overflow-hidden', className].filter(Boolean).join(' ')}
        style={{ height: `${height}px` }}
      />
      <ChartTools getPng={getPng} getCsv={canCsv ? getCsv : undefined} />
    </div>
  )
}

/**
 * 响应式高度：移动端矮一些，桌面端正常。
 * 用 CSS 类而非内联 height，让 ResizeObserver 自然跟随。
 */
export function ResponsiveChartBox({
  option,
  className,
  deps,
}: Omit<Props, 'height'>) {
  const { ref, getPng, getCsv } = useChart(option, deps ?? [option])
  const canCsv = !!option && 'xAxis' in option
  return (
    <div className="group/chart relative">
      <div
        ref={ref}
        className={[
          'h-[260px] w-full overflow-hidden sm:h-[320px] lg:h-[380px]',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
      />
      <ChartTools getPng={getPng} getCsv={canCsv ? getCsv : undefined} />
    </div>
  )
}
