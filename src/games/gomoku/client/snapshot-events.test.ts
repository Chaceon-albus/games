import { roomState } from '@shared/gomoku/fixtures'
import type { PlayerView, RoomStateView, SelfView, StoneColor } from '@shared/gomoku/protocol'
import { describe, expect, it } from 'vitest'
import { describeChanges } from './snapshot-events'

const HOST = roomState.host!
const OPPONENT: PlayerView = { ...roomState.opponent!, name: '小刚', isOffline: false }
const SPECTATOR = roomState.spectators[0]
const NEXT_MATCH = '7d444840-9dc0-41d1-b245-5ffdce74fad2'

const AS_HOST: SelfView = { playerId: HOST.id, role: 'host' }
const AS_OPPONENT: SelfView = { playerId: OPPONENT.id, role: 'opponent' }
const AS_SPECTATOR: SelfView = { playerId: SPECTATOR.id, role: 'spectator' }

/** The host has black, the opponent white, and it is the host's turn. */
const match: RoomStateView = {
  ...roomState,
  opponent: OPPONENT,
  matchPlayers: {
    black: { id: HOST.id, name: HOST.name },
    white: { id: OPPONENT.id, name: OPPONENT.name }
  },
  retractPending: false,
  retractRequesterName: '',
  self: AS_HOST
}

const beforeFirstMatch: RoomStateView = {
  ...match,
  status: 'waiting',
  history: [],
  consecutiveGames: 0,
  matchId: null,
  matchPlayers: null
}

const finished: RoomStateView = { ...match, status: 'waiting', winner: 'white' }

/** What the viewer hears when the first snapshot is followed by the second. */
const changes = (self: SelfView, previous: RoomStateView, next: RoomStateView) =>
  describeChanges({ ...previous, self }, { ...next, self })

const withStone = (room: RoomStateView, player: StoneColor): RoomStateView => ({
  ...room,
  history: [...room.history, { row: 1, col: room.history.length, player }]
})

describe('the match', () => {
  it('starts, and everybody learns their colour in it', () => {
    expect(changes(AS_HOST, beforeFirstMatch, match)).toEqual([
      { type: 'match_started', selfColor: 'black' }
    ])
    expect(changes(AS_OPPONENT, beforeFirstMatch, match)).toEqual([
      { type: 'match_started', selfColor: 'white' }
    ])
    expect(changes(AS_SPECTATOR, beforeFirstMatch, match)).toEqual([
      { type: 'match_started', selfColor: null }
    ])
  })

  it('starts again after a finished one, and announces no stones', () => {
    const next = { ...match, matchId: NEXT_MATCH, history: [] }
    expect(changes(AS_HOST, finished, next)).toEqual([
      { type: 'match_started', selfColor: 'black' }
    ])
  })

  it('tells own stones from those of others', () => {
    const next = withStone(match, 'black')
    expect(changes(AS_HOST, match, next)).toEqual([{ type: 'stone_placed', bySelf: true }])
    expect(changes(AS_OPPONENT, match, next)).toEqual([{ type: 'stone_placed', bySelf: false }])
    expect(changes(AS_SPECTATOR, match, next)).toEqual([{ type: 'stone_placed', bySelf: false }])
  })

  it('ends with a last stone', () => {
    const row = { row: 1 }
    const next: RoomStateView = {
      ...withStone(match, 'black'),
      status: 'waiting',
      winner: 'black',
      winningLine: [0, 1, 2, 3, 4].map(col => ({ ...row, col }))
    }
    expect(changes(AS_OPPONENT, match, next)).toEqual([
      { type: 'stone_placed', bySelf: false },
      {
        type: 'match_ended',
        result: { winner: 'black', winnerName: '小明', outcome: 'lost', byResignation: false }
      }
    ])
  })

  it('ends with a resignation, without a stone', () => {
    expect(changes(AS_OPPONENT, match, finished)).toEqual([
      {
        type: 'match_ended',
        result: { winner: 'white', winnerName: '小刚', outcome: 'won', byResignation: true }
      }
    ])
  })

  it('is voided when a player is gone', () => {
    const next = { ...beforeFirstMatch, opponent: null, consecutiveGames: 1 }
    expect(changes(AS_HOST, match, next)).toEqual([{ type: 'match_voided' }])
  })

  it('has nothing to announce for anything else', () => {
    expect(changes(AS_HOST, match, { ...match, spectators: [], revision: 13 })).toEqual([])
    expect(changes(AS_HOST, finished, { ...finished, opponent: null })).toEqual([])
  })
})

