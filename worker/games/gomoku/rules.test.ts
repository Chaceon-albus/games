import {
  BOARD_SIZE,
  MAX_MOVES,
  MAX_SPECTATORS_PER_ROOM,
  RETRACT_COOLDOWN_MS
} from '@shared/gomoku/limits'
import { DEFAULT_ROOM_CONFIG, type RoomConfig, type StoneColor } from '@shared/gomoku/protocol'
import { describe, expect, it } from 'vitest'
import {
  answerRetract,
  checkChat,
  claimSeat,
  colorOf,
  configure,
  connect,
  createGame,
  disconnectMembers,
  findMember,
  isPlaying,
  membersOf,
  placeStone,
  removeMembers,
  requestRetract,
  resign,
  setReady,
  type GameState,
  type Transition
} from './rules'

const NOW = 1_000_000
const LATER = NOW + 60_000

type Cell = [row: number, col: number]

/** The state after a command that must succeed. */
function apply(transition: Transition): GameState {
  if (!transition.ok) throw new Error(transition.code)
  return transition.state
}

function join(state: GameState, id: string, name = id, membershipId = `visit-${id}`): GameState {
  const generation = Math.max(0, ...membersOf(state).map(member => member.generation)) + 1
  return apply(connect(state, { playerId: id, name, membershipId }, generation))
}

function roomOf(ids: string[], config: Partial<RoomConfig> = {}): GameState {
  return ids.reduce(
    (state, id) => join(state, id),
    createGame({ ...DEFAULT_ROOM_CONFIG, ...config })
  )
}

function start(state: GameState, isHostBlack = true): GameState {
  const next = { id: `match-${state.consecutiveGames + 1}`, isHostBlack }
  const host = apply(setReady(state, state.host!.playerId, true, next))
  return apply(setReady(host, state.opponent!.playerId, true, next))
}

function playerWith(state: GameState, color: StoneColor): string {
  return (colorOf(state, 'host') === color ? state.host : state.opponent)!.playerId
}

/** Places stones in turn, beginning with the player whose turn it is. */
function play(state: GameState, cells: Cell[]): GameState {
  return cells.reduce(
    (current, [row, col]) =>
      apply(placeStone(current, playerWith(current, current.match!.turn), { row, col })),
    state
  )
}

/** Black places the given stones, and white answers far away without ever making a line. */
function playBlack(cells: Cell[]): GameState {
  const taken = new Set(cells.map(([row, col]) => row * BOARD_SIZE + col))
  const answers: Cell[] = []
  for (let row = 0; row < BOARD_SIZE; row += 2) {
    for (let col = 0; col < BOARD_SIZE; col += 2) {
      if (!taken.has(row * BOARD_SIZE + col)) answers.push([row, col])
    }
  }
  const moves = cells.flatMap((cell, index) => [cell, answers[index]!])
  return play(start(roomOf(['host', 'opponent'])), moves.slice(0, -1))
}

const summarize = ({ host, opponent, spectators }: GameState) => ({
  host: host?.playerId,
  opponent: opponent?.playerId,
  spectators: spectators.map(member => member.playerId)
})

