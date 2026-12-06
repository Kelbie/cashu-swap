import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/tools/swap/components/ui/button'
import { cn } from '@/tools/swap/lib/utils'

const iconSwap = 'transition-[opacity,scale,filter] duration-200 ease-[cubic-bezier(0.2,0,0,1)]'

/**
 * Copy with an in-place confirmation: the copy icon cross-fades to a check
 * (opacity + scale + blur), so feedback lands where the user is looking.
 */
export function CopyButton({ value, label, className }: { value: string; label: string; className?: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  return (
    <Button
      variant="outline"
      size="lg"
      className={cn('h-11', className)}
      aria-label={copied ? `${label} copied` : `Copy ${label.toLowerCase()}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
          setCopied(true)
          clearTimeout(timer.current)
          timer.current = setTimeout(() => setCopied(false), 1600)
        } catch {
          toast.error("Couldn't copy. Select the text and copy it manually.")
        }
      }}
    >
      <span className="relative size-4" aria-hidden>
        <Copy className={cn('absolute inset-0', iconSwap, copied ? 'scale-25 opacity-0 blur-[4px]' : 'scale-100 opacity-100 blur-0')} />
        <Check className={cn('text-success absolute inset-0', iconSwap, copied ? 'scale-100 opacity-100 blur-0' : 'scale-25 opacity-0 blur-[4px]')} />
      </span>
      <span className="tabular min-w-[3.25rem] text-left">{copied ? 'Copied' : 'Copy'}</span>
    </Button>
  )
}
