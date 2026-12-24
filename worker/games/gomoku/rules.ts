// The rules of a room as pure transitions on an immutable state. The caller supplies the time and
// every random choice. A refused command leaves the state as it was.
import {
  BOARD_SIZE,
  MAX_MOVES,
  MAX_SPECTATORS_PER_ROOM,
  RETRACT_COOLDOWN_MS,
  WINNING_LENGTH
} from '@shared/gomoku/limits'
import type {
  Coord,
  GameWinner,
  MatchPlayers,
  Move,
  RoomConfig,
  RoomRole,
  StoneColor
} from '@shared/gomoku/protocol'
import { refuse, type Refusal } from '../../refusal'

export interface Member {
  /** This visit to the room. The same player gets another one on returning after a departure. */
  readonly membershipId: string
  readonly playerId: string
  readonly name: string
  readonly isReady: boolean
  /** Number of the newest socket admitted for this member. Anything from an older one is void. */
  readonly generation: number
  /** End of the grace period, or null while connected. */
  readonly offlineUntil: number | null
  readonly lastRetractAt: number | null
}

export interface Match {
  readonly id: string
  readonly players: MatchPlayers
  readonly history: readonly Move[]
  readonly turn: StoneColor
  /** Null exactly while the match is running. */
  readonly winner: GameWinner | null
  readonly winningLine: readonly Coord[]
  readonly retractRequest: { readonly playerId: string; readonly name: string } | null
}

export interface GameState {
  readonly config: RoomConfig
  /** Null only in a room without any members. */
  readonly host: Member | null
  /** Never null while a match is running. */
  readonly opponent: Member | null
  readonly spectators: readonly Member[]
  readonly hostColor: StoneColor
  readonly consecutiveGames: number
  /** The running match, or the last finished one until the next starts. */
  readonly match: Match | null
}

export type GameEvent =
  | { type: 'member_joined'; name: string }
  | { type: 'member_left'; name: string }
  | { type: 'member_disconnected'; name: string }
  | { type: 'member_reconnected'; name: string; isPlaying: boolean }
  | { type: 'member_timed_out'; name: string }
  | { type: 'host_changed'; name: string }
  | { type: 'spectator_promoted'; name: string }
  | { type: 'seat_claimed'; name: string }
  | { type: 'ready_changed'; name: string; isReady: boolean }
  | { type: 'match_started'; blackName: string; whiteName: string }
  | { type: 'match_won'; winnerName: string }
  | { type: 'match_drawn' }
  | { type: 'retract_requested'; name: string }
  | { type: 'retract_answered'; name: string; requesterName: string; isAgreed: boolean }
  | { type: 'player_resigned'; name: string }

export interface Change {
  readonly ok: true
  /** The very same object when the command had nothing to change. */
  readonly state: GameState
  readonly events: readonly GameEvent[]
}

export type Transition = Change | Refusal

type SeatRole = Exclude<RoomRole, 'spectator'>

function change(state: GameState, events: readonly GameEvent[]): Change {
  return { ok: true, state, events }
}

export function createGame(config: RoomConfig): GameState {
  return {
    config,
    host: null,
    opponent: null,
    spectators: [],
    hostColor: 'black',
    consecutiveGames: 0,
    match: null
  }
}

// Queries

export function opposite(color: StoneColor): StoneColor {
  return color === 'black' ? 'white' : 'black'
}

export function isPlaying({ match }: GameState): boolean {
  return match !== null && match.winner === null
}

/** Host first, then the opponent, then the spectators in the order of their queue. */
export function membersOf({ host, opponent, spectators }: GameState): Member[] {
  return [host, opponent, ...spectators].filter(member => member !== null)
}

export function isEmpty(state: GameState): boolean {
  return membersOf(state).length === 0
}

export function findMember(
  state: GameState,
  playerId: string
): { member: Member; role: RoomRole } | null {
  const member = membersOf(state).find(candidate => candidate.playerId === playerId)
  if (!member) return null
  const role = member === state.host ? 'host' : member === state.opponent ? 'opponent' : 'spectator'
  return { member, role }
}

export function colorOf(state: GameState, role: SeatRole): StoneColor {
  return role === 'host' ? state.hostColor : opposite(state.hostColor)
}

function isSeated({ host, opponent }: GameState, member: Member): boolean {
  return member === host || member === opponent
}

/** The seat of a player who may act on the game, which takes being connected. */
function findSeat(state: GameState, playerId: string): { member: Member; role: SeatRole } | null {
  const found = findMember(state, playerId)
  if (!found || found.role === 'spectator' || found.member.offlineUntil !== null) return null
  return { member: found.member, role: found.role }
}