describe('a retract request', () => {
  const requested: RoomStateView = {
    ...match,
    retractPending: true,
    retractRequesterName: '小刚'
  }

  it('is announced to the player who has to answer it', () => {
    expect(changes(AS_HOST, match, requested)).toEqual([
      { type: 'retract_requested', requesterName: '小刚' }
    ])
    expect(changes(AS_OPPONENT, match, { ...requested, retractRequestedBySelf: true })).toEqual([])
    expect(changes(AS_SPECTATOR, match, requested)).toEqual([])
  })

  it.each([
    ['accepted', { ...match, history: match.history.slice(0, -1) }, true],
    ['declined', match, false]
  ])('is %s, which only its author hears', (_, next, agreed) => {
    const own = { ...requested, retractRequestedBySelf: true }
    expect(changes(AS_OPPONENT, own, next)).toEqual([{ type: 'retract_answered', agreed }])
    expect(changes(AS_HOST, requested, next)).toEqual([])
    expect(changes(AS_SPECTATOR, requested, next)).toEqual([])
  })

  it('has no answer when a new stone or the end of the match overtakes it', () => {
    const own = { ...requested, retractRequestedBySelf: true }
    expect(changes(AS_OPPONENT, own, withStone(match, 'black'))).toEqual([
      { type: 'stone_placed', bySelf: false }
    ])
    const types = changes(AS_OPPONENT, own, finished).map(({ type }) => type)
    expect(types).toEqual(['match_ended'])
  })
})

describe('a seat', () => {
  /** The spectator moves up after the seat has become free. */
  function moveUp(room: RoomStateView, role: 'host' | 'opponent') {
    const others = role === 'host' ? { host: SPECTATOR, opponent: null } : { opponent: SPECTATOR }
    return describeChanges(
      { ...room, self: AS_SPECTATOR },
      { ...room, ...others, spectators: [], self: { playerId: SPECTATOR.id, role } }
    )
  }

  it('comes with its colour before the first match', () => {
    expect(moveUp(beforeFirstMatch, 'opponent')).toEqual([{ type: 'seat_taken', color: 'white' }])
  })

  it('comes with the swapped colour after a voided match', () => {
    // The host had black, so it is white's turn to be theirs.
    const room = { ...beforeFirstMatch, consecutiveGames: 1 }
    expect(moveUp(room, 'opponent')).toEqual([{ type: 'seat_taken', color: 'black' }])
  })

  it('has no colour yet in random mode', () => {
    const config = { ...match.config, colorMode: 'random' as const }
    expect(moveUp({ ...beforeFirstMatch, config }, 'opponent')).toEqual([
      { type: 'seat_taken', color: null }
    ])
  })

  it('has no colour while a match without this player is on the board', () => {
    // `self` carries the colour that belongs to the seat. This player had no part in the match.
    const [event] = describeChanges(
      { ...finished, self: AS_SPECTATOR },
      {
        ...finished,
        opponent: SPECTATOR,
        self: { playerId: SPECTATOR.id, role: 'opponent', color: 'white' }
      }
    )
    expect(event).toEqual({ type: 'seat_taken', color: null })
  })

  it('has no colour either for somebody who has played that match, since the next may differ', () => {
    const [event] = describeChanges(
      {
        ...finished,
        opponent: null,
        spectators: [OPPONENT],
        self: { ...AS_OPPONENT, role: 'spectator' }
      },
      { ...finished, self: AS_OPPONENT }
    )
    expect(event).toEqual({ type: 'seat_taken', color: null })
  })

  it('can be that of the host', () => {
    expect(moveUp(beforeFirstMatch, 'host')).toEqual([
      { type: 'seat_taken', color: 'black' },
      { type: 'became_host' }
    ])
  })

  it('makes an opponent the host without giving them a seat again', () => {
    const next: RoomStateView = {
      ...beforeFirstMatch,
      host: OPPONENT,
      opponent: null,
      self: { ...AS_OPPONENT, role: 'host' }
    }
    expect(describeChanges({ ...beforeFirstMatch, self: AS_OPPONENT }, next)).toEqual([
      { type: 'became_host' }
    ])
  })
})
