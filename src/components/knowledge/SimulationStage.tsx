import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import ReactFlow, {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlowProvider,
  applyNodeChanges,
  getSmoothStepPath,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type NodeTypes,
} from 'reactflow'
import 'reactflow/dist/style.css'
import {
  NODE_TYPES,
  edgeTargetEffect,
  nodeTypeMeta,
  type KnowledgeEdge,
  type KnowledgeNode,
  type KnowledgeScenario,
  type KnowledgeStorylineStep,
} from './graph'

/* =============================================================================
 * 动态推演舞台（替代旧静态因果图画布）
 *
 * 设计约定：
 * - 舞台锁定深色演播厅配色（不随站内主题切换），保证每条视频素材一致；
 *   页面其余部分（标题/看点/结论）仍走站内双主题。
 * - 涨跌辉光用 A 股习惯「红涨绿跌」（仅舞台局部语义，不改站内 tokens）。
 * - 连线保持 smoothstep 直角折线（用户明确否决过弧线）；布局间距常量
 *   与旧版一致——改小必然重新引入机制标签裁切。
 * - 三种状态：自由探索（常驻氛围动画）/ 主线播放（storyline 逐节点）/
 *   情景推演（scenario.chain 逐跳传播，节点红绿辉光 + 边粒子放流）。
 * ============================================================================= */

const STAGE_BG =
  'radial-gradient(1100px 520px at 72% -12%, rgba(96,165,250,.10), transparent 62%), ' +
  'radial-gradient(900px 460px at 8% 112%, rgba(167,139,250,.08), transparent 58%), ' +
  'linear-gradient(180deg, #060911 0%, #0a1019 100%)'

/** A 股涨跌语义（舞台锁定）：红涨绿跌 */
const UP = '#ff5d5d'
const DOWN = '#2fd58f'

/** 边语义色（深色底调档）：同向推动=蓝、反向压制=红、中性传导=灰 */
const EDGE_KIND: Record<'push' | 'drag' | 'link', string> = {
  push: '#5fa5ff',
  drag: '#ff6d6d',
  link: '#8f9cb1',
}

/** 舞台固定深色文字/面板（不使用 CSS 变量） */
const INK = {
  text: '#e8eef7',
  text2: '#b9c5d6',
  text3: '#8d9bb0',
  border: 'rgba(148,163,184,.16)',
  border2: 'rgba(148,163,184,.32)',
  panel: 'rgba(11,16,26,.82)',
} as const

function nodeColorOf(type: KnowledgeNode['type']): string {
  return nodeTypeMeta(type).dark
}

/* ---------- 布局：分层流程图（与旧版完全一致，勿改间距） ---------- */

export interface LayeredLayout {
  positions: Map<string, { x: number; y: number }>
  vertical: boolean
}

function computeLayeredLayout(nodes: KnowledgeNode[], edges: KnowledgeEdge[]): LayeredLayout {
  const ids = nodes.map((n) => n.id)
  const idSet = new Set(ids)
  const valid = edges.filter(
    (e) => idSet.has(e.source) && idSet.has(e.target) && e.source !== e.target,
  )
  const preds = new Map<string, string[]>(ids.map((id) => [id, []]))
  const succs = new Map<string, string[]>(ids.map((id) => [id, []]))
  const link = (list: Map<string, string[]>, from: string, to: string) => {
    const arr = list.get(from)!
    if (!arr.includes(to)) arr.push(to)
  }

  let active = [...valid]
  let layer = new Map<string, number>()
  let processed = new Set<string>()

  const runKahn = () => {
    preds.clear()
    succs.clear()
    ids.forEach((id) => {
      preds.set(id, [])
      succs.set(id, [])
    })
    for (const e of active) {
      link(succs, e.source, e.target)
      link(preds, e.target, e.source)
    }
    layer = new Map()
    processed = new Set()
    const inDeg = new Map<string, number>(ids.map((id) => [id, preds.get(id)!.length]))
    const queue: string[] = ids.filter((id) => inDeg.get(id) === 0)
    const drain = (v: string) => {
      let lv = 0
      for (const p of preds.get(v)!) lv = Math.max(lv, (layer.get(p) ?? 0) + 1)
      layer.set(v, lv)
      processed.add(v)
      for (const u of succs.get(v)!) {
        inDeg.set(u, inDeg.get(u)! - 1)
        if (inDeg.get(u) === 0) queue.push(u)
      }
    }
    while (queue.length > 0) {
      const v = queue.shift()!
      if (!processed.has(v)) drain(v)
    }
  }

  runKahn()
  // 断环：剔除「环内节点之间」的最后一条边，直到全部可分层
  for (let guard = 0; ids.some((id) => !processed.has(id)) && guard < valid.length; guard++) {
    const cyclic = active.filter((e) => !processed.has(e.source) && !processed.has(e.target))
    if (cyclic.length === 0) break
    active = active.filter((e) => e !== cyclic[cyclic.length - 1])
    runKahn()
  }

  // 层内排序：重心法
  const rows: string[][] = []
  const maxL = Math.max(0, ...[...layer.values()])
  for (let l = 0; l <= maxL; l++) rows.push(ids.filter((id) => layer.get(id) === l))
  const order = new Map<string, number>()
  rows.forEach((row) => row.forEach((id, i) => order.set(id, i)))
  const bary = (id: string, nbrs: Map<string, string[]>) => {
    const ns = nbrs.get(id)!.filter((x) => order.has(x))
    if (ns.length === 0) return Number.MAX_SAFE_INTEGER
    return ns.reduce((s, x) => s + order.get(x)!, 0) / ns.length
  }
  for (let pass = 0; pass < 3; pass++) {
    for (let l = 1; l < rows.length; l++) {
      rows[l].sort((a, b) => bary(a, preds) - bary(b, preds) || order.get(a)! - order.get(b)!)
      rows[l].forEach((id, i) => order.set(id, i))
    }
    for (let l = rows.length - 2; l >= 0; l--) {
      rows[l].sort((a, b) => bary(a, succs) - bary(b, succs) || order.get(a)! - order.get(b)!)
      rows[l].forEach((id, i) => order.set(id, i))
    }
  }

  const H_COL_W = 320
  const H_ROW_H = 120
  const V_COL_W = 320
  const V_ROW_H = 132
  const maxRowSize = Math.max(1, ...rows.map((r) => r.length))
  const vertical = rows.length * H_COL_W > maxRowSize * H_ROW_H * 1.8

  const pos = new Map<string, { x: number; y: number }>()
  if (vertical) {
    rows.forEach((row, layerIdx) => {
      const span = (row.length - 1) * V_COL_W
      row.forEach((id, i) => pos.set(id, { x: i * V_COL_W - span / 2, y: layerIdx * V_ROW_H }))
    })
  } else {
    rows.forEach((row, col) => {
      const span = (row.length - 1) * H_ROW_H
      row.forEach((id, i) => pos.set(id, { x: col * H_COL_W, y: i * H_ROW_H - span / 2 - 16 }))
    })
  }
  return { positions: pos, vertical }
}