describe('winning', () => {
  const line = (cells: Cell[]) => cells.map(([row, col]) => ({ row, col }))

  it.each<[string, Cell[], Cell[]]>([
    [
      'horizontally along the top edge',
      [
        [0, 0],
        [0, 1],
        [0, 2],
        [0, 3],
        [0, 4]
      ],
      [
        [0, 4],
        [0, 3],
        [0, 2],
        [0, 1],
        [0, 0]
      ]
    ],
    [
      'vertically into the bottom right corner',
      [
        [10, 14],
        [11, 14],
        [12, 14],
        [13, 14],
        [14, 14]
      ],
      [
        [14, 14],
        [13, 14],
        [12, 14],
        [11, 14],
        [10, 14]
      ]
    ],
    [
      'along the falling diagonal, closing a gap',
      [
        [3, 3],
        [4, 4],
        [6, 6],
        [7, 7],
        [5, 5]
      ],
      [
        [5, 5],
        [6, 6],
        [7, 7],
        [4, 4],
        [3, 3]
      ]
    ],
    [
      'along the rising diagonal into the corner',
      [
        [4, 10],
        [3, 11],
        [2, 12],
        [1, 13],
        [0, 14]
      ],
      [
        [0, 14],
        [1, 13],
        [2, 12],
        [3, 11],
        [4, 10]
      ]
    ],
    [
      'with more than five in a row',
      [
        [7, 1],
        [7, 2],
        [7, 3],
        [7, 5],
        [7, 6],
        [7, 7],
        [7, 4]
      ],
      [
        [7, 4],
        [7, 5],
        [7, 6],
        [7, 7],
        [7, 3],
        [7, 2],
        [7, 1]
      ]
    ]
  ])('works %s', (_, stones, winningLine) => {
    const state = playBlack(stones)
    expect(state.match).toMatchObject({ winner: 'black', winningLine: line(winningLine) })
    expect(isPlaying(state)).toBe(false)
    expect([state.host!.isReady, state.opponent!.isReady]).toEqual([false, false])
  })

  it('takes five stones in an unbroken line that does not wrap around the edge', () => {
    const four = playBlack([
      [7, 1],
      [7, 2],
      [7, 3],
      [7, 4]
    ])
    expect(four.match!.winner).toBeNull()
    const wrapped = playBlack([
      [5, 12],
      [5, 13],
      [5, 14],
      [6, 0],
      [6, 1]
    ])
    expect(wrapped.match!.winner).toBeNull()
  })

  it('names the winner by colour, whichever seat that is', () => {
    const second = start(playBlack(Array.from({ length: 5 }, (_, col): Cell => [0, col])))
    const won = play(second, [
      [0, 0],
      [5, 0],
      [0, 1],
      [5, 1],
      [0, 2],
      [5, 2],
      [0, 3],
      [5, 3],
      [0, 4]
    ])
    expect(won.match).toMatchObject({
      winner: 'black',
      players: { black: { id: 'opponent' }, white: { id: 'host' } }
    })
  })

  it('goes to nobody on a full board', () => {
    const cells = Array.from({ length: MAX_MOVES }, (_, index): Cell => [
      Math.floor(index / BOARD_SIZE),
      index % BOARD_SIZE
    ])
    const isBlack = ([row, col]: Cell) => (col + 2 * row) % 4 < 2
    const black = cells.filter(isBlack)
    const white = cells.filter(cell => !isBlack(cell))
    expect([black.length, white.length]).toEqual([113, 112])

    const moves = black.flatMap((cell, index) => (white[index] ? [cell, white[index]] : [cell]))
    const almost = play(start(roomOf(['host', 'opponent'])), moves.slice(0, -1))
    expect(isPlaying(almost)).toBe(true)
    const [row, col] = moves.at(-1)!
    const last = placeStone(almost, 'host', { row, col })
    expect(last).toMatchObject({ ok: true, events: [{ type: 'match_drawn' }] })
    expect(apply(last).match).toMatchObject({ winner: 'draw', winningLine: [] })
  })
})

describe('placing a stone', () => {
  const running = play(start(roomOf(['host', 'opponent', 'spectator'])), [[7, 7]])

  it.each<[string, string, number, number]>([
    ['a taken cell', 'opponent', 7, 7],
    ['a row above the board', 'opponent', -1, 0],
    ['a row below the board', 'opponent', BOARD_SIZE, 0],
    ['a column beside the board', 'opponent', 0, BOARD_SIZE],
    ['the turn of the opponent', 'host', 0, 0],
    ['a spectator', 'spectator', 0, 0],
    ['a stranger', 'nobody', 0, 0]
  ])('is refused for %s', (_, playerId, row, col) => {
    expect(placeStone(running, playerId, { row, col })).toMatchObject({
      ok: false,
      code: 'PERMISSION_DENIED'
    })
  })

  it('needs a running match', () => {
    const waiting = roomOf(['host', 'opponent'])
    expect(placeStone(waiting, 'host', { row: 0, col: 0 }).ok).toBe(false)
    const over = apply(resign(running, 'host'))
    expect(placeStone(over, 'opponent', { row: 0, col: 0 }).ok).toBe(false)
  })
})

