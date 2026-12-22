import { ArrowLeft } from 'lucide-react'
import { useState } from 'react'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { IconButton } from '@/components/ui/icon-button'
import { useGomokuClient, useGomokuState } from '../client/react'
import { reportFailure } from '../errors'

/**
 * Leaving in the middle of a match would void it without a result, so a player resigns first. The
 * button works without a connection too: the client can leave through the lobby.
 */
export function LeaveButton({ isInMatch }: { isInMatch: boolean }) {
  const client = useGomokuClient()
  const isLeaving = useGomokuState(state => state.pendingActions.has('leave_room'))
  const [isOpen, setIsOpen] = useState(false)

  const leave = () => reportFailure(client.leaveRoom())

  const resignAndLeave = async () => {
    const result = await client.resign()
    // A refusal does not tell whether the match has ended or the opponent has only placed a stone.
    // The state does: the server sends every change before it answers.
    const isStillPlaying = client.getState().room?.status === 'playing'
    if (result.ok || !isStillPlaying) await leave()
    else await reportFailure(Promise.resolve(result))
  }

  return (
    <>
      <IconButton
        label="离开房间"
        blocked={isLeaving}
        onClick={() => (isInMatch ? setIsOpen(true) : void leave())}
      >
        <ArrowLeft />
      </IconButton>
      <ConfirmDialog
        open={isOpen && isInMatch}
        onOpenChange={setIsOpen}
        title="对局尚未结束"
        description="现在离开将判定对方获得本局胜利。"
        cancelLabel="继续对局"
        confirmLabel="认输并离开"
        onConfirm={() => void resignAndLeave()}
      />
    </>
  )
}
