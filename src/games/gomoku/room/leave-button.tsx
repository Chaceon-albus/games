import { ArrowLeft } from 'lucide-react'
import { useState } from 'react'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useGomokuClient, useGomokuState } from '../client/react'
import { reportFailure } from '../errors'
import { HeaderButton } from './header-button'
import { useMatchConfirmation } from './use-match-confirmation'

interface LeaveButtonProps {
  roomId: string
  /** The match that this player is in the middle of, if any. */
  matchId: string | null
}

/**
 * Leaving in the middle of a match voids it without a result, so a player resigns first. Without a
 * connection nobody can resign, but the client can still leave through the lobby.
 */
export function LeaveButton({ roomId, matchId }: LeaveButtonProps) {
  const client = useGomokuClient()
  const isLeaving = useGomokuState(state => state.pendingActions.has('leave_room'))
  const status = useGomokuState(state => state.connection.status)
  // The page that has taken over may be playing this match, so an open question closes as well.
  const isHalted = status === 'replaced' || status === 'outdated'
  const [isOpen, setIsOpen] = useMatchConfirmation(isHalted ? null : matchId)
  // Settled when the dialog opens. A button must not change its meaning under the finger.
  const [isAbandoning, setIsAbandoning] = useState(false)

  const leave = () => reportFailure(client.leaveRoom())

  const resignAndLeave = async () => {
    const result = await client.resign()
    // The answer can be late. A player who is on the way to another room by then must not leave it.
    const { room } = client.getState()
    if (room?.id !== roomId) return
    // A refusal does not tell whether the match has ended or the opponent has only placed a stone.
    // The state does: the server sends every change before it answers.
    if (result.ok || room.status !== 'playing') await leave()
    else await reportFailure(Promise.resolve(result))
  }

  const handleClick = () => {
    if (!matchId) {
      void leave()
      return
    }
    setIsAbandoning(status !== 'synced')
    setIsOpen(true)
  }

  const question = isAbandoning
    ? {
        title: '确定离开房间吗？',
        description: '没有连接时无法认输。您离开后本局将作废，不计胜负。',
        confirmLabel: '离开房间',
        onConfirm: () => void leave()
      }
    : {
        title: '对局尚未结束',
        description: '现在离开将判定对方获得本局胜利。',
        confirmLabel: '认输并离开',
        onConfirm: () => void resignAndLeave()
      }

  return (
    <>
      <HeaderButton
        label="离开房间"
        text="离开"
        blocked={isLeaving || isHalted}
        onClick={handleClick}
      >
        <ArrowLeft />
      </HeaderButton>
      <ConfirmDialog open={isOpen} onOpenChange={setIsOpen} cancelLabel="继续对局" {...question} />
    </>
  )
}