/* ---------- 节点：玻璃卡片 + 类型辉光 + 涨跌徽标 ---------- */

type NodeState = 'idle' | 'dim' | 'visited' | 'active'

type StageNodeData = {
  label: string
  typeLabel: string
  color: string
  nodeType: KnowledgeNode['type']
  hasIn: boolean
  hasOut: boolean
  vertical: boolean
  /** 播放态由时间线推导；自由态为 idle / dim（选中聚焦时压暗无关节点） */
  state: NodeState
  /** 激活步的涨跌方向（红↑ / 绿↓ 徽标与辉光） */
  effect: 'up' | 'down' | null
  present: boolean
}

function StageNode({ data, selected }: NodeProps<StageNodeData>) {
  const c = data.color
  const effColor = data.effect === 'up' ? UP : data.effect === 'down' ? DOWN : null
  const active = data.state === 'active'
  const visited = data.state === 'visited'
  const glow =
    active
      ? `${effColor ?? c}a6`
      : visited && effColor
        ? `${effColor}3d`
        : selected
          ? `${c}66`
          : undefined
  const pad = data.present ? '10px 14px' : '8px 12px'
  return (
    <div
      style={
        {
          borderColor: active ? (effColor ?? c) : selected ? c : INK.border2,
          borderLeftColor: c,
          background: 'rgba(15,21,33,.80)',
          backdropFilter: 'blur(6px)',
          boxShadow: glow ? `0 0 22px ${glow}` : undefined,
          opacity: data.state === 'dim' ? 0.32 : 1,
          transform: active ? 'scale(1.045)' : undefined,
          padding: pad,
          transition:
            'opacity .35s ease, border-color .25s ease, box-shadow .3s ease, transform .3s ease',
          '--kn-glow': glow ?? 'transparent',
        } as CSSProperties
      }
      className={[
        'relative flex w-max max-w-[230px] cursor-pointer select-none flex-col gap-1',
        'rounded-lg border border-l-[3px]',
        active ? 'kn-node-pulse' : '',
      ].join(' ')}
    >
      <Handle
        type="target"
        position={data.vertical ? Position.Top : Position.Left}
        isConnectable={false}
        style={{ opacity: data.hasIn ? 1 : 0 }}
      />
      <span
        className="flex items-center gap-1.5 font-semibold uppercase tracking-wider"
        style={{ color: c, fontSize: data.present ? 11 : 10 }}
      >
        <span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} aria-hidden="true" />
        {data.typeLabel}
      </span>
      <span
        className="max-w-[206px] truncate font-semibold leading-snug"
        style={{ color: INK.text, fontSize: data.present ? 16 : 14 }}
      >
        {data.label}
      </span>
      {active && effColor && (
        <span
          className="absolute -right-2.5 -top-2.5 flex h-6 w-6 items-center justify-center rounded-full text-sm font-black text-white"
          style={{ background: effColor, boxShadow: `0 0 12px ${effColor}cc` }}
          aria-hidden="true"
        >
          {data.effect === 'up' ? '↑' : '↓'}
        </span>
      )}
      <Handle
        type="source"
        position={data.vertical ? Position.Bottom : Position.Right}
        isConnectable={false}
        style={{ opacity: data.hasOut ? 1 : 0 }}
      />
    </div>
  )
}