describe('starting a match', () => {
  it('takes two ready players', () => {
    const next = { id: 'match', isHostBlack: true }
    const alone = roomOf(['host'])
    expect(isPlaying(apply(setReady(alone, 'host', true, next)))).toBe(false)

    const one = apply(setReady(roomOf(['host', 'opponent', 'spectator']), 'opponent', true, next))
    expect(isPlaying(one)).toBe(false)
    expect(setReady(one, 'spectator', true, next)).toMatchObject({ code: 'PERMISSION_DENIED' })
    const withdrawn = apply(setReady(one, 'opponent', false, next))
    expect(isPlaying(apply(setReady(withdrawn, 'host', true, next)))).toBe(false)

    const started = apply(setReady(one, 'host', true, next))
    expect(started.match).toMatchObject({ id: 'match', turn: 'black', history: [], winner: null })
  })

  it('changes nothing when the readiness is as asked for', () => {
    const next = { id: 'match', isHostBlack: true }
    const ready = apply(setReady(roomOf(['host', 'opponent']), 'host', true, next))
    expect(setReady(ready, 'host', true, next)).toEqual({ ok: true, state: ready, events: [] })
    const running = start(roomOf(['host', 'opponent']))
    expect(apply(setReady(running, 'host', true, next))).toBe(running)
    expect(setReady(running, 'host', false, next).ok).toBe(false)
  })

  it('swaps alternating colours after every match', () => {
    let state = roomOf(['host', 'opponent'])
    const colors: StoneColor[] = []
    for (let game = 0; game < 4; game++) {
      state = start(state, false)
      colors.push(state.hostColor)
      state = apply(resign(state, 'host'))
    }
    expect(colors).toEqual(['black', 'white', 'black', 'white'])
  })

  it('leaves random colours to the caller', () => {
    const room = roomOf(['host', 'opponent'], { colorMode: 'random' })
    expect(start(room, true).hostColor).toBe('black')
    const white = start(room, false)
    expect(white.hostColor).toBe('white')
    expect(white.match!.players).toEqual({
      black: { id: 'opponent', name: 'opponent' },
      white: { id: 'host', name: 'host' }
    })
  })
})

describe('retracting', () => {
  const running = play(start(roomOf(['host', 'opponent', 'spectator'])), [
    [7, 7],
    [8, 8]
  ])

  it('takes back exactly the last stone and returns the turn to its owner', () => {
    const asked = apply(requestRetract(running, 'opponent', NOW))
    expect(asked.match!.retractRequest).toEqual({ playerId: 'opponent', name: 'opponent' })
    const agreed = apply(answerRetract(asked, 'host', true))
    expect(agreed.match).toMatchObject({
      history: [{ row: 7, col: 7, player: 'black' }],
      turn: 'white',
      retractRequest: null
    })
  })

  it('leaves the board alone when refused', () => {
    const asked = apply(requestRetract(running, 'opponent', NOW))
    const refused = apply(answerRetract(asked, 'host', false))
    expect(refused.match).toEqual(running.match)
  })

  it('is answered by the other player only, and only when asked for', () => {
    expect(answerRetract(running, 'host', true).ok).toBe(false)
    const asked = apply(requestRetract(running, 'opponent', NOW))
    expect(answerRetract(asked, 'opponent', true).ok).toBe(false)
    expect(answerRetract(asked, 'spectator', true).ok).toBe(false)
    expect(requestRetract(asked, 'host', NOW).ok).toBe(false)
  })

  it('needs a stone on the board and a seat', () => {
    expect(requestRetract(start(roomOf(['host', 'opponent'])), 'host', NOW).ok).toBe(false)
    expect(requestRetract(running, 'spectator', NOW).ok).toBe(false)
  })

  it('has a cooldown for each player', () => {
    const asked = apply(requestRetract(running, 'opponent', NOW))
    const refused = apply(answerRetract(asked, 'host', false))
    expect(requestRetract(refused, 'opponent', NOW + RETRACT_COOLDOWN_MS - 1).ok).toBe(false)
    expect(requestRetract(refused, 'opponent', NOW + RETRACT_COOLDOWN_MS).ok).toBe(true)
    expect(requestRetract(refused, 'host', NOW).ok).toBe(true)
  })

  it('is off the table once the next stone is placed', () => {
    const asked = apply(requestRetract(running, 'opponent', NOW))
    const moved = play(asked, [[9, 9]])
    expect(moved.match!.retractRequest).toBeNull()
    expect(answerRetract(moved, 'host', true).ok).toBe(false)
  })
})

describe('resigning', () => {
  it('gives the win to the other colour without a line', () => {
    const running = start(roomOf(['host', 'opponent', 'spectator']))
    const over = apply(resign(running, 'opponent'))
    expect(over.match).toMatchObject({ winner: 'black', winningLine: [] })
    expect(apply(resign(running, 'host')).match!.winner).toBe('white')
    expect(resign(running, 'spectator').ok).toBe(false)
    expect(resign(over, 'host').ok).toBe(false)
  })
})

