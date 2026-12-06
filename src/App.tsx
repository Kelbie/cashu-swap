// The suite's shell: one header, four tools. The header names the tool that's open, switches
// between them, and links to the source. Each tool is its own bundle, loaded when it's first
// opened (or a moment after the page settles), and stays mounted once it has been: a seed scan
// keeps running, and a pasted token stays put, while another tab is looked at.

import { Component, lazy, Suspense, useCallback, useEffect, useState, type ComponentType, type MouseEvent, type ReactNode } from 'react'
import { GitHubMark, ShieldCheck, Star } from '@/shell/icons'
import { resolve, START_OVER, tool, TOOLS, type Tool, type ToolId, type ToolProps } from '@/shell/routes'
import { compactCount, useGitHubStars } from '@/shell/stars'

const REPO = 'Kelbie/cashu-swap'

const loaders: Record<ToolId, () => Promise<{ default: ComponentType<ToolProps> }>> = {
  swap: () => import('@/tools/swap/SwapTool'),
  debug: () => import('@/tools/debug/DebugTool'),
  recover: () => import('@/tools/recover/RecoverTool'),
  token: () => import('@/tools/token/TokenTool'),
}

const views: Record<ToolId, ComponentType<ToolProps>> = {
  swap: lazy(loaders.swap),
  debug: lazy(loaders.debug),
  recover: lazy(loaders.recover),
  token: lazy(loaders.token),
}

/** Fetches a tool's bundle ahead of the press that opens it. */
const preload = (id: ToolId) => void loaders[id]().catch(() => {})

function here() {
  return resolve(location.pathname, location.hash)
}

/** A press that should open in place: the plain left button, with nothing held. */
const plain = (e: MouseEvent) => e.button === 0 && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)

/** Joins class names. The shell's own, so the first page doesn't wait on a class-merging library. */
const cn = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' ')

const quietLink = 'rounded-sm underline decoration-transparent underline-offset-4 transition-colors hover:text-foreground hover:decoration-pill-line'

/** The four tools as a segmented track. On a phone it runs the page's width, a quarter each. */
function Switcher({ active, onOpen, className }: { active: ToolId; onOpen: (id: ToolId, e: MouseEvent) => void; className?: string }) {
  return (
    <nav aria-label="Tools" className={cn('flex-none rounded-full bg-soft p-[3px]', className)}>
      {TOOLS.map((t) => (
        <a
          key={t.id}
          href={t.path}
          aria-current={t.id === active ? 'page' : undefined}
          onClick={(e) => onOpen(t.id, e)}
          onPointerEnter={() => preload(t.id)}
          onFocus={() => preload(t.id)}
          onTouchStart={() => preload(t.id)}
          className={cn(
            'inline-flex h-8 items-center justify-center rounded-full px-4 text-[13px] font-medium whitespace-nowrap transition-colors duration-100 max-sm:h-9 max-sm:flex-1 max-sm:px-0 pointer-coarse:h-9',
            t.id === active ? 'bg-chip text-foreground shadow-[0_0_0_1px_var(--chip-edge),0_1px_2px_rgb(0_0_0/0.08)]' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {t.tab}
        </a>
      ))}
    </nav>
  )
}

function Header({ current, onOpen }: { current: Tool; onOpen: (id: ToolId, e: MouseEvent) => void }) {
  const stars = useGitHubStars(REPO)
  return (
    <header className="mx-auto w-full max-w-[1120px] flex-none px-4 sm:px-8">
      <div className="flex h-[60px] items-center sm:grid sm:h-[68px] sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:gap-4">
        <div className="flex min-w-0 items-center">
          <a
            className="-ml-1.5 flex min-h-11 min-w-0 items-center gap-2.5 rounded-[12px] px-1.5 text-[16px] font-semibold tracking-[-0.011em] whitespace-nowrap"
            href={current.path}
            onClick={(e) => onOpen(current.id, e)}
          >
            <img className="size-[30px] flex-none rounded-[8px] shadow-[0_0_0_1px_var(--icon-ring)]" src={current.icon} alt="" width={30} height={30} />
            <span className="truncate">{current.name}</span>
          </a>
          <span aria-hidden="true" className="mr-3.5 ml-2.5 h-4 w-px flex-none bg-pill-line max-lg:hidden" />
          <p className="text-[13px] whitespace-nowrap text-muted-foreground max-lg:hidden">
            by{' '}
            <a className={quietLink} href="https://kelbie.dev/">
              kelbie.dev
            </a>
          </p>
        </div>

        <Switcher active={current.id} onOpen={onOpen} className="inline-flex max-sm:hidden" />

        <a
          className="relative ml-auto inline-flex h-[34px] flex-none items-center gap-2 justify-self-end rounded-full border border-pill-line bg-pill px-3 text-[13px] font-semibold whitespace-nowrap transition-colors duration-100 before:absolute before:-inset-x-1 before:-inset-y-[5px] before:content-[''] hover:border-muted-ink hover:bg-pill-hover active:bg-pill-press"
          href={`https://github.com/${REPO}`}
          target="_blank"
          rel="noreferrer"
        >
          <GitHubMark className="size-[15px] flex-none" />
          <span>
            GitHub
            {stars !== null && <span className="sr-only">{`, ${stars.toLocaleString('en')} ${stars === 1 ? 'star' : 'stars'}`}</span>}
          </span>
          <span aria-hidden="true" className="h-3.5 w-px flex-none bg-pill-line" />
          <span aria-hidden="true" className="-ml-px inline-flex items-center gap-1 font-medium text-muted-foreground tabular-nums">
            <Star className="size-[13px]" strokeWidth={2} />
            {stars !== null && compactCount(stars)}
          </span>
        </a>
      </div>

      <Switcher active={current.id} onOpen={onOpen} className="mb-1 flex sm:hidden" />
    </header>
  )
}

function Footer({ current }: { current: Tool }) {
  return (
    <footer className="flex-none px-4 pt-8 pb-6 text-center text-[12px] text-balance text-muted-foreground">
      <ShieldCheck className="mr-1.5 inline-block size-[13px] align-[-2px] text-pass" strokeWidth={2.25} />
      {current.promise}
      {/* Below the desktop width the header has no room for the way home, so it sits here. */}
      <span className="lg:hidden">
        <span aria-hidden="true" className="mx-1.5">
          ·
        </span>
        <a className={quietLink} href="https://kelbie.dev/">
          kelbie.dev
        </a>
      </span>
    </footer>
  )
}

/** While a tool's bundle is on its way. Nothing shows for the first moment, so a fast load
 *  doesn't flash. */
function Loading() {
  return (
    <div className="flex flex-1 items-center justify-center py-24" role="status" aria-label="Loading">
      <span className="spinner size-5 [animation:spin_0.8s_linear_infinite,arrive_160ms_240ms_both]" />
    </div>
  )
}

/** A tool that couldn't load (offline, or a deploy swapped the bundles under an open page). */
class Boundary extends Component<{ name: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="mx-auto flex max-w-[44ch] flex-1 flex-col items-center justify-center gap-3 px-4 py-24 text-center">
        <p className="text-[16px] font-semibold">{this.props.name} couldn’t load.</p>
        <p className="text-[13px] text-muted-foreground">Check your connection, then reload the page. Nothing you entered in the other tools has been lost.</p>
        <button
          type="button"
          onClick={() => location.reload()}
          className="mt-1 inline-flex h-9 items-center rounded-full bg-foreground px-4 text-[13px] font-semibold text-background transition-opacity duration-100 hover:opacity-88"
        >
          Reload
        </button>
      </div>
    )
  }
}

