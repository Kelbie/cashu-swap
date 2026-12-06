/** Copies text and reports whether it succeeded. Over plain http (e.g. a local-network preview)
 *  `navigator.clipboard` is unavailable, so an off-screen textarea + `execCommand('copy')` stands
 *  in. `within` is where that field mounts: inside an open modal dialog, since nothing outside
 *  one can take focus. */
export async function copyText(text: string, within: HTMLElement = document.body): Promise<boolean> {
  if (typeof window === 'undefined') return false
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fall through to execCommand fallback.
    }
  }
  try {
    const active = document.activeElement as HTMLElement | null
    const el = Object.assign(document.createElement('textarea'), { value: text, readOnly: true })
    el.style.cssText = 'position:fixed;top:0;left:0;opacity:0'
    within.append(el)
    el.select()
    const ok = document.execCommand('copy')
    el.remove()
    active?.focus({ preventScroll: true })
    return ok
  } catch {
    return false
  }
}
