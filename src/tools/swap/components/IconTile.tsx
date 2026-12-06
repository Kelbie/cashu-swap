import type { LucideIcon } from 'lucide-react'
import { cn } from '@/tools/swap/lib/utils'

/** The amber tile that heads every sheet and dialog, so panels read as one family. */
export function IconTile({ icon: Icon, tone = 'cashew', className }: { icon: LucideIcon; tone?: 'cashew' | 'destructive'; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-10 shrink-0 place-items-center rounded-xl',
        tone === 'cashew' ? 'bg-cashew-soft text-accent-foreground' : 'bg-destructive/10 text-destructive',
        className,
      )}
    >
      <Icon className="size-5" />
    </span>
  )
}