export default function App() {
  const [active, setActive] = useState<ToolId>(() => here().id)
  /** Every tool opened so far; each stays mounted. */
  const [opened, setOpened] = useState<ToolId[]>(() => [here().id])
  const current = tool(active)

  const show = useCallback((id: ToolId) => {
    setActive(id)
    setOpened((ids) => (ids.includes(id) ? ids : [...ids, id]))
  }, [])

  // Old addresses are rewritten to the one they mean, and Back and Forward move between tools.
  useEffect(() => {
    const follow = () => {
      const { id, redirect } = here()
      if (redirect) history.replaceState(null, '', redirect + location.search)
      show(id)
    }
    follow()
    addEventListener('popstate', follow)
    return () => removeEventListener('popstate', follow)
  }, [show])

  useEffect(() => {
    document.documentElement.dataset.tool = active
    document.title = `${current.name} · ${current.title}`
    document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.setAttribute('href', current.icon)
  }, [active, current])

  // The other tools arrive once the page has settled, so the first press on a tab is instant.
  useEffect(() => {
    if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return
    const rest = () => TOOLS.forEach((t) => preload(t.id))
    const idle = window.requestIdleCallback?.(rest, { timeout: 4000 })
    const timer = idle === undefined ? window.setTimeout(rest, 2500) : undefined
    return () => {
      if (idle !== undefined) window.cancelIdleCallback?.(idle)
      clearTimeout(timer)
    }
  }, [])

  const open = useCallback(
    (id: ToolId, e: MouseEvent) => {
      if (!plain(e)) return
      e.preventDefault()
      if (id === active) {
        // The open tool's own name or tab: start it over.
        dispatchEvent(new CustomEvent(START_OVER, { detail: id }))
        scrollTo({ top: 0 })
        return
      }
      history.pushState(null, '', tool(id).path)
      show(id)
      scrollTo({ top: 0 })
    },
    [active, show],
  )

  return (
    <div className="flex min-h-svh flex-col">
      <Header current={current} onOpen={open} />
      {TOOLS.filter((t) => opened.includes(t.id)).map((t) => {
        const View = views[t.id]
        return (
          <div key={t.id} hidden={t.id !== active} className="flex flex-1 flex-col">
            <Boundary name={t.name}>
              <Suspense fallback={<Loading />}>
                <View active={t.id === active} />
              </Suspense>
            </Boundary>
          </div>
        )
      })}
      <Footer current={current} />
    </div>
  )
}
