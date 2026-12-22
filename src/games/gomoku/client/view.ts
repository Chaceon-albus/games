import { BOARD_SIZE } from '@shared/gomoku/limits'
import type {
  GameWinner,
  Move,
  PlayerView,
  RoomRole,
  RoomStateView,
  StoneColor
} from '@shared/gomoku/protocol'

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

export function deriveGameView(room: RoomStateView): GameView {
  const stage = deriveStage(room)
  const host = deriveSeat(room, 'host')
  const opponent = deriveSeat(room, 'opponent')
  const selfColor = [host, opponent].find(seat => seat?.isSelf)?.color ?? null

  return {
    stage,
    board: deriveBoard(room.history),
    lastMove: room.history.at(-1) ?? null,
    turn: room.turn,
    host,
    opponent,
    selfRole: room.self.role,
    selfColor,
    isMyTurn: stage === 'playing' && room.turn === selfColor,
    result: stage === 'ended' ? deriveResult(room) : null,
    isSeatOpen: room.status === 'waiting' && room.opponent === null,
    queuePosition: deriveQueuePosition(room)
  }
}

function deriveStage(room: RoomStateView): GameStage {
  if (room.status === 'playing') return 'playing'
  if (room.winner !== '') return 'ended'
  return room.host && room.opponent ? 'ready' : 'idle'
}

function deriveBoard(history: Move[]): (StoneColor | null)[][] {
  const board = Array.from({ length: BOARD_SIZE }, () =>
    Array<StoneColor | null>(BOARD_SIZE).fill(null)
  )
  for (const { row, col, player } of history) board[row][col] = player
  return board
}

function deriveSeat(room: RoomStateView, role: SeatView['role']): SeatView | null {
  const player = room[role]
  if (!player) return null
  return {
    id: player.id,
    name: player.name,
    role,
    color: room.matchPlayers ? matchColor(room, player.id) : nextColor(room, role),
    isSelf: player.id === room.self.playerId,
    isReady: player.isReady,
    isOffline: player.isOffline
  }
}

/** The colour someone has in the match on the board, whatever seat they hold by now. */
function matchColor({ matchPlayers }: RoomStateView, id: PlayerView['id']): StoneColor | null {
  if (matchPlayers?.black.id === id) return 'black'
  if (matchPlayers?.white.id === id) return 'white'
  return null
}

/**
 * The colour a seat will play next, asked only while no match is on the board. After a voided match
 * hostColor still holds the colour from that match, and the server swaps the two for the next one.
 */
function nextColor(room: RoomStateView, role: SeatView['role']): StoneColor | null {
  if (room.config.colorMode === 'random') return null
  const hostPlaysBlack = room.consecutiveGames === 0 || room.hostColor === 'white'
  return hostPlaysBlack === (role === 'host') ? 'black' : 'white'
}

function deriveResult(room: RoomStateView): MatchResult | null {
  const { winner, matchPlayers } = room
  if (winner === '' || !matchPlayers) return null

  const ownColor = matchColor(room, room.self.playerId)
  let outcome: MatchResult['outcome'] = 'watched'
  if (ownColor) outcome = winner === 'draw' ? 'draw' : winner === ownColor ? 'won' : 'lost'

  return {
    winner,
    winnerName: winner === 'draw' ? null : matchPlayers[winner].name,
    outcome,
    byResignation: winner !== 'draw' && room.winningLine.length === 0
  }
}

/** The room promotes the first spectator who is online, so nobody waits behind one who is not. */
function deriveQueuePosition({ self, config, spectators }: RoomStateView): number | null {
  if (self.role !== 'spectator' || !config.autoJoinSpectator) return null
  const index = spectators.findIndex(spectator => spectator.id === self.playerId)
  if (index === -1) return null
  return spectators.slice(0, index).filter(spectator => !spectator.isOffline).length + 1
}
