import { useMemo } from 'react'
import { useThemeMode } from '../ui/theme'

/* =============================================================================
 * 知识图谱共享模型（框架无关，ReactFlow 之外也可安全引用）
 *
 * 节点类型色是领域语义色，不随主题改变「色相」，但随主题切换明度档位：
 *   - dark 主题用 400 档（亮），light 主题用 700 档（深），保证两端都可读。
 *   - ReactFlow 的连线描边、箭头 marker 与小地图颜色走 SVG 属性，
 *     CSS 变量在属性里不解析，所以这里提供运行时解析好的调色板（同 ui/theme.tsx 的做法）。
 *   - DOM 侧（.astro 静态图例）用 tokens.css 的 --kn-* 变量，色值需与本文件同步。
 * ============================================================================= */

export interface KnowledgeNode {
  id: string
  label: string
  type:
    | 'driver'
    | 'signal'
    | 'response'
    | 'asset'
    | 'market'
    | 'regime'
    | 'structural'
    | 'case'
    | 'cross'
  desc: string
}

export interface KnowledgeEdge {
  source: string
  target: string
  label: string
  /**
   * 关系语义（海报式视觉的箭头配色依据）：
   * - push  推动/强化（蓝）  - drag 压制/负相关（红）  - link 中性传导/信息（灰）
   * 缺省时箭头退回「按源节点类型着色」的旧逻辑。
   */
  kind?: 'push' | 'drag' | 'link'
  /** 情景推演时该边触发后目标节点的涨跌方向；缺省时从 label 末段的 ↑/↓ 解析 */
  te?: 'up' | 'down'
  /** 标签落点手动微调（屏幕像素）：自动散布算法个别重叠时的人工逃生口 */
  lx?: number
  ly?: number
}

/** 大白话故事线：把主链翻译成口语步骤，点击步骤即选中对应节点 */
export interface KnowledgeStorylineStep {
  /** 对应的节点 id（必须存在于 nodes） */
  node: string
  /** 口语化的一步，如「钱印多了」 */
  text: string
}

/** 情景推演链中的一步：冲击沿 chain 逐跳传播 */
export interface KnowledgeScenarioStep {
  /** 该步点亮的节点 id（必须存在于 nodes；第一步是冲击源头） */
  node: string
  /** 触发该节点的边的 source 节点 id（缺省用上一步的 node）；用于寻找到达该节点的边并放流 */
  via?: string
  /** 该节点此步的涨跌方向（缺省时从触发边的 te / label 解析） */
  effect?: 'up' | 'down'
  /** 该步的大字幕口播词（缺省退化为触发边 label / 节点 label） */
  note?: string
}

/** 情景预设：一键播放一条冲击传导链（如「实际利率飙升」） */
export interface KnowledgeScenario {
  id: string
  /** 按钮文案，如「加息冲击」 */
  label: string
  /** hover 提示的一句话 */
  desc?: string
  /** 冲击传导链（2-7 步） */
  chain: KnowledgeScenarioStep[]
}

/** 底部「看点」栏：每主题 2-3 个动作指引 */
export interface KnowledgeWatchpoint {
  title: string
  lead: string
  text: string
}

export interface KnowledgeTopic {
  title: string
  subtitle: string
  intro: string
  conclusion: string
  strategy: string[]
  nodes: KnowledgeNode[]
  edges: KnowledgeEdge[]
  storyline?: KnowledgeStorylineStep[]
  watchpoints?: KnowledgeWatchpoint[]
  scenarios?: KnowledgeScenario[]
  /**
   * 专属动态模拟器标识：设置后主题页渲染对应的定制模拟组件（水箱水流模拟），
   * 而不是通用因果图画布。nodes/edges 为空数组。
   * stock-flow = 股票涨跌逻辑（资金池），stock-dividend = 股票分红机制（利润 → 分红 → 口袋），
   * rate-hike / rate-cut = 加息 / 降息逻辑（利率周期，共用 RateCycleSim，方向相反），
   * inflation / deflation / stagflation = 通胀 / 通缩 / 滞胀（灶台烧汤，共用 StoveSim），
   * money-creation = 货币创造（小岛经济学，IslandMoneySim）
   */
  sim?: 'stock-flow' | 'stock-dividend' | 'rate-hike' | 'rate-cut' | 'inflation' | 'deflation' | 'stagflation' | 'money-creation'
}