export function hasSeat(state: GameState, playerId: string): boolean {
  return findSeat(state, playerId) !== null
}

/** Null when the player may chat. */
export function checkChat(state: GameState, playerId: string): Refusal | null {
  if (state.config.disableChat) return refuse('CHAT_DISABLED', 'Chat is disabled in this room')
  const found = findMember(state, playerId)
  if (!found) return refuse('NOT_ROOM_MEMBER', 'Not a member of this room')
  if (found.role === 'spectator') {
    return refuse('SPECTATOR_CHAT_FORBIDDEN', 'Spectators cannot chat')
  }
  if (found.member.offlineUntil !== null) {
    return refuse('PERMISSION_DENIED', 'An offline player cannot chat')
  }
  return null
}

// Membership

/**
 * Seats a newcomer, or resumes a member on a new socket. A newcomer takes an open seat ahead of the
 * spectators already waiting.
 */
export function connect(
  state: GameState,
  player: Pick<Member, 'membershipId' | 'playerId' | 'name'>,
  generation: number
): Transition {
  const known = findMember(state, player.playerId)?.member
  if (known?.membershipId === player.membershipId) return resume(state, known, generation)
  if (known) {
    // A player has one place at a time, so a new visit means that the previous one is over.
    const departure = removeMembers(state, [known.playerId], 'left')
    const arrival = connect(departure.state, player, generation)
    return arrival.ok ? change(arrival.state, [...departure.events, ...arrival.events]) : arrival
  }

  const member: Member = {
    membershipId: player.membershipId,
    playerId: player.playerId,
    name: player.name,
    isReady: false,
    generation,
    offlineUntil: null,
    lastRetractAt: null
  }
  const events: GameEvent[] = isEmpty(state) ? [] : [{ type: 'member_joined', name: member.name }]
  if (!state.host) return change({ ...state, host: member }, events)
  if (!state.opponent) return change({ ...state, opponent: member }, events)
  if (state.spectators.length >= MAX_SPECTATORS_PER_ROOM) {
    return refuse('ROOM_CAPACITY_REACHED', 'The room is full')
  }
  return change({ ...state, spectators: [...state.spectators, member] }, events)
}

function resume(state: GameState, member: Member, generation: number): Change {
  const next = mapMembers(state, candidate =>
    candidate === member ? { ...member, generation, offlineUntil: null } : candidate
  )
  if (member.offlineUntil === null) return change(next, [])
  const events: GameEvent[] = isSeated(state, member)
    ? [{ type: 'member_reconnected', name: member.name, isPlaying: isPlaying(state) }]
    : []
  // Someone who can be promoted again may be what an open seat was waiting for.
  const filled = fillSeats(next)
  return change(filled.state, [...events, ...filled.events])
}

/**
 * Starts the grace period of members whose connection is gone. Their places stay theirs. Only the
 * players are announced: for a spectator, the snapshot is enough.
 */
export function disconnectMembers(
  state: GameState,
  playerIds: readonly string[],
  offlineUntil: number
): Change {
  const lost = membersOf(state).filter(
    member => playerIds.includes(member.playerId) && member.offlineUntil === null
  )
  if (lost.length === 0) return change(state, [])
  const keepsReadiness = isPlaying(state)
  const next = mapMembers(state, member => {
    if (!lost.includes(member)) return member
    // A match must not start against someone who is not there.
    return { ...member, offlineUntil, isReady: member.isReady && keepsReadiness }
  })
  const players = lost.filter(member => isSeated(state, member))
  return change(
    next,
    players.map(({ name }) => ({ type: 'member_disconnected', name }))
  )
}

/** Takes members out of the room for good. A match that loses one of its players is void. */
export function removeMembers(
  state: GameState,
  playerIds: readonly string[],
  reason: 'left' | 'timed_out'
): Change {
  const removed = membersOf(state).filter(member => playerIds.includes(member.playerId))
  if (removed.length === 0) return change(state, [])

  const keep = (member: Member | null) => (member && removed.includes(member) ? null : member)
  let next: GameState = {
    ...state,
    host: keep(state.host),
    opponent: keep(state.opponent),
    spectators: state.spectators.filter(member => !removed.includes(member))
  }
  if (isPlaying(state) && (!next.host || !next.opponent)) {
    next = clearReadiness({ ...next, match: null })
  }
  const filled = fillSeats(next)
  return change(filled.state, [
    ...removed.map<GameEvent>(({ name }) => ({
      type: reason === 'left' ? 'member_left' : 'member_timed_out',
      name
    })),
    ...filled.events
  ])
}

/**
 * Fills what a departure left open: the opponent inherits the host seat, otherwise the first
 * spectator does, and with automatic promotion the first spectator takes the opponent seat. Offline
 * spectators are passed over. One of them becomes host only when nobody else is left, because a room
 * with members needs a host.
 */
