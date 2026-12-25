import type { KnowledgeTopic } from '../../components/knowledge/graph'
import stockMarket from './stock-market.json'
import stockDividend from './stock-dividend.json'
import moneyCreation from './money-creation.json'
import rateHike from './rate-hike.json'
import rateCut from './rate-cut.json'
import inflation from './inflation.json'
import deflation from './deflation.json'
import stagflation from './stagflation.json'
import interestRate from './interest-rate.json'
import liquidity from './liquidity.json'
import credit from './credit.json'
import regime from './regime.json'
import gold from './gold.json'
import recession from './recession.json'
import crossAsset from './cross-asset.json'

export interface KnowledgeTopicEntry {
  slug: string
  title: string
  subtitle: string
  intro: string
  counts: { nodes: number; edges: number }
  data: KnowledgeTopic
}

const RAW: { slug: string; data: KnowledgeTopic }[] = [
  { slug: 'stock-market', data: stockMarket as KnowledgeTopic },
  { slug: 'stock-dividend', data: stockDividend as KnowledgeTopic },
  { slug: 'money-creation', data: moneyCreation as KnowledgeTopic },
  { slug: 'rate-hike', data: rateHike as KnowledgeTopic },
  { slug: 'rate-cut', data: rateCut as KnowledgeTopic },
  { slug: 'inflation', data: inflation as KnowledgeTopic },
  { slug: 'deflation', data: deflation as KnowledgeTopic },
  { slug: 'stagflation', data: stagflation as KnowledgeTopic },
  { slug: 'interest-rate', data: interestRate as KnowledgeTopic },
  { slug: 'liquidity', data: liquidity as KnowledgeTopic },
  { slug: 'credit', data: credit as KnowledgeTopic },
  { slug: 'regime', data: regime as KnowledgeTopic },
  { slug: 'gold', data: gold as KnowledgeTopic },
  { slug: 'recession', data: recession as KnowledgeTopic },
  { slug: 'cross-asset', data: crossAsset as KnowledgeTopic },
]

export const KNOWLEDGE_TOPICS: KnowledgeTopicEntry[] = RAW.map(({ slug, data }) => ({
  slug,
  title: data.title,
  subtitle: data.subtitle,
  intro: data.intro,
  counts: { nodes: data.nodes.length, edges: data.edges.length },
  data,
}))

/** 各页底部「查看全部 N 个主题」的统一文案：按清单自动计数，新增主题不用再逐页改数字 */
export const ALL_TOPICS_LABEL = `查看全部 ${KNOWLEDGE_TOPICS.length} 个主题`

/** 主题页底部的交叉导航（排除自身） */
export function relatedTopics(excludeSlug: string) {
  return KNOWLEDGE_TOPICS.filter((t) => t.slug !== excludeSlug).map((t) => ({
    slug: t.slug,
    title: t.title,
    subtitle: t.subtitle,
  }))
}

export function findTopic(slug: string) {
  return KNOWLEDGE_TOPICS.find((t) => t.slug === slug)
}

/** JSON 已新增但未在 RAW 登记时给出明确构建期报错，而不是 `!` 后面的难懂崩溃 */
export function mustTopic(slug: string): KnowledgeTopicEntry {
  const entry = findTopic(slug)
  if (!entry) {
    throw new Error(`知识主题 "${slug}" 未在 topics.ts 登记（检查 src/content/knowledge/${slug}.json 与 RAW 清单）`)
  }
  return entry
}
