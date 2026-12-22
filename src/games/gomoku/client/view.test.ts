import { roomState } from '@shared/gomoku/fixtures'
import {
  roomStateViewSchema,
  type PlayerView,
  type RoomRole,
  type RoomStateView
} from '@shared/gomoku/protocol'
import { describe, expect, it } from 'vitest'
import { deriveGameView } from './view'

function person(digit: string, name: string): PlayerView {
  const id = `player_${digit.repeat(24)}`
  return { id, name, avatar: '', isReady: false, isOffline: false }
}

const ming = person('1', '小明')
const gang = person('2', '小刚')
const hong = person('3', '小红')
const lan = person('4', '小兰')

/** A room as the server could send it: 小明 plays black against 小刚, 小红 and 小兰 watch. */
function snapshot(
  viewer: PlayerView,
  role: RoomRole,
  changes: Partial<RoomStateView> = {}
): RoomStateView {
  return roomStateViewSchema.parse({
    ...roomState,
    host: ming,
    opponent: gang,
    spectators: [hong, lan],
    matchPlayers: {
      black: { id: ming.id, name: ming.name },
      white: { id: gang.id, name: gang.name }
    },
    self: { playerId: viewer.id, role },
    ...changes
  })
}

const noMatch: Partial<RoomStateView> = {
  status: 'waiting',
  history: [],
  matchId: null,
  matchPlayers: null
}
const beforeFirstMatch: Partial<RoomStateView> = { ...noMatch, consecutiveGames: 0 }
const winningLine = [0, 1, 2, 3, 4].map(col => ({ row: 0, col }))
const blackWon: Partial<RoomStateView> = { status: 'waiting', winner: 'black', winningLine }

describe('stage', () => {
  it('is idle while the opponent seat is empty', () => {
    const view = deriveGameView(
      snapshot(ming, 'host', { ...beforeFirstMatch, opponent: null, spectators: [] })
    )
    expect(view).toMatchObject({
      stage: 'idle',
      host: { id: ming.id, role: 'host', color: 'black', isSelf: true },
      opponent: null,
      selfColor: 'black',
      isMyTurn: false,
      isSeatOpen: true,
      lastMove: null,
      result: null
    })
    expect(view.board.flat().every(cell => cell === null)).toBe(true)
  })

  it('is ready once both seats are taken', () => {
    const view = deriveGameView(
      snapshot(gang, 'opponent', { ...beforeFirstMatch, host: { ...ming, isReady: true } })
    )
    expect(view).toMatchObject({
      stage: 'ready',
      host: { color: 'black', isSelf: false, isReady: true },
      opponent: { color: 'white', isSelf: true, isReady: false },
      selfColor: 'white',
      isMyTurn: false,
      isSeatOpen: false
    })
  })

  it('is playing during a match', () => {
    const view = deriveGameView(
      snapshot(ming, 'host', { opponent: { ...gang, isOffline: true }, turn: 'black' })
    )
    expect(view).toMatchObject({
      stage: 'playing',
      turn: 'black',
      lastMove: { row: 7, col: 8, player: 'white' },
      opponent: { color: 'white', isOffline: true },
      isMyTurn: true,
      isSeatOpen: false,
      result: null
    })
    expect(view.board).toHaveLength(15)
    expect(view.board.every(row => row.length === 15)).toBe(true)
    expect(view.board[7][7]).toBe('black')
    expect(view.board[7][8]).toBe('white')
    expect(view.board.flat().filter(cell => cell !== null)).toHaveLength(2)
  })

  it('is ended after a match, even if the opponent has left', () => {
    const view = deriveGameView(snapshot(ming, 'host', { ...blackWon, opponent: null }))
    expect(view).toMatchObject({ stage: 'ended', isMyTurn: false, isSeatOpen: true })
  })
})

describe('turn', () => {
  it.each([
    ['the player to move', ming, 'host', true],
    ['the other player', gang, 'opponent', false],
    ['a spectator', hong, 'spectator', false]
  ] as const)('of %s', (_, viewer, role, isMyTurn) => {
    expect(deriveGameView(snapshot(viewer, role, { turn: 'black' })).isMyTurn).toBe(isMyTurn)
  })
})