const nodeTypes: NodeTypes = { stage: StageNode }

/* ---------- 边：直角折线 + 流动光带 + 粒子（offset-path） ---------- */

type EdgeVisualState = 'idle' | 'dim' | 'selected' | 'passed' | 'active'

type FlowEdgeData = {
  color: string
  state: EdgeVisualState
  labelDx: number
  labelDy: number
  present: boolean
}

function FlowEdge({
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  label,
  data,
}: EdgeProps) {
  const [path, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 12,
  })
  const d = (data ?? {}) as FlowEdgeData
  const color = d.color ?? EDGE_KIND.link
  const state: EdgeVisualState = d.state ?? 'idle'
  const dim = state === 'dim'
  const active = state === 'active'
  const strong = active || state === 'passed' || state === 'selected'
  /* 流动光带：pathLength=130 把虚线周期归一化，长短边视觉速度一致 */
  const dashDur = active ? '1.1s' : state === 'selected' ? '2s' : state === 'passed' ? '2.4s' : '9s'
  const dotCount = active ? 3 : state === 'selected' ? 2 : state === 'passed' ? 2 : 0
  const dotDur = active ? 1.25 : state === 'selected' ? 2.1 : 2.6
  const labelDx = d.labelDx ?? 0
  const labelDy = d.labelDy ?? 0
  const present = d.present ?? false

  return (
    <>
      <BaseEdge
        path={path}
        style={{
          ...style,
          opacity: dim ? 0.12 : strong ? 0.95 : 0.6,
          filter: active ? `drop-shadow(0 0 6px ${color}80)` : undefined,
        }}
        markerEnd={markerEnd}
      />
      {!dim && (
        <path
          d={path}
          pathLength={130}
          fill="none"
          stroke={color}
          strokeLinecap="round"
          strokeWidth={active ? 2.6 : 1.6}
          strokeDasharray="12 118"
          className="kn-flow-dash"
          style={{ opacity: strong ? 0.9 : 0.3, animationDuration: dashDur }}
        />
      )}
      <EdgeLabelRenderer>
        {dotCount > 0 &&
          Array.from({ length: dotCount }).map((_, i) => (
            <span
              key={i}
              className="kn-dot"
              style={{
                offsetPath: `path("${path}")`,
                animationDuration: `${dotDur}s`,
                animationDelay: `${-(i / dotCount) * dotDur}s`,
                width: active ? 7 : 5,
                height: active ? 7 : 5,
                background: color,
                boxShadow: `0 0 8px ${color}`,
              }}
            />
          ))}
        {label ? (
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX + labelDx}px, ${labelY + labelDy}px)`,
              pointerEvents: 'none',
            }}
            className="nodrag nopan"
          >
            <span
              style={{
                background: active ? `${color}24` : 'rgba(10,15,24,.88)',
                border: `1px solid ${active ? color : `${color}3d`}`,
                borderRadius: 999,
                padding: present ? '3px 9px' : '2px 7px',
                fontSize: active ? (present ? 15 : 12.5) : present ? 12.5 : 11,
                fontWeight: active ? 800 : 600,
                color: active ? '#ffffff' : strong ? '#dbe4f0' : '#a7b3c6',
                boxShadow: active ? `0 0 14px ${color}66` : undefined,
                whiteSpace: 'nowrap',
                transition: 'all .25s ease',
              }}
            >
              {label as string}
            </span>
          </div>
        ) : null}
      </EdgeLabelRenderer>
    </>
  )
}

const edgeTypes = { flow: FlowEdge }

/** 重置布局 / 退出推演后触发一次 fitView（需要在 ReactFlow 上下文内调用） */
function FitViewOnSignal({ signal }: { signal: number }) {
  const { fitView } = useReactFlow()
  useEffect(() => {
    if (signal <= 0) return
    const t = window.setTimeout(() => fitView({ padding: 0.18, duration: 500 }), 30)
    return () => window.clearTimeout(t)
  }, [signal, fitView])
  return null
}

/* ---------- 大字幕：↑/↓ 关键字着色（红涨绿跌） ---------- */

function NoteText({ text }: { text: string }) {
  const parts = text.split(/([↑↓])/g)
  return (
    <>
      {parts.map((p, i) =>
        p === '↑' ? (
          <b key={i} style={{ color: UP }}>
            ↑
          </b>
        ) : p === '↓' ? (
          <b key={i} style={{ color: DOWN }}>
            ↓
          </b>
        ) : (
          p
        ),
      )}
    </>
  )
}

/* ---------- 时间线 ---------- */

type Timeline = {
  mode: 'story' | 'scenario' | null
  scenarioId: string | null
  index: number
  playing: boolean
}

const IDLE: Timeline = { mode: null, scenarioId: null, index: 0, playing: false }

interface ResolvedStep {
  nodeId: string
  fromId: string | null
  edgeIndex: number | null
  effect: 'up' | 'down' | null
  note: string
}

/* ---------- 主组件 ---------- */

export interface SimulationStageProps {
  nodes: KnowledgeNode[]
  edges: KnowledgeEdge[]
  storyline?: KnowledgeStorylineStep[]
  scenarios?: KnowledgeScenario[]
  selected?: string | null
  onSelect?: (node: KnowledgeNode | null) => void
  /** 演示模式：由页面层把宿主容器切到全屏，舞台内部只负责瘦身界面与放大字号 */
  present?: boolean
  onTogglePresent?: () => void
}

export function SimulationStage(props: SimulationStageProps) {
  /* useReactFlow 要求在 Provider 内调用：外壳只负责包一层，真正的舞台在 StageInner */
  return (
    <ReactFlowProvider>
      <StageInner {...props} />
    </ReactFlowProvider>
  )
}

function StageInner({
  nodes,
  edges,
  storyline,
  scenarios,
  selected,
  onSelect,
  present = false,
  onTogglePresent,
}: SimulationStageProps) {
  const selectedId = selected ?? null
  const { fitView } = useReactFlow()

  const { positions, vertical } = useMemo(() => computeLayeredLayout(nodes, edges), [nodes, edges])
  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])
  const [fitAll, bumpFitAll] = useState(0)

  const [tl, setTl] = useState<Timeline>(IDLE)
  const [flowNodes, setFlowNodes] = useState<Node<StageNodeData>[]>([])

  /* 边索引：key = "source->target" */
  const edgeIndexByKey = useMemo(() => {
    const m = new Map<string, number>()
    edges.forEach((e, i) => m.set(`${e.source}->${e.target}`, i))
    return m
  }, [edges])

  /* 当前播放序列解析成统一步骤 */
  const steps = useMemo<ResolvedStep[]>(() => {
    if (tl.mode === 'story' && storyline?.length) {
      return storyline.map((s, i) => {
        const fromId = i > 0 ? storyline[i - 1].node : null
        const ei = fromId ? (edgeIndexByKey.get(`${fromId}->${s.node}`) ?? null) : null
        const edge = ei != null ? edges[ei] : null
        return {
          nodeId: s.node,
          fromId,
          edgeIndex: ei,
          effect: edge ? edgeTargetEffect(edge) : null,
          note: s.text,
        }
      })
    }
    if (tl.mode === 'scenario') {
      const sc = scenarios?.find((s) => s.id === tl.scenarioId)
      if (!sc?.chain.length) return []
      return sc.chain.map((step: (typeof sc.chain)[number], i) => {
        const fromId = step.via ?? (i > 0 ? sc.chain[i - 1].node : null)
        const ei = fromId ? (edgeIndexByKey.get(`${fromId}->${step.node}`) ?? null) : null
        const edge = ei != null ? edges[ei] : null
        const eff = step.effect ?? (edge ? edgeTargetEffect(edge) : null)
        const fallback =
          nodeById.get(step.node)?.label ?? step.node
        return {
          nodeId: step.node,
          fromId,
          edgeIndex: ei,
          effect: eff,
          note: step.note ?? (edge ? edge.label : fallback),
        }
      })
    }
    return []
  }, [tl.mode, tl.scenarioId, storyline, scenarios, edges, edgeIndexByKey, nodeById])

  /* ---------- 状态推导 ---------- */

  /** 自由态：选中节点的 1 跳邻域 */
  const neighborIds = useMemo(() => {
    if (!selectedId || tl.mode) return null
    const set = new Set<string>([selectedId])
    for (const e of edges) {
      if (e.source === selectedId) set.add(e.target)
      else if (e.target === selectedId) set.add(e.source)
    }
    return set
  }, [selectedId, edges, tl.mode])

  const nodeFx = useMemo(() => {
    const map = new Map<string, { state: NodeState; effect: 'up' | 'down' | null }>()
    if (!tl.mode) return map
    steps.forEach((s, i) => {
      if (i < tl.index) {
        const prev = map.get(s.nodeId)
        map.set(s.nodeId, { state: 'visited', effect: s.effect ?? prev?.effect ?? null })
      }
    })
    const cur = steps[tl.index]
    if (cur) map.set(cur.nodeId, { state: 'active', effect: cur.effect })
    return map
  }, [tl.mode, tl.index, steps])

  const edgeFx = useMemo(() => {
    const map = new Map<number, EdgeVisualState>()
    if (!tl.mode) return map
    steps.forEach((s, i) => {
      if (s.edgeIndex != null && i < tl.index) map.set(s.edgeIndex, 'passed')
    })
    const cur = steps[tl.index]
    if (cur?.edgeIndex != null) map.set(cur.edgeIndex, 'active')
    return map
  }, [tl.mode, tl.index, steps])

  /* ---------- 节点表（保留拖拽位置） ---------- */

  const baseNodes = useMemo<Node<StageNodeData>[]>(() => {
    return nodes.map((n) => {
      const meta = nodeTypeMeta(n.type)
      const fx = nodeFx.get(n.id)
      const state: NodeState = fx
        ? fx.state
        : tl.mode
          ? 'dim'
          : neighborIds && !neighborIds.has(n.id)
            ? 'dim'
            : 'idle'
      return {
        id: n.id,
        type: 'stage',
        position: positions.get(n.id) ?? { x: 0, y: 0 },
        data: {
          label: n.label,
          typeLabel: meta.label,
          color: nodeColorOf(n.type),
          nodeType: n.type,
          hasIn: edges.some((e) => e.target === n.id),
          hasOut: edges.some((e) => e.source === n.id),
          vertical,
          state,
          effect: fx?.effect ?? null,
          present,
        },
        draggable: true,
        selectable: !tl.mode,
      }
    })
  }, [nodes, edges, positions, vertical, nodeFx, tl.mode, neighborIds, present])

  useEffect(() => {
    setFlowNodes((prev) =>
      baseNodes.map((b) => {
        const old = prev.find((p) => p.id === b.id)
        return { ...b, position: old?.position ?? b.position, selected: b.id === selectedId }
      }),
    )
  }, [baseNodes, selectedId])

  const onNodesChange = useCallback(
    (changes: Parameters<typeof applyNodeChanges<StageNodeData>>[0]) =>
      setFlowNodes((ns) => applyNodeChanges(changes, ns)),
    [],
  )

  /* ---------- 边表 ---------- */

  const reactEdges = useMemo<Edge[]>(() => {
    return edges.map((e, i) => {
      const srcType = nodeById.get(e.source)?.type
      let st: EdgeVisualState
      if (tl.mode) st = edgeFx.get(i) ?? 'dim'
      else if (selectedId)
        st = e.source === selectedId || e.target === selectedId ? 'selected' : 'dim'
      else st = 'idle'
      const color = e.kind ? EDGE_KIND[e.kind] : srcType ? nodeColorOf(srcType) : EDGE_KIND.link
      return {
        id: `e${i}`,
        source: e.source,
        target: e.target,
        label: e.label,
        type: 'flow',
        style: {
          stroke: color,
          strokeWidth: st === 'active' ? 2.6 : st === 'idle' && e.kind === 'link' ? 1.3 : 1.7,
        },
        data: {
          color,
          state: st,
          labelDx: e.lx ?? 0,
          labelDy: e.ly ?? 0,
          present,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: st === 'dim' ? `${color}40` : color,
          width: 13,
          height: 13,
        },
      }
    })
  }, [edges, nodeById, tl.mode, edgeFx, selectedId, present])

  /* ---------- 播放控制 ---------- */

  const startStory = useCallback(
    (at = 0, autoplay = true) => {
      if (!storyline?.length) return
      onSelect?.(null)
      setTl({
        mode: 'story',
        scenarioId: null,
        index: Math.max(0, Math.min(at, storyline.length - 1)),
        playing: autoplay,
      })
    },
    [storyline, onSelect],
  )

  const startScenario = useCallback(
    (id: string) => {
      const sc = scenarios?.find((s) => s.id === id)
      if (!sc?.chain.length) return
      onSelect?.(null)
      setTl({ mode: 'scenario', scenarioId: id, index: 0, playing: true })
    },
    [scenarios, onSelect],
  )

  const exitPlayback = useCallback(() => {
    setTl(IDLE)
    bumpFitAll((s) => s + 1)
  }, [bumpFitAll])

  /* steps.length 走 ref 传进稳定闭包，避免 setStep 随 steps 重建 */
  const stepsLenRef = useRef(0)
  stepsLenRef.current = steps.length
  const setStep = useCallback((i: number, keepPlaying = false) => {
    setTl((t) => ({
      ...t,
      index: Math.max(0, Math.min(i, Math.max(0, stepsLenRef.current - 1))),
      playing: keepPlaying ? t.playing : false,
    }))
  }, [])

  /* 自动推进 */
  useEffect(() => {
    if (!tl.mode || !tl.playing || steps.length === 0) return
    if (tl.index >= steps.length - 1) {
      setTl((t) => ({ ...t, playing: false }))
      return
    }
    const dur = tl.mode === 'story' ? 4200 : tl.index === 0 ? 4400 : 3600
    const t = window.setTimeout(() => setTl((s) => ({ ...s, index: s.index + 1 })), dur)
    return () => window.clearTimeout(t)
  }, [tl.mode, tl.playing, tl.index, tl.scenarioId, steps.length])

  /* 镜头跟随：主线单节点特写；推演跟随已激活节点集合 */
  useEffect(() => {
    if (!tl.mode || steps.length === 0) return
    const ids =
      tl.mode === 'story'
        ? [steps[tl.index]?.nodeId]
        : [...new Set(steps.slice(0, tl.index + 1).map((s) => s.nodeId))]
    const valid = ids.filter((x): x is string => Boolean(x))
    if (valid.length === 0) return
    const t = window.setTimeout(() => {
      fitView({
        nodes: valid.map((id) => ({ id })),
        padding: tl.mode === 'story' ? 0.6 : present ? 0.32 : 0.24,
        duration: 720,
        minZoom: 0.85,
        maxZoom: tl.mode === 'story' ? 1.5 : 1.15,
      })
    }, 80)
    return () => window.clearTimeout(t)
  }, [tl.mode, tl.index, tl.scenarioId, steps, present, fitView])

  /* ---------- 交互 ---------- */

  const onNodeClick = useCallback(
    (_: unknown, node: Node) => {
      const found = nodes.find((n) => n.id === node.id)
      if (!found) return
      if (tl.mode) {
        // 播放中点节点 = 跳到该节点对应的步骤并暂停
        const idx = steps.findIndex((s) => s.nodeId === node.id)
        if (idx >= 0) setTl((t) => ({ ...t, index: idx, playing: false }))
        return
      }
      onSelect?.(found)
    },
    [nodes, tl.mode, steps, onSelect],
  )

  const onEdgeClick = useCallback(
    (_: unknown, edge: Edge) => {
      if (tl.mode) return
      const found = nodes.find((n) => n.id === edge.source)
      if (found && onSelect) onSelect(found)
    },
    [nodes, onSelect, tl.mode],
  )

  const onResetLayout = useCallback(() => {
    setFlowNodes((prev) =>
      prev.map((n) => ({ ...n, position: positions.get(n.id) ?? n.position })),
    )
    bumpFitAll((s) => s + 1)
  }, [positions, bumpFitAll])

  /* ---------- 渲染 ---------- */

  const caption = tl.mode ? (steps[tl.index]?.note ?? null) : null
  const modePill =
    tl.mode === 'story'
      ? '主线讲解'
      : tl.mode === 'scenario'
        ? (scenarios?.find((s) => s.id === tl.scenarioId)?.label ?? '情景推演')
        : null

  const chipBase =
    'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-semibold transition-all duration-150 ease-terminal cursor-pointer'

  const legend = useMemo(() => {
    const counts = new Map<KnowledgeNode['type'], number>()
    for (const n of nodes) counts.set(n.type, (counts.get(n.type) ?? 0) + 1)
    return NODE_TYPES.filter((m) => counts.has(m.key)).map((m) => ({
      meta: m,
      count: counts.get(m.key)!,
    }))
  }, [nodes])

  return (
    <section
      className={`kn-stage relative flex flex-col overflow-hidden rounded-xl border ${
        present ? 'h-full' : ''
      }`}
      style={{ background: STAGE_BG, borderColor: INK.border }}
      aria-label="知识图谱动态推演舞台"
    >
      {/* ---------- 控制台（演示模式下隐藏，改用画布内浮动条） ---------- */}
      {!present && (
        <div className="flex flex-col gap-1.5 px-3 pb-1 pt-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => (tl.mode === 'story' ? exitPlayback() : startStory(0, true))}
              disabled={!storyline?.length}
              className={`${chipBase} ${
                tl.mode === 'story'
                  ? 'border-transparent bg-[#5fa5ff] text-[#06101f]'
                  : 'border-[rgba(95,165,255,.45)] text-[#9cc5ff] hover:border-[#5fa5ff] hover:text-[#cfe4ff]'
              } disabled:cursor-not-allowed disabled:opacity-40`}
              style={{ fontSize: 12.5 }}
            >
              <svg
                className="h-3 w-3"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M8 5v14l11-7z" />
              </svg>
              播放主线
            </button>
            {(scenarios ?? []).map((sc) => {
              const on = tl.mode === 'scenario' && tl.scenarioId === sc.id
              return (
                <button
                  key={sc.id}
                  type="button"
                  title={sc.desc}
                  onClick={() => (on ? exitPlayback() : startScenario(sc.id))}
                  className={`${chipBase} ${
                    on
                      ? 'border-transparent bg-[#ff5d5d] text-white'
                      : 'border-[rgba(255,93,93,.35)] text-[#ffb3b3] hover:border-[#ff5d5d] hover:text-white'
                  }`}
                  style={{ fontSize: 12.5 }}
                >
                  {sc.label}
                </button>
              )
            })}
            <span className="flex-1" />
            <button
              type="button"
              onClick={onResetLayout}
              className={`${chipBase} border-[rgba(148,163,184,.25)] text-[#8d9bb0] hover:border-[rgba(148,163,184,.5)] hover:text-[#e8eef7]`}
              style={{ fontSize: 12 }}
            >
              <svg
                className="h-3 w-3"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                <path d="M3 3v5h5" />
              </svg>
              重置布局
            </button>
            {onTogglePresent && (
              <button
                type="button"
                onClick={onTogglePresent}
                className={`${chipBase} border-[rgba(251,191,36,.4)] text-[#fbd38d] hover:border-[#fbbf24] hover:text-[#fff]`}
                style={{ fontSize: 12 }}
                title="全屏沉浸舞台，适合录制视频（Esc 退出）"
              >
                <svg className="h-3 w-3" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M4 4h6v2H6v4H4V4zm10 0h6v6h-2V6h-4V4zM4 14h2v4h4v2H4v-6zm14 0h2v6h-6v-2h4v-4z" />
                </svg>
                演示模式
              </button>
            )}
          </div>
          {/* 一句话看懂：点击跳到主线对应步骤 */}
          {storyline && storyline.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
              <span
                className="mr-1 shrink-0 font-mono uppercase tracking-widest"
                style={{ color: INK.text3, fontSize: 10 }}
              >
                一句话看懂
              </span>
              {storyline.map((step, i) => {
                const node = nodeById.get(step.node)
                if (!node) return null
                const activeStep = tl.mode === 'story' && tl.index === i
                return (
                  <span key={`${step.node}-${i}`} className="inline-flex items-center gap-1">
                    {i > 0 && (
                      <span style={{ color: 'rgba(141,155,176,.6)', fontSize: 10 }} aria-hidden="true">
                        →
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => startStory(i, false)}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 transition-colors duration-150 ease-terminal ${
                        activeStep
                          ? 'border-[#5fa5ff] bg-[rgba(95,165,255,.15)] font-semibold text-[#cfe4ff]'
                          : 'border-[rgba(148,163,184,.22)] text-[#9fb0c6] hover:border-[rgba(148,163,184,.5)] hover:text-[#e8eef7]'
                      }`}
                      style={{ fontSize: 11 }}
                    >
                      <span className="num opacity-60">{i + 1}</span>
                      {step.text}
                    </button>
                  </span>
                )
              })}
            </div>
          )}
        </div>
      )}

      {!present && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pb-2 text-[10px] sm:text-[11px]" style={{ color: INK.text3 }}>
          <span className="font-semibold" style={{ color: INK.text2 }}>连线含义</span>
          <span className="inline-flex items-center gap-1"><i className="h-0.5 w-4 rounded" style={{ background: EDGE_KIND.push }} />推动 / 强化</span>
          <span className="inline-flex items-center gap-1"><i className="h-0.5 w-4 rounded" style={{ background: EDGE_KIND.drag }} />压制 / 反向影响</span>
          <span className="inline-flex items-center gap-1"><i className="h-0.5 w-4 rounded" style={{ background: EDGE_KIND.link }} />传导 / 关联</span>
          <span className="basis-full sm:basis-auto">颜色表示关系类型，具体方向以连线文字为准</span>
        </div>
      )}

      {/* ---------- 画布 ---------- */}
      <div
        className={`relative w-full ${
          present ? 'flex-1' : 'h-[380px] sm:h-[520px] lg:h-[660px] xl:h-[780px]'
        }`}
      >
        <ReactFlow
          nodes={flowNodes}
          edges={reactEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onNodeClick={onNodeClick}
          onEdgeClick={onEdgeClick}
          onPaneClick={() => {
            if (!tl.mode) onSelect?.(null)
          }}
          fitView
          fitViewOptions={{ padding: 0.18 }}
          minZoom={0.2}
          maxZoom={1.8}
          nodesConnectable={false}
          nodesDraggable
          nodesFocusable
          edgesFocusable={false}
          selectionKeyCode={null}
          proOptions={{ hideAttribution: true }}
          zoomOnScroll={false}
          zoomActivationKeyCode="Control"
          panOnScroll={false}
          preventScrolling={false}
        >
          <Background color="#1c2636" gap={26} size={1.2} />
          {!present && <Controls showInteractive={false} />}
          {!present && (
            <MiniMap
              className="hidden md:block"
              style={{ width: 150, height: 100 }}
              pannable
              zoomable
              nodeColor={(n) => nodeColorOf((n.data as StageNodeData).nodeType)}
              nodeStrokeWidth={2}
            />
          )}
          <FitViewOnSignal signal={fitAll} />
        </ReactFlow>

        {/* 类型图例（画布左上，演示模式隐藏） */}
        {!present && (
          <div
            className="pointer-events-none absolute left-3 top-3 z-10 hidden flex-col gap-1 rounded-lg border px-2.5 py-2 md:flex"
            style={{ background: INK.panel, borderColor: INK.border, backdropFilter: 'blur(8px)' }}
          >
            {legend.map(({ meta, count }) => (
              <span
                key={meta.key}
                className="inline-flex items-center gap-1.5"
                style={{ fontSize: 10.5, color: INK.text3 }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ background: nodeColorOf(meta.key) }}
                  aria-hidden="true"
                />
                {meta.label}
                <span className="num opacity-60">{count}</span>
              </span>
            ))}
          </div>
        )}

        {/* 演示模式浮动控制条（顶部居中） */}
        {present && (
          <div className="absolute inset-x-0 top-3 z-10 flex justify-center px-3">
            <div
              className="flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2"
              style={{ background: INK.panel, borderColor: INK.border, backdropFilter: 'blur(10px)' }}
            >
              <button
                type="button"
                onClick={() => (tl.mode === 'story' ? exitPlayback() : startStory(0, true))}
                disabled={!storyline?.length}
                className={`${chipBase} ${
                  tl.mode === 'story'
                    ? 'border-transparent bg-[#5fa5ff] text-[#06101f]'
                    : 'border-[rgba(95,165,255,.45)] text-[#9cc5ff] hover:border-[#5fa5ff] hover:text-[#cfe4ff]'
                } disabled:cursor-not-allowed disabled:opacity-40`}
                style={{ fontSize: 14, padding: '6px 12px' }}
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M8 5v14l11-7z" />
                </svg>
                主线
              </button>
              {(scenarios ?? []).map((sc) => {
                const on = tl.mode === 'scenario' && tl.scenarioId === sc.id
                return (
                  <button
                    key={sc.id}
                    type="button"
                    title={sc.desc}
                    onClick={() => (on ? exitPlayback() : startScenario(sc.id))}
                    className={`${chipBase} ${
                      on
                        ? 'border-transparent bg-[#ff5d5d] text-white'
                        : 'border-[rgba(255,93,93,.35)] text-[#ffb3b3] hover:border-[#ff5d5d] hover:text-white'
                    }`}
                    style={{ fontSize: 14, padding: '6px 12px' }}
                  >
                    {sc.label}
                  </button>
                )
              })}
            </div>
          </div>
        )}
        {present && onTogglePresent && (
          <button
            type="button"
            onClick={onTogglePresent}
            className="absolute right-3 top-3 z-10 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 font-semibold transition-colors duration-150"
            style={{
              background: INK.panel,
              borderColor: INK.border,
              color: INK.text2,
              backdropFilter: 'blur(10px)',
              fontSize: 13,
            }}
            title="退出演示模式（Esc）"
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
            退出演示
          </button>
        )}

        {/* ---------- 大字幕条 ---------- */}
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-3">
          <div
            className="pointer-events-auto flex w-full max-w-[980px] items-center gap-3 rounded-xl border px-3.5"
            style={{
              background: 'rgba(8,12,20,.84)',
              borderColor: INK.border,
              backdropFilter: 'blur(10px)',
              paddingTop: present ? 12 : 9,
              paddingBottom: present ? 12 : 9,
            }}
          >
            {caption ? (
              <>
                <span
                  className="shrink-0 rounded border px-1.5 py-0.5 font-mono font-semibold"
                  style={{
                    borderColor: tl.mode === 'scenario' ? 'rgba(255,93,93,.5)' : 'rgba(95,165,255,.5)',
                    color: tl.mode === 'scenario' ? '#ffb3b3' : '#9cc5ff',
                    fontSize: present ? 12 : 10,
                  }}
                >
                  {modePill}
                </span>
                <span className="flex shrink-0 items-center gap-1" aria-hidden="true">
                  {steps.map((_, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setStep(i)}
                      className="rounded-full transition-all duration-150"
                      style={{
                        width: i === tl.index ? 7 : 5,
                        height: i === tl.index ? 7 : 5,
                        background:
                          i === tl.index
                            ? '#5fa5ff'
                            : i < tl.index
                              ? 'rgba(95,165,255,.45)'
                              : 'rgba(148,163,184,.25)',
                      }}
                      title={`第 ${i + 1} 步`}
                    />
                  ))}
                </span>
                <p
                  className={`min-w-0 flex-1 font-semibold leading-snug ${present ? 'kn-caption-big' : ''}`}
                  style={{ color: INK.text, fontSize: present ? 23 : 15 }}
                >
                  <NoteText text={caption} />
                </p>
                <span className="flex shrink-0 items-center gap-1">
                  <IconBtn
                    label="上一步"
                    disabled={tl.index <= 0}
                    onClick={() => setStep(tl.index - 1)}
                    present={present}
                  >
                    <path d="M6 6v12M18 6l-8 6 8 6z" fill="currentColor" stroke="none" />
                  </IconBtn>
                  <IconBtn
                    label={tl.playing ? '暂停' : tl.index >= steps.length - 1 ? '重播' : '播放'}
                    onClick={() => {
                      if (tl.index >= steps.length - 1 && !tl.playing) {
                        setTl((t) => ({ ...t, index: 0, playing: true }))
                      } else {
                        setTl((t) => ({ ...t, playing: !t.playing }))
                      }
                    }}
                    present={present}
                  >
                    {tl.playing ? (
                      <path d="M8 5v14M16 5v14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
                    ) : (
                      <path d="M8 5v14l11-7z" fill="currentColor" stroke="none" />
                    )}
                  </IconBtn>
                  <IconBtn
                    label="下一步"
                    disabled={tl.index >= steps.length - 1}
                    onClick={() => setStep(tl.index + 1)}
                    present={present}
                  >
                    <path d="M18 6v12M6 6l8 6-8 6z" fill="currentColor" stroke="none" />
                  </IconBtn>
                  <IconBtn label="退出推演" onClick={exitPlayback} present={present}>
                    <path
                      d="M6 6l12 12M18 6L6 18"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  </IconBtn>
                </span>
              </>
            ) : (
              <p
                className="w-full text-center"
                style={{ color: INK.text3, fontSize: present ? 16 : 12.5 }}
              >
                点击情景预设，看冲击沿因果链逐跳传导 · 或播放主线听一遍大白话讲解
              </p>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}

/* 字幕条图标按钮 */
function IconBtn({
  label,
  onClick,
  disabled,
  present,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  present: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="inline-flex items-center justify-center rounded-md border transition-colors duration-150 ease-terminal disabled:cursor-not-allowed disabled:opacity-30"
      style={{
        width: present ? 34 : 26,
        height: present ? 34 : 26,
        borderColor: 'rgba(148,163,184,.22)',
        color: '#b9c5d6',
        background: 'transparent',
      }}
    >
      <svg
        style={{ width: present ? 16 : 12, height: present ? 16 : 12 }}
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        {children}
      </svg>
    </button>
  )
}
