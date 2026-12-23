import type { ClientAction } from '@shared/gomoku/protocol'
import { useGomokuState } from './client/react'

/**
 * Whether the player can do anything in the room on screen. The connection alone does not tell:
 * - They may be leaving through the lobby. Then it is the lobby that the client is in step with, while
 *   the room stays on screen until the departure is confirmed.
 * - Whoever has resigned is done with the match, although it goes on here until the server answers.
 */
export function useCanAct(): boolean {
  return useGomokuState(
    ({ connection, pendingActions }) =>
      connection.status === 'synced' &&
      !pendingActions.has('leave_room') &&
      !pendingActions.has('resign')
  )
}

/**
 * Whether this action has to wait. Only one of a kind runs at a time. A stone that is on its way turns
 * a retract request down, so by then it is too late for another answer.
 */
export function useIsBlocked(action: ClientAction): boolean {
  const canAct = useCanAct()
  const isUnderWay = useGomokuState(
    ({ pendingActions }) =>
      pendingActions.has(action) ||
      (action === 'retract_respond' && pendingActions.has('place_stone'))
  )
  return !canAct || isUnderWay
}
