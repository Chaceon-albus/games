import { AlertDialog } from 'radix-ui'
import { useRef } from 'react'
import { Button } from './button'

interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: string
  confirmLabel: string
  cancelLabel: string
  onConfirm: () => void
  /** Finds a new place for the keyboard focus when the button that had it is gone. */
  onFocusLost?: () => void
}

/** Asks before something that cannot be taken back. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onFocusLost
}: ConfirmDialogProps) {
  const openerRef = useRef<Element | null>(null)

  // Radix would return the focus to a trigger, which a controlled dialog does not have.
  const returnFocus = (event: Event) => {
    event.preventDefault()
    const opener = openerRef.current
    if (!opener?.isConnected) onFocusLost?.()
    else if (opener instanceof HTMLElement) opener.focus()
  }

  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-scrim data-[state=open]:animate-in data-[state=open]:duration-150 data-[state=open]:fade-in-0" />
        <AlertDialog.Content
          className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-88 -translate-1/2 overflow-y-auto rounded-xl border bg-popover p-6 shadow-lg shadow-black/10 outline-none data-[state=open]:animate-in data-[state=open]:duration-150 data-[state=open]:fade-in-0"
          onOpenAutoFocus={() => {
            openerRef.current = document.activeElement
          }}
          onCloseAutoFocus={returnFocus}
        >
          <AlertDialog.Title className="text-lg font-semibold">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-sm text-muted-foreground">
            {description}
          </AlertDialog.Description>
          {/* Equal halves, or one below the other when enlarged text needs the width */}
          <div className="mt-6 flex flex-wrap gap-3 *:grow *:basis-26">
            <AlertDialog.Cancel asChild>
              <Button variant="outline">{cancelLabel}</Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button variant="danger" onClick={onConfirm}>
                {confirmLabel}
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
