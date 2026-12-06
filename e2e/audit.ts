import { expect, type Page, type TestInfo } from '@playwright/test'

export interface AuditOptions {
  /** Touch devices need 40px targets and ≥16px inputs (iOS zooms smaller inputs on focus). */
  touch: boolean
}

/**
 * Responsive layout rules checked on whatever is currently on screen. When a
 * dialog or sheet is open only that layer is audited, since the page behind
 * it is inert.
 */
export async function auditLayout(page: Page, opts: AuditOptions): Promise<string[]> {
  return page.evaluate(({ touch }) => {
    const vw = document.documentElement.clientWidth
    const vh = window.innerHeight
    const issues: string[] = []
    const describe = (el: Element) => {
      const name = (el.getAttribute('aria-label') || el.textContent || (el as HTMLInputElement).placeholder || '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 40)
      return `<${el.tagName.toLowerCase()}> “${name}”`
    }
    const isVisible = (el: Element) => {
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) return false
      const cs = getComputedStyle(el)
      if (cs.visibility === 'hidden' || cs.opacity === '0') return false
      // sr-only content is 1×1 and clipped on purpose.
      if (r.width <= 1 && r.height <= 1) return false
      return true
    }
    const clippedByAncestor = (el: Element) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p)
        if (cs.overflowX !== 'visible' || cs.clip !== 'auto') return true
      }
      return false
    }

    const layers = [...document.querySelectorAll('[role=dialog], [role=alertdialog]')].filter(isVisible)
    const root = (layers.at(-1) as HTMLElement | undefined) ?? document.body
    const all = [root, ...root.querySelectorAll('*')].filter(isVisible)

    // 1. No sideways scrolling of the page.
    if (document.documentElement.scrollWidth > vw + 1) {
      issues.push(`page scrolls horizontally (${document.documentElement.scrollWidth}px wide in a ${vw}px viewport)`)
    }

    for (const el of all) {
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      const hasText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim())

      // 2. Nothing pokes outside the viewport (clipped descendants are judged by their clipper).
      if (!clippedByAncestor(el) && (r.right > vw + 1 || r.left < -1)) {
        issues.push(`${describe(el)} overflows the viewport (${Math.round(r.left)}–${Math.round(r.right)} of ${vw})`)
      }

      // 3b. Text wider than its own box (e.g. a long word in a narrow pill) paints outside it.
      // Measured on the text itself, so decorative hit-area pseudo-elements don't count.
      if (hasText && cs.overflowX === 'visible' && cs.display !== 'inline') {
        for (const node of el.childNodes) {
          if (node.nodeType !== Node.TEXT_NODE || !node.textContent!.trim()) continue
          const range = document.createRange()
          range.selectNodeContents(node)
          const tr = range.getBoundingClientRect()
          if (tr.right > r.right + 1 || tr.left < r.left - 1) {
            issues.push(`${describe(el)} has text wider than its box`)
            break
          }
        }
      }

      // 3. Text that is cut off without an ellipsis.
      if (hasText && cs.overflowX === 'hidden' && cs.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 1) {
        issues.push(`${describe(el)} clips its text without an ellipsis`)
      }

      // 9. Names and amounts must never be cut short: an ellipsis hides what the user needs.
      const ellipsed = cs.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1
      if (ellipsed && (/^H[1-3]$/.test(el.tagName) || el.classList.contains('tabular'))) {
        issues.push(`${describe(el)} is truncated, but headings and amounts must show in full`)
      }

      // 10. Text spilling out of its container (the parent doesn't clip, so it collides visually).
      const parent = el.parentElement
      if (hasText && parent && parent !== document.body && getComputedStyle(parent).overflowX === 'visible') {
        const pr = parent.getBoundingClientRect()
        if (r.right > pr.right + 1 || r.left < pr.left - 1) {
          issues.push(`${describe(el)} spills out of its container`)
        }
      }

      // 4. Legible text.
      if (hasText && !el.closest('[aria-hidden=true]') && parseFloat(cs.fontSize) < 12) {
        issues.push(`${describe(el)} uses ${cs.fontSize} text (minimum 12px)`)
      }
    }

    const interactive = root.querySelectorAll(
      'button:not([disabled]), a[href], input:not([type=hidden]):not([disabled]), textarea, select, summary, [role=button], [role=tab], [role=switch]',
    )
    for (const el of interactive) {
      if (!isVisible(el)) continue
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)

      // 5. Touch targets, counting an invisible ::after hit-area extension.
      if (touch) {
        // Links and buttons inside running text are exempt (WCAG 2.5.8 inline exception).
        const inline = !!el.closest('p')
        const after = getComputedStyle(el, '::after')
        const abs = after.position === 'absolute' && after.content !== 'none'
        const growY = abs ? Math.max(0, -parseFloat(after.top) || 0) + Math.max(0, -parseFloat(after.bottom) || 0) : 0
        const growX = abs ? Math.max(0, -parseFloat(after.left) || 0) + Math.max(0, -parseFloat(after.right) || 0) : 0
        if (!inline && (r.width + growX < 40 || r.height + growY < 40)) {
          issues.push(`${describe(el)} is a ${Math.round(r.width)}×${Math.round(r.height)} touch target (minimum 40×40)`)
        }
      }

      // 6. iOS Safari zooms the page when focusing inputs under 16px.
      if (touch && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && parseFloat(cs.fontSize) < 16) {
        issues.push(`${describe(el)} input uses ${cs.fontSize} text, so iOS will zoom on focus (minimum 16px)`)
      }
    }

    // 7. Header items never overlap each other.
    const header = root === document.body ? document.querySelector('header') : null
    if (header) {
      const kids = [...header.children].filter(isVisible).map((el) => ({ el, r: el.getBoundingClientRect() }))
      for (let i = 0; i < kids.length; i++)
        for (let j = i + 1; j < kids.length; j++) {
          const a = kids[i].r
          const b = kids[j].r
          if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) {
            issues.push(`header items overlap: ${describe(kids[i].el)} and ${describe(kids[j].el)}`)
          }
        }
    }

    // 8. An open dialog or sheet fits the screen, or scrolls.
    if (root !== document.body) {
      const r = root.getBoundingClientRect()
      const scrolls = getComputedStyle(root).overflowY !== 'visible' && root.scrollHeight > root.clientHeight
      if ((r.top < -1 || r.bottom > vh + 1) && !scrolls) issues.push(`${describe(root)} is taller than the screen and doesn't scroll`)
      if (r.left < -1 || r.right > vw + 1) issues.push(`${describe(root)} is wider than the screen`)
    }

    return [...new Set(issues)]
  }, opts)
}

/** Audit, attach a screenshot, and fail with a readable list of problems. */
export async function expectResponsive(page: Page, testInfo: TestInfo, label: string) {
  const touch = !!testInfo.project.use.hasTouch
  // Let entrance transitions and finite animations (sheet slide-ins, lazy panels) settle before measuring.
  await page.waitForTimeout(150)
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  )
  await page.waitForTimeout(100)
  const issues = await auditLayout(page, { touch })
  const shot = await page.screenshot({ fullPage: true })
  await testInfo.attach(`${label}.png`, { body: shot, contentType: 'image/png' })
  // SHOTS=1 also writes every screen to disk for a visual review pass.
  if (process.env.SHOTS) {
    const { mkdir, writeFile } = await import('node:fs/promises')
    const dir = `test-results/shots/${testInfo.project.name}`
    await mkdir(dir, { recursive: true })
    await writeFile(`${dir}/${label}.png`, shot)
  }
  expect(issues, `${label} @ ${testInfo.project.name}:\n  - ${issues.join('\n  - ')}`).toEqual([])
}
