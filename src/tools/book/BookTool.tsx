import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { BookOpen, ChevronLeft, ChevronRight, Download, ExternalLink } from 'lucide-react'
import { START_OVER, type ToolProps } from '@/shell/routes'
import { cn } from '@/lib/utils'
import { ChapterQuiz } from './ChapterQuiz'
import './book.css'

type ChapterMeta = {
  id: string
  kind: 'front' | 'chapter' | 'appendix' | 'back'
  number: string
  title: string
  minutes: number
  hasQuiz?: boolean
}

const chapterCache = new Map<string, string>()

function chapterFromLocation(): string {
  const parts = location.pathname.split('/').filter(Boolean)
  if (parts[0]?.toLowerCase() === 'book' && parts[1]) return parts[1].toLowerCase()
  return 'preface'
}

function chapterLabel(c: ChapterMeta): string {
  if (c.kind === 'chapter') return `Ch. ${c.number} · ${c.title}`
  if (c.kind === 'appendix') return `App. ${c.number} · ${c.title}`
  return c.title
}

export default function BookTool({ active }: ToolProps) {
  const [manifest, setManifest] = useState<ChapterMeta[]>([])
  const [chapterId, setChapterId] = useState<string>(() => chapterFromLocation())
  const [html, setHtml] = useState<string>('')
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  const articleRef = useRef<HTMLElement>(null)

  useEffect(() => {
    let live = true
    fetch('/book/manifest.json')
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json() as Promise<ChapterMeta[]>
      })
      .then((list) => {
        if (!live) return
        setManifest(list)
        if (list.length && !list.some((c) => c.id === chapterId)) {
          setChapterId(list[0]!.id)
        }
      })
      .catch(() => {
        if (live) setError('Could not load the table of contents.')
      })
    return () => {
      live = false
    }
  }, [])

  const openChapter = useCallback(
    (id: string, hash = '', push = true) => {
      setChapterId(id)
      if (push && active) {
        const nextUrl = id === 'preface' ? `/book${hash}` : `/book/${id}${hash}`
        if (location.pathname + location.hash !== nextUrl) {
          history.pushState(null, '', nextUrl)
        }
      }
      if (!hash) window.scrollTo({ top: 0, behavior: 'instant' })
    },
    [active],
  )

  // Keep in sync with browser Back/Forward and header "start over"
  useEffect(() => {
    if (!active) return
    const onPop = () => setChapterId(chapterFromLocation())
    const onReset = (e: Event) => {
      if ((e as CustomEvent).detail === 'book') openChapter('preface', '', true)
    }
    addEventListener('popstate', onPop)
    addEventListener(START_OVER, onReset)
    return () => {
      removeEventListener('popstate', onPop)
      removeEventListener(START_OVER, onReset)
    }
  }, [active, openChapter])

  // Fetch the active chapter HTML
  useEffect(() => {
    let live = true
    const cached = chapterCache.get(chapterId)
    if (cached) {
      setHtml(cached)
      setLoading(false)
      setError(null)
      return
    }
    setLoading(true)
    setError(null)
    fetch(`/book/chapters/${chapterId}.html`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.text()
      })
      .then((text) => {
        chapterCache.set(chapterId, text)
        if (!live) return
        setHtml(text)
        setLoading(false)
      })
      .catch(() => {
        if (!live) return
        setError('Could not load this chapter.')
        setLoading(false)
      })
    return () => {
      live = false
    }
  }, [chapterId])

  // Scroll to hash target once chapter HTML renders
  useEffect(() => {
    if (!active || loading || !location.hash) return
    const target = document.getElementById(location.hash.slice(1))
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [active, loading, html])

  const onArticleClick = (e: MouseEvent<HTMLElement>) => {
    const link = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-book-nav]')
    if (!link || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
    const targetId = link.dataset.bookNav
    if (!targetId) return
    e.preventDefault()
    const url = new URL(link.href, location.origin)
    openChapter(targetId, url.hash, true)
  }

  const index = manifest.findIndex((c) => c.id === chapterId)
  const current = index >= 0 ? manifest[index] : null
  const prev = index > 0 ? manifest[index - 1] : null
  const next = index >= 0 && index < manifest.length - 1 ? manifest[index + 1] : null

  return (
    <main className="mx-auto w-full max-w-[1120px] flex-1 px-4 pt-4 pb-12 sm:px-8">
      {/* Top banner: title + PDF download */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border bg-card px-5 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[12px] font-medium text-muted-foreground">
            <BookOpen className="size-3.5" aria-hidden />
            <span>Mastering Cashu · Chaumian Ecash on Bitcoin</span>
          </div>
          <h1 className="mt-0.5 text-[18px] font-semibold tracking-[-0.015em] text-foreground">
            {current ? chapterLabel(current) : 'Mastering Cashu'}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/mastering-cashu.pdf"
            download="mastering-cashu.pdf"
            className="inline-flex h-9 items-center gap-2 rounded-full bg-foreground px-4 text-[13px] font-semibold text-background transition-opacity duration-100 hover:opacity-88"
          >
            <Download className="size-3.5" aria-hidden />
            Download PDF
          </a>
          <a
            href="/mastering-cashu.pdf"
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-pill-line bg-pill px-3.5 text-[13px] font-medium text-foreground transition-colors hover:bg-pill-hover"
          >
            <ExternalLink className="size-3.5" aria-hidden />
            Open PDF
          </a>
        </div>
      </div>

      {/* Mobile chapter picker */}
      {manifest.length > 0 && (
        <div className="mb-5 lg:hidden">
          <label htmlFor="book-chapter-select" className="sr-only">
            Chapter
          </label>
          <select
            id="book-chapter-select"
            value={chapterId}
            onChange={(e) => openChapter(e.target.value, '', true)}
            className="h-11 w-full rounded-xl border bg-card px-3.5 text-[15px] font-medium text-foreground"
          >
            {manifest.map((c) => (
              <option key={c.id} value={c.id}>
                {chapterLabel(c)} ({c.minutes} min)
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[260px_minmax(0,1fr)]">
        {/* Desktop sticky Table of Contents */}
        <aside aria-label="Chapters" className="hidden lg:block">
          <nav className="sticky top-6 max-h-[calc(100vh-3rem)] overflow-y-auto pr-2">
            <ul className="space-y-0.5 text-[13px]">
              {manifest.map((c) => {
                const isActive = c.id === chapterId
                return (
                  <li key={c.id}>
                    <a
                      href={c.id === 'preface' ? '/book' : `/book/${c.id}`}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
                        e.preventDefault()
                        openChapter(c.id, '', true)
                      }}
                      className={cn(
                        'flex items-baseline justify-between gap-2 rounded-lg px-2.5 py-1.5 transition-colors',
                        isActive
                          ? 'bg-pill font-semibold text-foreground shadow-[inset_0_0_0_1px_var(--pill-line)]'
                          : 'text-muted-foreground hover:bg-card hover:text-foreground',
                      )}
                    >
                      <span className="min-w-0 truncate">
                        {c.number && <span className="mr-1.5 tabular-nums opacity-70">{c.number}.</span>}
                        {c.title}
                      </span>
                      <span className="shrink-0 text-[11px] tabular-nums opacity-60">{c.minutes}m</span>
                    </a>
                  </li>
                )
              })}
            </ul>
          </nav>
        </aside>

        {/* Chapter content */}
        <div className="min-w-0 max-w-[74ch]">
          {error ? (
            <div className="rounded-xl border bg-card p-6 text-sm text-fail">{error}</div>
          ) : loading ? (
            <div className="flex items-center justify-center py-20" role="status" aria-label="Loading chapter">
              <span className="spinner size-5" />
            </div>
          ) : (
            <>
              <article
                ref={articleRef}
                onClick={onArticleClick}
                className="book-prose"
                dangerouslySetInnerHTML={{ __html: html }}
              />
              {current?.hasQuiz && <ChapterQuiz chapterId={chapterId} />}
            </>
          )}

          {/* Prev / Next navigation */}
          {!loading && (prev || next) && (
            <nav aria-label="Chapter navigation" className="mt-10 grid grid-cols-2 gap-3 border-t pt-6">
              {prev ? (
                <a
                  href={prev.id === 'preface' ? '/book' : `/book/${prev.id}`}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
                    e.preventDefault()
                    openChapter(prev.id, '', true)
                  }}
                  className="group flex flex-col items-start rounded-xl border bg-card px-4 py-3 text-left transition-colors hover:bg-pill"
                >
                  <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                    <ChevronLeft className="size-3.5" aria-hidden /> Previous
                  </span>
                  <span className="mt-0.5 line-clamp-1 text-[13.5px] font-semibold text-foreground">{chapterLabel(prev)}</span>
                </a>
              ) : (
                <span />
              )}
              {next ? (
                <a
                  href={`/book/${next.id}`}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
                    e.preventDefault()
                    openChapter(next.id, '', true)
                  }}
                  className="group flex flex-col items-end rounded-xl border bg-card px-4 py-3 text-right transition-colors hover:bg-pill"
                >
                  <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                    Next <ChevronRight className="size-3.5" aria-hidden />
                  </span>
                  <span className="mt-0.5 line-clamp-1 text-[13.5px] font-semibold text-foreground">{chapterLabel(next)}</span>
                </a>
              ) : (
                <span />
              )}
            </nav>
          )}
        </div>
      </div>
    </main>
  )
}
