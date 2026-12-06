// The handful of icons the app draws, as inline SVG so nothing is fetched for them. Outlines
// follow Lucide's 24px grid (ISC licence); the status marks are the app's own.

import type { ReactNode, SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement>

function Outline({ strokeWidth = 2, children, ...props }: IconProps & { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      {children}
    </svg>
  )
}

export function ShieldCheck(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="m9 12 2 2 4-4" />
    </Outline>
  )
}

export function Star(props: IconProps) {
  return (
    <Outline {...props}>
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </Outline>
  )
}

export function ChevronRight(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="m9 18 6-6-6-6" />
    </Outline>
  )
}

export function Check(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M20 6 9 17l-5-5" />
    </Outline>
  )
}

export function X(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </Outline>
  )
}

export function Eye(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
      <circle cx="12" cy="12" r="3" />
    </Outline>
  )
}

export function EyeOff(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
      <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
      <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
      <path d="m2 2 20 20" />
    </Outline>
  )
}

export function Copy(props: IconProps) {
  return (
    <Outline {...props}>
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </Outline>
  )
}

export function QrCode(props: IconProps) {
  return (
    <Outline {...props}>
      <rect width="5" height="5" x="3" y="3" rx="1" />
      <rect width="5" height="5" x="16" y="3" rx="1" />
      <rect width="5" height="5" x="3" y="16" rx="1" />
      <path d="M21 16h-3a2 2 0 0 0-2 2v3" />
      <path d="M21 21v.01" />
      <path d="M12 7v3a2 2 0 0 1-2 2H7" />
      <path d="M3 12h.01" />
      <path d="M12 3h.01" />
      <path d="M12 16v.01" />
      <path d="M16 12h1" />
      <path d="M21 12v.01" />
      <path d="M12 21v-1" />
    </Outline>
  )
}

export function ClipboardPaste(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M11 14h10" />
      <path d="M16 4h2a2 2 0 0 1 2 2v1.344" />
      <path d="m17 18 4-4-4-4" />
      <path d="M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 1.793-1.113" />
      <rect x="8" y="2" width="8" height="4" rx="1" />
    </Outline>
  )
}

export const GitHubMark = (props: IconProps) => (
  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" {...props}>
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
  </svg>
)

export type Level = 'pass' | 'warn' | 'fail' | 'info'

const tone: Record<Level, string> = { pass: 'text-pass', warn: 'text-warn', fail: 'text-fail', info: 'text-muted-foreground' }

/** The mark beside a verdict: a filled disc with a tick for good news, an exclamation for a
 *  caution or a failure, and a ring with an i for something only worth knowing. */
export function StatusMark({ level, className = 'size-4' }: { level: Level; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={`flex-none ${tone[level]} ${className}`} aria-hidden="true">
      {level === 'info' ? (
        <>
          <circle cx="8" cy="8" r="6.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M8 7.25v3.5M8 5.2v.05" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </>
      ) : (
        <>
          <circle cx="8" cy="8" r="8" fill="currentColor" />
          {level === 'pass' ? (
            <path d="m4.6 8.3 2.2 2.2 4.6-4.9" fill="none" stroke="var(--raised)" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
          ) : (
            <path d="M8 4.4v4.2M8 11.3v.05" fill="none" stroke="var(--raised)" strokeWidth="1.75" strokeLinecap="round" />
          )}
        </>
      )}
    </svg>
  )
}
