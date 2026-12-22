import type { GameWinner, Move, RoomRole, StoneColor } from '@shared/gomoku/protocol'

export type GameStage = 'idle' | 'ready' | 'playing' | 'ended'

export interface SeatView {
  id: string
  name: string
  role: 'host' | 'opponent'
  // With a match on the board: the colour this person has in it, or null if they were not part of
  // it. Before the first match: the colour this seat will play, or null in random mode.
  color: StoneColor | null
  isSelf: boolean
  isReady: boolean
  isOffline: boolean
}

export interface MatchResult {
  winner: GameWinner
  winnerName: string | null // null for a draw
  outcome: 'won' | 'lost' | 'draw' | 'watched' // from this viewer's side, by matchPlayers and never by seat
  byResignation: boolean // a winner without a winning line
}

export interface GameView {
  // Server 'waiting' maps to ended (winner set), ready (both seats taken) or idle, as syncRoomState
  // does today. 'ended' says nothing about the seats: the opponent may already have left.
  stage: GameStage
  board: (StoneColor | null)[][]
  lastMove: Move | null
  turn: StoneColor
  host: SeatView | null
  opponent: SeatView | null
  selfRole: RoomRole
  selfColor: StoneColor | null
  isMyTurn: boolean // playing, seated and turn === selfColor
  result: MatchResult | null
  isSeatOpen: boolean // a spectator may claim the opponent seat
  queuePosition: number | null // 1-based, only for a spectator when auto-join is on
}