describe('leaving', () => {
  it.each(['host', 'opponent'])('voids a running match of the %s', playerId => {
    const running = play(start(roomOf(['host', 'opponent', 'spectator'])), [[7, 7]])
    for (const reason of ['left', 'timed_out'] as const) {
      const { state } = removeMembers(running, [playerId], reason)
      expect(state.match).toBeNull()
      expect(state.host!.isReady).toBe(false)
    }
  })

  it('does not disturb a match when a spectator goes', () => {
    const running = start(roomOf(['host', 'opponent', 'spectator']))
    expect(removeMembers(running, ['spectator'], 'left').state.match).toBe(running.match)
  })

  it('keeps a result and who played, although the winner inherits the other seat', () => {
    const over = apply(resign(start(roomOf(['host', 'opponent'])), 'host'))
    const { state } = removeMembers(over, ['host'], 'left')
    expect(summarize(state)).toMatchObject({ host: 'opponent', opponent: undefined })
    expect(state.hostColor).toBe('black')
    expect(state.match).toMatchObject({
      winner: 'white',
      players: { black: { id: 'host' }, white: { id: 'opponent' } }
    })
  })

  it('hands the room to the opponent, or else to the first spectator', () => {
    const { state } = removeMembers(roomOf(['host', 'opponent', 'a', 'b']), ['host'], 'left')
    expect(summarize(state)).toEqual({
      host: 'opponent',
      opponent: undefined,
      spectators: ['a', 'b']
    })
    const { state: next, events } = removeMembers(state, ['opponent'], 'left')
    expect(summarize(next)).toEqual({ host: 'a', opponent: undefined, spectators: ['b'] })
    expect(events).toEqual([
      { type: 'member_left', name: 'opponent' },
      { type: 'host_changed', name: 'a' }
    ])
  })

  it('fills the opponent seat from the queue only if the room is set to', () => {
    const { state } = removeMembers(roomOf(['host', 'opponent', 'a', 'b']), ['opponent'], 'left')
    expect(summarize(state)).toEqual({ host: 'host', opponent: undefined, spectators: ['a', 'b'] })

    const room = roomOf(['host', 'opponent', 'a', 'b'], { autoJoinSpectator: true })
    const both = removeMembers(room, ['host', 'opponent'], 'timed_out')
    expect(summarize(both.state)).toEqual({ host: 'a', opponent: 'b', spectators: [] })
  })

  it('does nothing for someone who is not there', () => {
    const room = roomOf(['host'])
    expect(removeMembers(room, ['nobody'], 'left').state).toBe(room)
  })
})

describe('seats', () => {
  it('go to newcomers ahead of the waiting spectators', () => {
    const { state } = removeMembers(roomOf(['host', 'opponent', 'a']), ['opponent'], 'left')
    expect(summarize(join(state, 'new'))).toEqual({
      host: 'host',
      opponent: 'new',
      spectators: ['a']
    })
  })

  it('can be claimed by a spectator while they are open', () => {
    const full = roomOf(['host', 'opponent', 'a', 'b'])
    expect(claimSeat(full, 'a')).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' })
    const { state } = removeMembers(full, ['opponent'], 'left')
    expect(claimSeat(state, 'host').ok).toBe(false)
    const claimed = apply(claimSeat(state, 'b'))
    expect(summarize(claimed)).toEqual({ host: 'host', opponent: 'b', spectators: ['a'] })
    expect(claimSeat(claimed, 'a').ok).toBe(false)
  })

  it('are filled as soon as automatic promotion is switched on', () => {
    const { state } = removeMembers(roomOf(['host', 'opponent', 'a']), ['opponent'], 'left')
    const change = configure(state, 'host', { autoJoinSpectator: true })
    expect(change).toMatchObject({ events: [{ type: 'spectator_promoted', name: 'a' }] })
    expect(summarize(apply(change)).opponent).toBe('a')
  })

  it('leave room for exactly the maximum number of spectators', () => {
    const ids = Array.from({ length: MAX_SPECTATORS_PER_ROOM }, (_, index) => `spectator-${index}`)
    const full = roomOf(['host', 'opponent', ...ids])
    expect(full.spectators).toHaveLength(MAX_SPECTATORS_PER_ROOM)
    const visitor = { playerId: 'overflow', name: 'overflow', membershipId: 'visit-overflow' }
    expect(connect(full, visitor, 999)).toMatchObject({ ok: false, code: 'ROOM_CAPACITY_REACHED' })
  })
})