function fillSeats(state: GameState): Change {
  let { host, opponent } = state
  const spectators = [...state.spectators]
  const events: GameEvent[] = []
  const takeSpectator = (index: number): Member | null => {
    const [member] = index < 0 ? [] : spectators.splice(index, 1)
    return member ? { ...member, isReady: false } : null
  }
  const firstOnline = () => spectators.findIndex(member => member.offlineUntil === null)

  if (!host) {
    host = opponent ?? takeSpectator(Math.max(firstOnline(), 0))
    opponent = null
    if (host) events.push({ type: 'host_changed', name: host.name })
  }
  if (!opponent && state.config.autoJoinSpectator) {
    opponent = takeSpectator(firstOnline())
    if (opponent) events.push({ type: 'spectator_promoted', name: opponent.name })
  }
  return change(events.length > 0 ? { ...state, host, opponent, spectators } : state, events)
}

export function claimSeat(state: GameState, playerId: string): Transition {
  const member = state.spectators.find(spectator => spectator.playerId === playerId)
  if (state.opponent || isPlaying(state) || !member || member.offlineUntil !== null) {
    return refuse('PERMISSION_DENIED', 'The opponent seat is not available')
  }
  const next = {
    ...state,
    opponent: { ...member, isReady: false },
    spectators: state.spectators.filter(spectator => spectator !== member)
  }
  return change(next, [{ type: 'seat_claimed', name: member.name }])
}

export function configure(
  state: GameState,
  playerId: string,
  changes: Partial<RoomConfig>
): Transition {
  if (state.host?.playerId !== playerId) {
    return refuse('PERMISSION_DENIED', 'Only the host can change the room settings')
  }
  const names = Object.keys(changes) as (keyof RoomConfig)[]
  if (names.every(name => changes[name] === state.config[name])) return change(state, [])
  const config: RoomConfig = { ...state.config, ...changes }
  // Switching automatic promotion on applies to a seat that is open already.
  return fillSeats({ ...state, config })
}

// Matches

/** `nextMatch` is used only if this readiness completes the pair and starts a match. */
export function setReady(
  state: GameState,
  playerId: string,
  isReady: boolean,
  nextMatch: { readonly id: string; readonly isHostBlack: boolean }
): Transition {
  const seat = findSeat(state, playerId)
  if (!seat) return refuse('PERMISSION_DENIED', 'Only a seated player can get ready')
  if (seat.member.isReady === isReady) return change(state, [])
  if (isPlaying(state)) return refuse('PERMISSION_DENIED', 'The match is running')

  const next: GameState = { ...state, [seat.role]: { ...seat.member, isReady } }
  const event: GameEvent = { type: 'ready_changed', name: seat.member.name, isReady }
  if (!next.host?.isReady || !next.opponent?.isReady) return change(next, [event])

  const hostColor = nextHostColor(next, nextMatch.isHostBlack)
  const [black, white] =
    hostColor === 'black' ? [next.host, next.opponent] : [next.opponent, next.host]
  const match: Match = {
    id: nextMatch.id,
    players: {
      black: { id: black.playerId, name: black.name },
      white: { id: white.playerId, name: white.name }
    },
    history: [],
    turn: 'black',
    winner: null,
    winningLine: [],
    retractRequest: null
  }
  return change({ ...next, hostColor, consecutiveGames: next.consecutiveGames + 1, match }, [
    event,
    { type: 'match_started', blackName: black.name, whiteName: white.name }
  ])
}

function nextHostColor(state: GameState, isHostBlack: boolean): StoneColor {
  if (state.config.colorMode === 'random') return isHostBlack ? 'black' : 'white'
  return state.consecutiveGames === 0 ? 'black' : opposite(state.hostColor)
}

export function placeStone(state: GameState, playerId: string, { row, col }: Coord): Transition {
  const turn = findTurn(state, playerId)
  if (!turn) return refuse('PERMISSION_DENIED', 'Only a player of a running match can do this')
  const { match, color } = turn
  if (match.turn !== color) return refuse('PERMISSION_DENIED', 'It is the turn of the opponent')
  if (!isOnBoard(row, col)) return refuse('PERMISSION_DENIED', 'The cell is not on the board')
  if (match.history.some(move => move.row === row && move.col === col)) {
    return refuse('PERMISSION_DENIED', 'The cell is taken')
  }

  const history = [...match.history, { row, col, player: color }]
  const next: Match = { ...match, history, retractRequest: null }
  const winningLine = findWinningLine(history)
  if (winningLine) {
    return change(finishMatch(state, next, color, winningLine), [
      { type: 'match_won', winnerName: match.players[color].name }
    ])
  }
  if (history.length === MAX_MOVES) {
    return change(finishMatch(state, next, 'draw'), [{ type: 'match_drawn' }])
  }
  return change({ ...state, match: { ...next, turn: opposite(color) } }, [])
}

