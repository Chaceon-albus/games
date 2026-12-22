import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useGomokuClient } from '../client/react'
import { reportFailure } from '../errors'

/** This page has asked for a place in a room. Nothing is lost by calling it off. */
export function JoiningNotice() {
  const client = useGomokuClient()
  return (
    <p role="status" className="flex items-center gap-2 text-sm">
      正在进入房间…
      <Button variant="ghost" onClick={() => void reportFailure(client.leaveRoom())}>
        取消
      </Button>
    </p>
  )
}

/**
 * The player already has a place in a room, for example after a reload, but the room does not answer
 * yet. Nobody can tell from here whether a match is running, so leaving takes a confirmation.
 */
export function ReturningNotice() {
  const client = useGomokuClient()
  const [isOpen, setIsOpen] = useState(false)
  return (
    <>
      <p role="status" className="flex items-center gap-2 text-sm">
        正在返回房间…
        <Button variant="ghost" onClick={() => setIsOpen(true)}>
          离开房间
        </Button>
      </p>
      <ConfirmDialog
        open={isOpen}
        onOpenChange={setIsOpen}
        title="确定离开房间吗？"
        description="如果对局仍在进行，您离开后本局将作废。"
        cancelLabel="继续返回"
        confirmLabel="离开房间"
        onConfirm={() => void reportFailure(client.leaveRoom())}
      />
    </>
  )
}