describe('going offline', () => {
  const offline = (state: GameState, ...ids: string[]) => disconnectMembers(state, ids, LATER).state

  it('keeps the place and a running match, and coming back restores both', () => {
    const running = play(start(roomOf(['host', 'opponent'])), [[7, 7]])
    const away = disconnectMembers(running, ['host'], LATER)
    expect(away.state.host).toMatchObject({ offlineUntil: LATER, isReady: true })
    expect(away.state.match).toBe(running.match)
    expect(away.events).toEqual([{ type: 'member_disconnected', name: 'host' }])

    const player = { playerId: 'host', name: 'host', membershipId: 'visit-host' }
    const back = connect(away.state, player, 9)
    expect(back).toMatchObject({ events: [{ type: 'member_reconnected', isPlaying: true }] })
    expect(apply(back).host).toMatchObject({ offlineUntil: null, generation: 9 })
    expect(apply(back).match).toBe(running.match)
  })

  it('withdraws readiness while waiting, so that no match starts against an absent player', () => {
    const next = { id: 'match', isHostBlack: true }
    const ready = apply(setReady(roomOf(['host', 'opponent']), 'host', true, next))
    const away = offline(ready, 'host')
    expect(away.host!.isReady).toBe(false)
    expect(isPlaying(apply(setReady(away, 'opponent', true, next)))).toBe(false)
    expect(setReady(away, 'host', true, next).ok).toBe(false)
  })

  it('is announced once, and a change of sockets not at all', () => {
    const room = roomOf(['host', 'opponent'])
    const away = offline(room, 'host')
    expect(disconnectMembers(away, ['host'], LATER + 1).state).toBe(away)
    const player = { playerId: 'host', name: 'host', membershipId: 'visit-host' }
    expect(connect(room, player, 9)).toMatchObject({ events: [] })
  })

  it('is no news when it happens to a spectator', () => {
    const room = roomOf(['host', 'opponent', 'a'])
    const away = disconnectMembers(room, ['opponent', 'a'], LATER)
    expect(away.state.spectators).toMatchObject([{ playerId: 'a', offlineUntil: LATER }])
    expect(away.events).toEqual([{ type: 'member_disconnected', name: 'opponent' }])

    const back = connect(away.state, { playerId: 'a', name: 'a', membershipId: 'visit-a' }, 9)
    expect(back).toMatchObject({ events: [] })
    expect(apply(back).spectators).toMatchObject([{ playerId: 'a', offlineUntil: null }])
  })

  it('passes a spectator over when a seat opens, unless nobody else is left to be host', () => {
    const room = offline(roomOf(['host', 'opponent', 'a', 'b'], { autoJoinSpectator: true }), 'a')
    const { state } = removeMembers(room, ['host', 'opponent'], 'left')
    expect(summarize(state)).toEqual({ host: 'b', opponent: undefined, spectators: ['a'] })
    expect(summarize(removeMembers(state, ['b'], 'left').state).host).toBe('a')
    expect(claimSeat(state, 'a').ok).toBe(false)

    const player = { playerId: 'a', name: 'a', membershipId: 'visit-a' }
    expect(summarize(apply(connect(state, player, 9))).opponent).toBe('a')
  })
})

describe('a new visit of a player who is still listed', () => {
  it('ends the old visit, together with its seat and match', () => {
    const running = start(roomOf(['host', 'opponent', 'a']))
    const state = join(running, 'host', 'host', 'second-visit')
    expect(state.match).toBeNull()
    expect(summarize(state)).toEqual({ host: 'opponent', opponent: 'host', spectators: ['a'] })
    expect(findMember(state, 'host')!.member.membershipId).toBe('second-visit')
  })
})

describe('settings', () => {
  it('belong to the host and may change during a match', () => {
    const running = start(roomOf(['host', 'opponent']))
    expect(configure(running, 'opponent', { disableChat: true }).ok).toBe(false)
    const changed = apply(configure(running, 'host', { disableChat: true }))
    expect(changed.config).toEqual({ ...DEFAULT_ROOM_CONFIG, disableChat: true })
    expect(changed.match).toBe(running.match)
  })

  it.each<Partial<RoomConfig>>([
    { autoJoinSpectator: true },
    { disableChat: true },
    { slowChat: true },
    { colorMode: 'random' },
    // One of the two is the same as before.
    { disableChat: false, slowChat: true }
  ])('can change to %o', changes => {
    const room = roomOf(['host'])
    const changed = apply(configure(room, 'host', changes))
    expect(changed.config).toEqual({ ...DEFAULT_ROOM_CONFIG, ...changes })
    expect(apply(configure(changed, 'host', changes))).toBe(changed)
    expect(apply(configure(changed, 'host', { ...changed.config }))).toBe(changed)
  })

  it('decide who may chat', () => {
    const room = roomOf(['host', 'opponent', 'spectator'])
    expect(checkChat(room, 'host')).toBeNull()
    expect(checkChat(room, 'spectator')?.code).toBe('SPECTATOR_CHAT_FORBIDDEN')
    const silent = apply(configure(room, 'host', { disableChat: true }))
    expect(checkChat(silent, 'host')?.code).toBe('CHAT_DISABLED')
  })
})
