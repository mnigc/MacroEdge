import { useEffect, useRef, useState } from 'react'
import { SimulationStage } from './SimulationStage'
import { StockFlowSim } from './StockFlowSim'
import { StockDividendSim } from './StockDividendSim'
import { RateCycleSim } from './RateCycleSim'
import { StoveSim } from './StoveSim'
import { IslandMoneySim } from './IslandMoneySim'
import { NodeDetail } from './NodeDetail'
import { PageHeader } from '../ui/PageHeader'
import { MacroCard } from '../ui/MacroCard'
import type { KnowledgeNode, KnowledgeTopic } from './graph'

export interface RelatedTopic {
  slug: string
  title: string
  subtitle: string
}

interface Props {
  topic: KnowledgeTopic
  related?: RelatedTopic[]
}

/** 演示模式：宿主容器钉满视口（配合 requestFullscreen），舞台内容自动放大 */
const PANEL_BG = 'rgba(11,16,26,.92)'
const PANEL_BORDER = 'rgba(148,163,184,.18)'

function leadSentence(text: string) {
  const end = text.search(/[。！？!?]/)
  return end < 0 ? text : text.slice(0, end + 1)
}

export function KnowledgeTopicPage({ topic, related = [] }: Props) {
  const [selected, setSelected] = useState<KnowledgeNode | null>(null)
  const [present, setPresent] = useState(false)
  const hostRef = useRef<HTMLDivElement>(null)
  /* 三幕剧模式（?act=1/2/3，仅货币创造页使用）：隐藏舞台之外的页面级板块，录制画面保持纯净 */
  const [act] = useState<1 | 2 | 3 | null>(() => {
    if (typeof window === 'undefined') return null
    const v = new URLSearchParams(window.location.search).get('act')
    return v === '1' || v === '2' || v === '3' ? (Number(v) as 1 | 2 | 3) : null
  })

  /* 进入演示模式：锁滚动 + 申请全屏；Esc（全屏退出事件或按键）自动还原 */
  useEffect(() => {
    if (!present) return
    document.body.style.overflow = 'hidden'
    const el = hostRef.current
    el?.requestFullscreen?.().catch(() => {})
    const onFs = () => {
      if (!document.fullscreenElement) setPresent(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPresent(false)
    }
    document.addEventListener('fullscreenchange', onFs)
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = ''
      document.removeEventListener('fullscreenchange', onFs)
      window.removeEventListener('keydown', onKey)
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    }
  }, [present])

  return (
    <div className="flex flex-col gap-4">
      <a
        href="/knowledge"
        aria-label="返回知识图谱"
        className="inline-flex w-fit items-center gap-1.5 text-xs text-ink-3 transition-colors duration-1 ease-terminal hover:text-ink-2"
      >
        <svg
          className="h-3.5 w-3.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path d="M19 12H5m6-7-7 7 7 7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        返回知识图谱
      </a>

      <PageHeader title={topic.title} />

      {topic.intro && (
        <MacroCard padding="md" accent="blue">
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] md:items-start">
            <div>
              <p className="text-2xs font-bold uppercase tracking-widest text-accent">先抓住核心</p>
              <p className="mt-1 text-base font-semibold leading-relaxed text-ink">{leadSentence(topic.intro)}</p>
            </div>
            <div className="md:border-l md:border-line md:pl-4">
              <p className="text-2xs font-bold uppercase tracking-widest text-ink-3">一句话主线</p>
              <p className="mt-1 text-sm leading-relaxed text-ink-2">{leadSentence(topic.conclusion)}</p>
              <details className="group mt-2">
                <summary className="w-fit cursor-pointer text-xs font-medium text-accent hover:text-ink">
                  展开完整背景
                </summary>
                <p className="mt-2 text-xs leading-relaxed text-ink-2">{topic.intro}</p>
              </details>
            </div>
          </div>
        </MacroCard>
      )}

      {topic.sim && (
        <p className="-mb-2 rounded-md border border-line bg-surface px-3 py-2 text-xs leading-relaxed text-ink-3">
          {topic.sim === 'stock-flow'
            ? '水池是交易资金压力的比喻。每笔成交都有买卖双方，不能把它理解成现金单向流入，也不能把市值变化当成等额现金流。模拟器只展示简化的边际价格机制。'
            : topic.sim === 'money-creation'
              ? '金匠与黄金储备是历史类比；现代银行存款创造主要通过贷款发生，放贷受多种条件约束。此模拟器保留历史模型旋钮，结果不代表现代银行体系或通胀预测。'
              : '模拟器是帮助理解方向与反馈机制的简化示意。现实经济还受制度、预期、供需和金融条件等因素共同影响，滑杆结果不代表预测。'}
        </p>
      )}

      {/* 推演舞台占满整行；选中节点后详情面板浮在舞台右上（不挤压画布），窄屏落在画布下方。
          演示模式下宿主钉满视口并申请全屏，舞台之外的一切隐藏。
          sim 主题（股票涨跌/分红、加息/降息、通胀/通缩/滞胀的水箱或灶台模拟）渲染专属模拟器，其余渲染通用因果图画布 */}
      <div ref={hostRef} className={present ? 'kn-present-host' : 'relative'}>
        {topic.sim === 'stock-flow' ? (
          <StockFlowSim present={present} onTogglePresent={() => setPresent((v) => !v)} />
        ) : topic.sim === 'stock-dividend' ? (
          <StockDividendSim present={present} onTogglePresent={() => setPresent((v) => !v)} />
        ) : topic.sim === 'money-creation' ? (
          <IslandMoneySim present={present} onTogglePresent={() => setPresent((v) => !v)} />
        ) : topic.sim === 'rate-hike' || topic.sim === 'rate-cut' ? (
          <RateCycleSim
            mode={topic.sim === 'rate-hike' ? 'hike' : 'cut'}
            present={present}
            onTogglePresent={() => setPresent((v) => !v)}
          />
        ) : topic.sim === 'inflation' || topic.sim === 'deflation' || topic.sim === 'stagflation' ? (
          <StoveSim
            mode={topic.sim}
            present={present}
            onTogglePresent={() => setPresent((v) => !v)}
          />
        ) : (
          <>
            <SimulationStage
              nodes={topic.nodes}
              edges={topic.edges}
              storyline={topic.storyline}
              scenarios={topic.scenarios}
              selected={selected?.id ?? null}
              onSelect={setSelected}
              present={present}
              onTogglePresent={() => setPresent((v) => !v)}
            />
            {!present && selected && (
              <aside
                className="absolute bottom-2 left-2 right-2 z-20 max-h-[42vh] overflow-y-auto rounded-lg shadow-xl shadow-black/40 lg:bottom-auto lg:left-auto lg:right-3 lg:top-[110px] lg:w-[320px] lg:max-h-[calc(100%-9rem)]"
                aria-label={`${selected.label}的节点说明`}
                style={{ background: PANEL_BG, border: `1px solid ${PANEL_BORDER}`, backdropFilter: 'blur(10px)' }}
              >
                <NodeDetail node={selected} nodes={topic.nodes} edges={topic.edges} onSelect={setSelected} />
              </aside>
            )}
          </>
        )}
      </div>

        <MacroCard padding="lg" accent="gold">
          <h2 className="mb-2 text-2xs font-bold uppercase tracking-widest text-warn">机制总结</h2>
          <p className="text-sm leading-loose text-ink-2">{topic.conclusion}</p>
        </MacroCard>

      {related.length > 0 && (
        <section>
          <h2 className="mb-2 text-2xs font-bold uppercase tracking-widest text-ink-3">
            继续探索其他机制图
          </h2>
          <div className="grid gap-2 sm:grid-cols-3">
            {related.map((r) => (
              <a
                key={r.slug}
                href={`/knowledge/${r.slug}`}
                className="group flex items-center gap-2.5 rounded-lg border border-line bg-surface p-3 transition-colors duration-1 ease-terminal hover:border-accent/60 hover:bg-surface-2"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink">{r.title}</span>
                  <span className="mt-0.5 block truncate text-2xs text-ink-3">{r.subtitle}</span>
                </span>
                <svg
                  className="h-4 w-4 shrink-0 text-ink-3 transition-transform duration-2 ease-terminal group-hover:translate-x-0.5 group-hover:text-accent"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5 12h14m-6-6 6 6-6 6" />
                </svg>
              </a>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
