import { useEffect, useMemo, useState } from 'react'
import { t, type Lang } from '../../i18n'

interface SyncRow {
  sync_type: string
  status: string
  records_count: number | null
  finished_at: string | null
}

interface StatusPayload {
  sync: SyncRow[]
}

function relativeTime(iso: string, lang: Lang): string {
  const then = new Date(iso).getTime()
  if (!Number.isFinite(then)) return '--'
  const minutes = Math.round((Date.now() - then) / 60_000)
  if (minutes < 1) return t(lang, 'freshness.justNow')
  if (minutes < 60) return t(lang, 'freshness.minutesAgo', { n: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t(lang, 'freshness.hoursAgo', { n: hours })
  return t(lang, 'freshness.daysAgo', { n: Math.floor(hours / 24) })
}

function absoluteTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '--'
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes(),
  ).padStart(2, '0')}`
}

type Health = 'ok' | 'warn' | 'down' | 'unknown'

const HEALTH_DOT: Record<Health, string> = {
  ok: 'bg-up',
  warn: 'bg-warn',
  down: 'bg-down',
  unknown: 'bg-ink-3',
}

const HEALTH_TEXT: Record<Health, string> = {
  ok: 'text-ink-2',
  warn: 'text-warn',
  down: 'text-down',
  unknown: 'text-ink-3',
}

const SOURCES = 'FRED · Yahoo Finance · gold-api'

/**
 * 最近一次「应当已经跑完」的定时同步时刻（UTC 毫秒）。
 * 同步计划是 GitHub Actions cron `30 23 * * 1-5`（周一至周五 23:30 UTC），
 * 给 1 小时宽限（任务本身约几分钟跑完）。不能再用固定 48h 阈值：
 * 周五 23:30 → 周一 23:30 之间天然隔 72h，周末/周一早会每周固定误报黄灯。
 */
function lastScheduledSyncUtc(nowMs: number): number {
  const GRACE_MS = 60 * 60 * 1000
  const cutoff = nowMs - GRACE_MS
  for (let back = 0; back < 8; back++) {
    const base = new Date(cutoff)
    const d = new Date(
      Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() - back, 23, 30, 0),
    )
    const dow = d.getUTCDay()
    if (dow === 0 || dow === 6) continue // 周末不跑
    if (d.getTime() <= cutoff) return d.getTime()
  }
  return nowMs - 96 * 3600 * 1000
}

/**
 * 顶栏数据新鲜度指示。
 * 读取 /api/v1/status.json 的真实同步完成时间 —— 取代原先显示当前时钟的错误实现。
 */
export function DataFreshness({ lang = 'zh' }: { lang?: Lang }) {
  const [rows, setRows] = useState<SyncRow[]>([])
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let alive = true
    fetch('/api/v1/status.json')
      .then((r) => r.json())
      .then((j: { success?: boolean; data?: StatusPayload }) => {
        if (!alive) return
        if (j?.success && Array.isArray(j.data?.sync)) setRows(j.data!.sync)
        else setFailed(true)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [])

  const latest = useMemo(() => {
    const withTime = rows.filter((r) => r.finished_at)
    if (!withTime.length) return null
    return withTime.reduce((a, b) =>
      String(b.finished_at) > String(a.finished_at) ? b : a,
    )
  }, [rows])

  const health: Health = useMemo(() => {
    if (failed || !latest) return 'unknown'
    if (latest.status === 'failed') return 'down'
    if (latest.status !== 'success') return 'warn'
    const finished = new Date(String(latest.finished_at)).getTime()
    if (!Number.isFinite(finished)) return 'unknown'
    // 落后于「最近一次应完成的定时同步」才告警：漏跑一次（如周一失败）即触发，
    // 周末未跑不会误报
    return finished < lastScheduledSyncUtc(Date.now()) ? 'warn' : 'ok'
  }, [failed, latest])

  const label = failed
    ? t(lang, 'freshness.unknown')
    : latest?.finished_at
      ? t(lang, 'freshness.synced', { t: relativeTime(String(latest.finished_at), lang) })
      : t(lang, 'freshness.noRecords')

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onBlur={() => window.setTimeout(() => setOpen(false), 120)}
        className={`inline-flex h-8 items-center gap-2 rounded-md border border-line px-2 text-2xs transition-colors duration-1 ease-terminal hover:border-line-strong hover:bg-surface-2 ${HEALTH_TEXT[health]}`}
        aria-label={t(lang, 'freshness.aria', { label })}
        aria-expanded={open}
      >
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${HEALTH_DOT[health]}`} />
        <span className="num whitespace-nowrap">{label}</span>
      </button>

      {open && (
        <div
          role="tooltip"
          className="absolute right-0 top-[calc(100%+6px)] z-tooltip w-64 rounded-md border border-line bg-surface-3 p-2.5 text-2xs shadow-lg"
        >
          <div className="mb-1.5 flex items-center justify-between text-ink-3">
            <span>{t(lang, 'freshness.sources')}</span>
            <span className="num">{SOURCES}</span>
          </div>
          <div className="mb-1.5 border-t border-line pt-1.5 text-ink-3">
            {t(lang, 'freshness.recent')}
          </div>
          {rows.length === 0 && <div className="text-ink-3">{t(lang, 'freshness.empty')}</div>}
          <ul className="space-y-1">
            {rows.slice(0, 5).map((r, i) => (
              <li key={i} className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-ink-2">{r.sync_type}</span>
                <span
                  className={`num shrink-0 ${
                    r.status === 'success'
                      ? 'text-up'
                      : r.status === 'failed'
                        ? 'text-down'
                        : 'text-warn'
                  }`}
                >
                  {r.status}
                </span>
                <span className="num shrink-0 text-ink-3">
                  {r.finished_at ? absoluteTime(String(r.finished_at)).slice(5) : '--'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