/** Either player may ask, whoever placed the last stone. */
export function requestRetract(state: GameState, playerId: string, now: number): Transition {
  const turn = findTurn(state, playerId)
  if (!turn) return refuse('PERMISSION_DENIED', 'Only a player of a running match can do this')
  const { match, member, role } = turn
  if (match.history.length === 0) return refuse('PERMISSION_DENIED', 'There is nothing to retract')
  if (match.retractRequest) return refuse('PERMISSION_DENIED', 'A request is already pending')
  if (member.lastRetractAt !== null && now - member.lastRetractAt < RETRACT_COOLDOWN_MS) {
    return refuse('PERMISSION_DENIED', 'The last request was too recent')
  }
  const next: GameState = {
    ...state,
    [role]: { ...member, lastRetractAt: now },
    match: { ...match, retractRequest: { playerId, name: member.name } }
  }
  return change(next, [{ type: 'retract_requested', name: member.name }])
}

/** Agreeing takes back the last stone and returns the turn to whoever placed it. */
export function answerRetract(state: GameState, playerId: string, isAgreed: boolean): Transition {
  const turn = findTurn(state, playerId)
  if (!turn) return refuse('PERMISSION_DENIED', 'Only a player of a running match can do this')
  const { match, member } = turn
  const request = match.retractRequest
  if (!request) return refuse('PERMISSION_DENIED', 'No request is pending')
  if (request.playerId === playerId) {
    return refuse('PERMISSION_DENIED', 'A request is answered by the other player')
  }
  const lastMove = match.history.at(-1)
  const next: Match = { ...match, retractRequest: null }
  return change(
    {
      ...state,
      match:
        isAgreed && lastMove
          ? { ...next, history: match.history.slice(0, -1), turn: lastMove.player }
          : next
    },
    [{ type: 'retract_answered', name: member.name, requesterName: request.name, isAgreed }]
  )
}

export function resign(state: GameState, playerId: string): Transition {
  const turn = findTurn(state, playerId)
  if (!turn) return refuse('PERMISSION_DENIED', 'Only a player of a running match can do this')
  return change(finishMatch(state, turn.match, opposite(turn.color)), [
    { type: 'player_resigned', name: turn.member.name }
  ])
}

/** A seated player of the running match, or null when there is no such match or player. */
function findTurn(state: GameState, playerId: string) {
  const seat = findSeat(state, playerId)
  if (!seat || !state.match || state.match.winner !== null) return null
  return { ...seat, match: state.match, color: colorOf(state, seat.role) }
}

function finishMatch(
  state: GameState,
  match: Match,
  winner: GameWinner,
  winningLine: readonly Coord[] = []
): GameState {
  return clearReadiness({
    ...state,
    match: { ...match, winner, winningLine, retractRequest: null }
  })
}

function clearReadiness(state: GameState): GameState {
  const clear = (member: Member | null) => member && { ...member, isReady: false }
  return { ...state, host: clear(state.host), opponent: clear(state.opponent) }
}

function mapMembers(state: GameState, map: (member: Member) => Member): GameState {
  return {
    ...state,
    host: state.host && map(state.host),
    opponent: state.opponent && map(state.opponent),
    spectators: state.spectators.map(map)
  }
}

// The board

const DIRECTIONS = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1]
] as const

function isOnBoard(row: number, col: number): boolean {
  return row >= 0 && row < BOARD_SIZE && col >= 0 && col < BOARD_SIZE
}

/**
 * The line that the last move completed. It starts with that move, continues along the direction and
 * then goes the opposite way. More than five in a row counts as well.
 */
function findWinningLine(history: readonly Move[]): Coord[] | null {
  const last = history.at(-1)
  if (!last) return null
  const cellKey = (row: number, col: number) => row * BOARD_SIZE + col
  const stones = new Set(
    history.filter(move => move.player === last.player).map(move => cellKey(move.row, move.col))
  )
  for (const [rowStep, colStep] of DIRECTIONS) {
    const line: Coord[] = [{ row: last.row, col: last.col }]
    for (const sign of [1, -1]) {
      let row = last.row + sign * rowStep
      let col = last.col + sign * colStep
      while (isOnBoard(row, col) && stones.has(cellKey(row, col))) {
        line.push({ row, col })
        row += sign * rowStep
        col += sign * colStep
      }
    }
    if (line.length >= WINNING_LENGTH) return line
  }
  return null
}
