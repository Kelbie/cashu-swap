// The suite's four tools and where each lives. One path per tool; everything after the path
// (Debug's #hash) belongs to the tool.

export type ToolId = 'swap' | 'debug' | 'recover' | 'token' | 'book'

/** What every tool is given: whether it's the one on screen. A tool that isn't must not listen
 *  for pastes, write to the address bar, or leave a dialog open over another tool. */
export type ToolProps = { active: boolean }

/** The event that asks the tool on screen to start over: its name in the header was pressed.
 *  Its `detail` is the tool's id. */
export const START_OVER = 'suite:start-over'

export type Tool = {
  id: ToolId
  path: `/${string}`
  /** The word on its tab. */
  tab: string
  /** Its name in the header and the window title. */
  name: string
  /** What it is, beside "by kelbie.dev". */
  kind: string
  /** The window title's second half. */
  title: string
  /** The line the footer's shield stands beside. */
  promise: string
}

export const TOOLS: Tool[] = [
  {
    id: 'swap',
    path: '/swap',
    tab: 'Swap',
    name: 'Cashu Swap',
    kind: 'Lightning ⇄ on-chain',
    title: 'Lightning ⇄ on-chain swaps',
    promise: 'Runs entirely in your browser. Providers are found over Nostr.',
  },
  {
    id: 'debug',
    path: '/debug',
    tab: 'Debug',
    name: 'Debug Cashu',
    kind: 'Payment inspector',
    title: 'Cashu & Bitcoin payment inspector',
    promise: 'Decoded in your browser.',
  },
  {
    id: 'recover',
    path: '/recover',
    tab: 'Recover',
    name: 'Cashu Recovery',
    kind: 'Seed recovery',
    title: 'Seed & ecash recovery',
    promise: 'Your seed phrase never leaves your browser.',
  },
  {
    id: 'token',
    path: '/token',
    tab: 'Token',
    name: 'Cashu Token',
    kind: 'Token cleaner & repairer',
    title: 'Token cleaner & repairer',
    promise: 'Repaired in your browser. Only the token’s own mint is asked about its proofs.',
  },
  {
    id: 'book',
    path: '/book',
    tab: 'Book',
    name: 'Mastering Cashu',
    kind: 'Chaumian Ecash on Bitcoin',
    title: 'Chaumian Ecash on Bitcoin',
    promise: 'Read online or download the PDF. Runs entirely in your browser.',
  },
]

export const DEFAULT_TOOL: ToolId = 'swap'

const byId = Object.fromEntries(TOOLS.map((t) => [t.id, t])) as Record<ToolId, Tool>
export const tool = (id: ToolId): Tool => byId[id]

/** Where a location leads, and the address it should show if that isn't the one it has. Old
 *  addresses keep working: `/` opens Swap, `/restore` is Recover, and Cashu Recovery's
 *  `#/clean-token` is the Token tab. */
export function resolve(pathname: string, hash: string): { id: ToolId; redirect?: string } {
  if (hash === '#/clean-token') return { id: 'token', redirect: '/token' }
  const parts = pathname.split('/').filter(Boolean)
  const first = `/${parts[0] ?? ''}`.toLowerCase()
  if (first === '/restore') return { id: 'recover', redirect: `/recover${hash === '#/recover' ? '' : hash}` }
  const found = TOOLS.find((t) => t.path === first)
  if (!found) return { id: DEFAULT_TOOL, redirect: tool(DEFAULT_TOOL).path }
  if (found.id === 'book') {
    const clean = parts.length > 1 ? `/book/${parts[1]!.toLowerCase()}` : '/book'
    if (pathname !== clean) return { id: 'book', redirect: `${clean}${hash}` }
    return { id: 'book' }
  }
  // Cashu Recovery's own old hash route, and anything below a tool's path, fold onto the path.
  if (pathname !== found.path || hash === '#/recover') return { id: found.id, redirect: `${found.path}${hash === '#/recover' ? '' : hash}` }
  return { id: found.id }
}
