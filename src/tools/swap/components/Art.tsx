import { useState } from 'react'
import { cn } from '@/tools/swap/lib/utils'

export type ArtName = 'empty' | 'waiting' | 'stuck'

/**
 * Small cashew illustrations for empty, waiting and stuck states. They are
 * decorative: every state they appear in also says what's happening in text.
 */
export function Art({ name, size = 88, className }: { name: ArtName; size?: number; className?: string }) {
  const [hidden, setHidden] = useState(false)
  if (hidden) return null
  return (
    <picture className="contents">
      <source media="(prefers-color-scheme: dark)" srcSet={`/art/${name}-dark.jpg`} />
      <img
        src={`/art/${name}.jpg`}
        alt=""
        aria-hidden
        width={size}
        height={size}
        loading="lazy"
        onError={() => setHidden(true)}
        className={cn('celebrate-enter size-(--art-size) shrink-0 object-cover paper-art [mask-image:radial-gradient(closest-side,#000_84%,transparent)]', className)}
        style={{ '--art-size': `${size}px` } as React.CSSProperties}
      />
    </picture>
  )
}