describe('result', () => {
  it.each([
    ['the winner', ming, 'host', 'won', 'black'],
    ['the loser', gang, 'opponent', 'lost', 'white'],
    ['a spectator', hong, 'spectator', 'watched', null]
  ] as const)('of a win for %s', (_, viewer, role, outcome, selfColor) => {
    const view = deriveGameView(snapshot(viewer, role, blackWon))
    expect(view.selfColor).toBe(selfColor)
    expect(view.result).toEqual({
      winner: 'black',
      winnerName: ming.name,
      outcome,
      byResignation: false
    })
  })

  it('stays with the players when the loser takes over the host seat', () => {
    // The host seat keeps hostColor black, so going by seat would call 小刚 the winner.
    const view = deriveGameView(
      snapshot(gang, 'host', { ...blackWon, host: gang, opponent: null, hostColor: 'black' })
    )
    expect(view.host).toMatchObject({ id: gang.id, color: 'white', isSelf: true })
    expect(view.selfColor).toBe('white')
    expect(view.result).toMatchObject({ winnerName: ming.name, outcome: 'lost' })
  })

  it('does not count a newcomer who sat down after the match', () => {
    const view = deriveGameView(
      snapshot(hong, 'opponent', { ...blackWon, opponent: hong, spectators: [lan] })
    )
    expect(view.host?.color).toBe('black')
    expect(view.opponent).toMatchObject({ id: hong.id, color: null, isSelf: true })
    expect(view.selfColor).toBeNull()
    expect(view.result).toMatchObject({ winnerName: ming.name, outcome: 'watched' })
  })

  it.each([
    [ming, 'host', 'draw'],
    [gang, 'opponent', 'draw'],
    [hong, 'spectator', 'watched']
  ] as const)('of a draw has no winner', (viewer, role, outcome) => {
    const room = snapshot(viewer, role, { status: 'waiting', winner: 'draw' })
    expect(deriveGameView(room).result).toEqual({
      winner: 'draw',
      winnerName: null,
      outcome,
      byResignation: false
    })
  })

  it('of a resignation is a win without a line', () => {
    const room = snapshot(ming, 'host', { status: 'waiting', winner: 'white', winningLine: [] })
    expect(deriveGameView(room).result).toEqual({
      winner: 'white',
      winnerName: gang.name,
      outcome: 'lost',
      byResignation: true
    })
  })
})

describe('seat colours without a match on the board', () => {
  const random = { ...roomState.config, colorMode: 'random' } as const
  const colors = (changes: Partial<RoomStateView>) => {
    const { host, opponent, selfColor } = deriveGameView(snapshot(ming, 'host', changes))
    return [host?.color, opponent?.color, selfColor]
  }

  it('are open in random mode', () => {
    expect(colors({ ...beforeFirstMatch, config: random })).toEqual([null, null, null])
  })

  it.each([
    ['black', 'white'],
    ['white', 'black']
  ] as const)('alternate after a voided match with the host as %s', (hostColor, opponentColor) => {
    const room = { ...noMatch, consecutiveGames: 1, hostColor, opponentColor }
    expect(colors(room)).toEqual([opponentColor, hostColor, opponentColor])
  })

  it('come from the match itself while a random game runs', () => {
    expect(colors({ config: random })).toEqual(['black', 'white', 'black'])
  })
})

describe('queue position', () => {
  const config = (autoJoinSpectator: boolean) => ({ ...roomState.config, autoJoinSpectator })

  it.each([
    ['the first spectator', hong, 'spectator', true, 1],
    ['the second spectator', lan, 'spectator', true, 2],
    ['a spectator without auto-join', hong, 'spectator', false, null],
    ['a seated player', ming, 'host', true, null]
  ] as const)('of %s', (_, viewer, role, autoJoin, position) => {
    const room = snapshot(viewer, role, { config: config(autoJoin) })
    expect(deriveGameView(room).queuePosition).toBe(position)
  })

  it('does not count spectators who are offline', () => {
    const room = snapshot(lan, 'spectator', {
      config: config(true),
      spectators: [{ ...hong, isOffline: true }, lan]
    })
    expect(deriveGameView(room).queuePosition).toBe(1)
  })
})