export type KnowledgeNodeType = KnowledgeNode['type']

export interface NodeTypeMeta {
  key: KnowledgeNodeType
  /** 图例中展示的中文名 */
  label: string
  /** tokens.css 对应的 --kn-* 变量名（DOM 静态场景使用） */
  cssVar: string
  dark: string
  light: string
}

/** 图例顺序即展示顺序 */
export const NODE_TYPES: NodeTypeMeta[] = [
  { key: 'driver', label: '驱动因素', cssVar: '--kn-driver', dark: '#fbbf24', light: '#b45309' },
  { key: 'signal', label: '观察信号', cssVar: '--kn-signal', dark: '#22d3ee', light: '#0e7490' },
  { key: 'response', label: '政策响应', cssVar: '--kn-response', dark: '#60a5fa', light: '#1d4ed8' },
  { key: 'asset', label: '资产', cssVar: '--kn-asset', dark: '#f87171', light: '#b91c1c' },
  { key: 'market', label: '市场含义', cssVar: '--kn-market', dark: '#a78bfa', light: '#6d28d9' },
  { key: 'regime', label: '宏观状态', cssVar: '--kn-regime', dark: '#34d399', light: '#047857' },
  { key: 'structural', label: '结构机制', cssVar: '--kn-structural', dark: '#94a3b8', light: '#475569' },
  { key: 'case', label: '历史案例', cssVar: '--kn-case', dark: '#f0abfc', light: '#a21caf' },
  { key: 'cross', label: '跨市场', cssVar: '--kn-cross', dark: '#fb923c', light: '#c2410c' },
]

export const NODE_TYPE_MAP: Record<KnowledgeNodeType, NodeTypeMeta> = Object.fromEntries(
  NODE_TYPES.map((m) => [m.key, m]),
) as Record<KnowledgeNodeType, NodeTypeMeta>

export function nodeTypeMeta(type: KnowledgeNodeType): NodeTypeMeta {
  return NODE_TYPE_MAP[type] ?? NODE_TYPE_MAP.driver
}

export interface ResolvedNodeType {
  /** 实色（SVG 属性安全：marker / minimap / 连线描边可直接用） */
  color: string
  /** 同色 16% 透明度的浅底（8 位 hex，属性同样安全） */
  bg: string
  cssVar: string
  label: string
}

function resolve(meta: NodeTypeMeta, mode: 'dark' | 'light'): ResolvedNodeType {
  const color = mode === 'dark' ? meta.dark : meta.light
  return { color, bg: `${color}29`, cssVar: `var(${meta.cssVar})`, label: meta.label }
}

export type NodeTypePalette = Record<KnowledgeNodeType, ResolvedNodeType>

/** 随 html[data-theme] 自动切换的节点类型调色板（SSR 首帧为 dark 档） */
export function useNodeTypePalette(): NodeTypePalette {
  const mode = useThemeMode()
  return useMemo(
    () => Object.fromEntries(NODE_TYPES.map((m) => [m.key, resolve(m, mode)])) as NodeTypePalette,
    [mode],
  )
}

export function typeColorOf(palette: NodeTypePalette, type: KnowledgeNodeType): string {
  return (palette[type] ?? palette.driver).color
}

/**
 * 情景推演时该边触发后目标节点的涨跌方向：
 * 优先显式 te；退化解析边标签末段的 ↑/↓（边标签规范「因子↑→机制→结果↓」保证多数边可解析）。
 */
export function edgeTargetEffect(edge: KnowledgeEdge): 'up' | 'down' | null {
  if (edge.te) return edge.te
  const last = edge.label.split('→').pop() ?? ''
  if (last.includes('↑')) return 'up'
  if (last.includes('↓')) return 'down'
  return null
}
