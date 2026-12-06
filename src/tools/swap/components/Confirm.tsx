import { AlertTriangle, HelpCircle } from 'lucide-react'
import { create } from 'zustand'
import { IconTile } from './IconTile'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/tools/swap/components/ui/alert-dialog'

interface ConfirmRequest {
  title: string
  description: string
  confirmLabel: string
  cancelLabel?: string
  destructive?: boolean
  resolve: (ok: boolean) => void
}

const useConfirmStore = create<{ request: ConfirmRequest | null }>(() => ({ request: null }))

/** Ask the user to confirm; resolves true on confirm, false on cancel or dismiss. */
export function confirmAction(options: Omit<ConfirmRequest, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => useConfirmStore.setState({ request: { ...options, resolve } }))
}

/** Mounted once at the root; renders whichever confirmation is pending. */
export function ConfirmHost() {
  const request = useConfirmStore((s) => s.request)
  const settle = (ok: boolean) => {
    request?.resolve(ok)
    useConfirmStore.setState({ request: null })
  }
  return (
    <AlertDialog open={!!request} onOpenChange={(open) => !open && settle(false)}>
      {request && (
        <AlertDialogContent className="sm:max-w-sm">
          <AlertDialogHeader>
            <IconTile icon={request.destructive ? AlertTriangle : HelpCircle} tone={request.destructive ? 'destructive' : 'cashew'} className="mx-auto sm:mx-0" />
            <AlertDialogTitle>{request.title}</AlertDialogTitle>
            <AlertDialogDescription className="text-pretty">{request.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="lg" className="h-10" onClick={() => settle(false)}>
              {request.cancelLabel ?? 'Keep it'}
            </AlertDialogCancel>
            <AlertDialogAction size="lg" className="h-10" variant={request.destructive ? 'destructive' : 'default'} onClick={() => settle(true)}>
              {request.confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  )
}
