import type { RoomStateView } from '@shared/gomoku/protocol'
import type { GomokuEvent } from './types'
import { deriveGameView } from './view'

/**
 * What happened between two consecutive snapshots of one live connection. The server broadcasts
 * every change, so at most one thing has happened to the match.
 */
export function describeChanges(previous: RoomStateView, next: RoomStateView): GomokuEvent[] {
  return [...describeMatch(previous, next), ...describeSeat(previous, next)]
}

function describeMatch(previous: RoomStateView, next: RoomStateView): GomokuEvent[] {
  if (next.status === 'playing' && next.matchId !== previous.matchId) {
    return [{ type: 'match_started', selfColor: deriveGameView(next).selfColor }]
  }
  if (previous.status !== 'playing') return []
  if (next.matchId !== previous.matchId) return [{ type: 'match_voided' }]

  const events: GomokuEvent[] = []
  const lastMove = next.history.at(-1)
  const addedStones = next.history.length - previous.history.length
  if (lastMove && addedStones > 0) {
    const player = next.matchPlayers?.[lastMove.player]
    events.push({ type: 'stone_placed', bySelf: player?.id === next.self.playerId })
  }

  if (next.status === 'playing') {
    events.push(...describeRetract(previous, next, addedStones))
  } else {
    const { result } = deriveGameView(next)
    if (result) events.push({ type: 'match_ended', result })
  }
  return events
}

function describeRetract(
  previous: RoomStateView,
  next: RoomStateView,
  addedStones: number
): GomokuEvent[] {
  if (next.retractPending && !previous.retractPending) {
    const isAsked = next.self.role !== 'spectator' && !next.retractRequestedBySelf
    return isAsked ? [{ type: 'retract_requested', requesterName: next.retractRequesterName }] : []
  }
  // A new stone also ends a request, but nobody has answered it then.
  const isAnswered = previous.retractPending && !next.retractPending && addedStones <= 0
  if (!isAnswered || !previous.retractRequestedBySelf) return []
  return [{ type: 'retract_answered', agreed: addedStones < 0 }]
}

function describeSeat(previous: RoomStateView, next: RoomStateView): GomokuEvent[] {
  const events: GomokuEvent[] = []
  if (previous.self.role === 'spectator' && next.self.role !== 'spectator') {
    // With a finished match on the board, the view knows the colours of that one. The next match can
    // give the same player the other colour.
    const color = next.matchId === null ? deriveGameView(next).selfColor : null
    events.push({ type: 'seat_taken', color })
  }
  if (previous.self.role !== 'host' && next.self.role === 'host') {
    events.push({ type: 'became_host' })
  }
  return events
}
