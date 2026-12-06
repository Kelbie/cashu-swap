import { useRef, useEffect } from 'react'
import { formatDuration } from '../lib/format'
import type { LogLine } from '../lib/scan'

interface Props {
  logs: LogLine[]
}

const tone: Record<LogLine['level'], string> = {
  info: 'text-text-2',
  pass: 'text-pass',
  warn: 'text-warn',
  fail: 'text-fail',
}

/** What the scan did, a line per step. It follows the newest line unless you've scrolled up to
 *  read. Lines name mints, keysets and counts only. */
export function ProgressLog({ logs }: Props) {
  const containerRef = useRef<HTMLOListElement>(null)
  const follow = useRef(true)

  useEffect(() => {
    const el = containerRef.current
    if (el && follow.current) el.scrollTop = el.scrollHeight
  }, [logs.length])

  if (logs.length === 0) return null

  return (
    <ol
      ref={containerRef}
      onScroll={(e) => {
        const el = e.currentTarget
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
      }}
      className="m-0 max-h-64 list-none overflow-y-auto rounded-[10px] border bg-card px-3.5 py-3 font-mono text-[12px] leading-[1.6]"
    >
      {logs.map((log, i) => (
        <li key={i} className="flex gap-3">
          <span className="flex-none text-muted-foreground tabular-nums select-none">{formatDuration(log.at / 1000)}</span>
          <span className={`min-w-0 wrap-anywhere ${tone[log.level]}`}>{log.text}</span>
        </li>
      ))}
    </ol>
  )
}
