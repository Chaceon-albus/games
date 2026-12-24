// Any single write can fail, for example because the daily quota is used up. This plays through the
// life of a room once for every write in it and lets exactly that write fail. Whichever it was, the
// lobby and the room have to agree again afterwards, and nothing may stay behind.
import {
  DISCONNECT_GRACE_MS,
  PEER_RETRY_DELAY_MS,
  RESERVATION_TTL_MS,
  ROOM_ACTION_INTERVAL_MS,
  ROOM_CHECK_IN_INTERVAL_MS,
  ROOM_IDLE_LIMIT_MS,
  WAITING_AUDIT_INTERVAL_MS
} from '@shared/gomoku/limits'
import { CLOSE, DEFAULT_ROOM_CONFIG, type RoomAction } from '@shared/gomoku/protocol'
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject
} from 'cloudflare:test'
import { afterEach, expect, it, vi } from 'vitest'
import { MIN_ALARM_DELAY_MS } from './alarm-clock'
import type { RoomDocument } from './games/gomoku/document'
import type { GomokuRoom } from './games/gomoku/room'
import { isPlaying, membersOf } from './games/gomoku/rules'
import type { GomokuLobby } from './lobby/lobby'
import { captureErrors, failWrite, forceRoomCode, keepHeartbeats } from './test/faults'
import { lobbyStub, newRequestId, Player, roomStub, type TestSocket } from './test/players'

const ROOM = '424242'
const MINUTE = 60_000

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

// Time

type Stub = DurableObjectStub<GomokuLobby> | DurableObjectStub<GomokuRoom>
const objects = (): Stub[] => [lobbyStub(), roomStub(ROOM)]

const alarmOf = (stub: Stub) =>
  runInDurableObject<GomokuLobby | GomokuRoom, number | null>(stub, (_, { storage }) =>
    storage.getAlarm()
  )

/** Runs an alarm like the runtime, which repeats one that throws. */
async function runAlarm(stub: Stub): Promise<void> {
  try {
    await runDurableObjectAlarm(stub)
  } catch {
    await runInDurableObject<GomokuLobby | GomokuRoom, void>(stub, object => object.alarm())
  }
  const next = await alarmOf(stub)
  if (next !== null) expect(next).toBeGreaterThanOrEqual(Date.now() + MIN_ALARM_DELAY_MS)
}

/** Lets time pass, and every alarm go off when it is due. */
async function passTime(ms: number): Promise<void> {
  const end = Date.now() + ms
  // Between them, the objects have a handful of reasons to wake up in a minute, and hardly any more
  // in hours in which nothing happens.
  for (let runs = 0; runs < 30; runs++) {
    const alarms: { stub: Stub; at: number }[] = []
    for (const stub of objects()) {
      const at = await alarmOf(stub)
      if (at !== null && at <= end) alarms.push({ stub, at })
    }
    const [next] = alarms.sort((a, b) => a.at - b.at)
    if (!next) return void vi.setSystemTime(end)
    expect(next.at).toBeGreaterThanOrEqual(Date.now())
    vi.setSystemTime(next.at)
    await runAlarm(next.stub)
  }
  throw new Error('The alarms never come to rest')
}

// Clients

/** Tries again after a failure, with longer and longer pauses. */
async function insist<T>(attempt: () => Promise<T>): Promise<T> {
  let pause = ROOM_ACTION_INTERVAL_MS
  for (;;) {
    try {
      return await attempt()
    } catch (error) {
      if (pause > PEER_RETRY_DELAY_MS) throw error
      await passTime(pause)
      pause *= 2
    }
  }
}

/** A browser that does not give up: it reconnects, and repeats a request until it succeeds. */
class Client {
  room: TestSocket | null = null
  /** From the lobby, for the way into the room */
  private ticket: string | undefined

  private constructor(readonly player: Player) {}

  static async signIn(nickname: string): Promise<Client> {
    return new Client(await insist(() => Player.register(nickname)))
  }

  private async connect(): Promise<TestSocket> {
    if (this.room && !this.room.closed) return this.room
    const { ticket } = this
    this.ticket = undefined
    const socket = await this.player.connect(ROOM, ticket)
    await socket.until('the state or a refusal', () => socket.closed ?? socket.snapshots[0])
    if (socket.closed) throw new Error(`Refused with ${socket.closed.code}`)
    this.room = socket
    return socket
  }

  private async attempt(
    action: RoomAction,
    data: object | ((socket: TestSocket) => object) | undefined,
    requestId: string
  ): Promise<void> {
    const socket = await this.connect()
    const seen = socket.outcomes(requestId).length
    socket.post(action, typeof data === 'function' ? data(socket) : data, requestId)
    await socket.until(`a reply to ${action}`, () => {
      return socket.closed ?? socket.outcomes(requestId)[seen]
    })
    const outcome = socket.outcomes(requestId)[seen]
    if (outcome?.type === 'action_ack') return
    throw new Error(`${action} failed: ${outcome?.data.code ?? 'the connection was lost'}`)
  }

  request(...args: Parameters<Client['attempt']> extends [...infer A, string] ? A : never) {
    const requestId = newRequestId()
    return insist(() => this.attempt(...args, requestId))
  }

  private async askForPlace(data: Parameters<Player['enter']>[0]): Promise<void> {
    await passTime(ROOM_ACTION_INTERVAL_MS)
    const requestId = newRequestId()
    await insist(async () => {
      const answer = await this.player.enter(data, requestId)
      if (typeof answer === 'string') throw new Error(`Refused with ${answer}`)
      this.ticket = answer.ticket
    })
  }

  create(): Promise<void> {
    return this.askForPlace({ name: '房间', config: DEFAULT_ROOM_CONFIG })
  }

  reserve(): Promise<void> {
    return this.askForPlace({ roomId: ROOM })
  }

  enter(): Promise<TestSocket> {
    return insist(() => this.connect())
  }

  /** Leaves through the room or the lobby. A lost connection can mean that it has worked. */
  async leave(target: 'lobby' | 'room'): Promise<void> {
    await passTime(ROOM_ACTION_INTERVAL_MS)
    const requestId = newRequestId()
    this.ticket = undefined
    await insist(async () => {
      if ((await this.player.roomId()) === null) return
      if (target === 'room') return this.attempt('leave_room', undefined, requestId)
      const answer = await this.player.leave(requestId)
      if (answer !== 'ok') throw new Error(`Refused with ${answer}`)
    })
    if (target === 'room') await this.loseRoom()
  }

  /** Ends the connection to the room without a word. */
  async loseRoom(): Promise<void> {
    const socket = this.room
    this.room = null
    if (!socket) return
    if (!socket.closed) socket.close()
    await socket.untilClosed()
  }

  /** The room has sent everybody away. */
  async beSentAway(): Promise<void> {
    expect(await this.room!.untilClosed()).toEqual(CLOSE.ROOM_IDLE)
    this.room = null
  }

  place(row: number, col: number): Promise<void> {
    return this.request('place_stone', ({ state }) => {
      return { matchId: state.matchId, expectedRevision: state.revision, row, col }
    })
  }

  async signOut(): Promise<void> {
    await insist(async () => expect((await this.player.logout()).status).toBe(204))
    // A room that could not be told at once is told again.
    await passTime(PEER_RETRY_DELAY_MS)
    await this.room?.untilClosed()
    this.room = null
  }
}

// The state of both objects

const readLobby = () =>
  runInDurableObject(lobbyStub(), (_, { storage }) => ({
    memberships: storage.sql
      .exec<{ id: string; state: string }>('SELECT membership_id AS id, state FROM memberships')
      .toArray(),
    rooms: storage.sql
      .exec<{ status: string; players: number; spectators: number; listed: number }>(
        `SELECT status, player_count AS players, spectator_count AS spectators, listed FROM rooms`
      )
      .toArray()
  }))

const readRoom = () =>
  runInDurableObject(roomStub(ROOM), (_, { storage }) => {
    const { sql } = storage
    const tables = sql.exec("SELECT name FROM sqlite_master WHERE name = 'room'").toArray()
    if (tables.length === 0) return null
    const { document } = sql.exec<{ document: string }>('SELECT document FROM room').one()
    return JSON.parse(document) as RoomDocument
  })

/** Whoever is away is known to be away. Holds as soon as the room has had any event to notice it. */
async function checkPresence(clients: Client[]): Promise<void> {
  const present = clients.filter(client => client.room && !client.room.closed)
  if (present.length === 0) return
  // Not a valid frame, but an event.
  present[0]!.room!.sendRaw('{}')
  await present[0]!.request('send_chat', { text: '有人吗' })
  const room = (await readRoom())!
  const online = membersOf(room.game).filter(member => member.offlineUntil === null)
  expect(online.map(member => member.playerId).sort()).toEqual(
    present.map(client => client.player.playerId).sort()
  )
  const { host, opponent } = room.game
  for (const seat of [host, opponent]) {
    if (seat?.offlineUntil && !isPlaying(room.game)) expect(seat.isReady).toBe(false)
  }
}

/** Both sides know of the same visits, and none of them is waiting for the other. */
async function checkAgreement(): Promise<void> {
  const [lobby, room] = [await readLobby(), await readRoom()]
  const members = room ? membersOf(room.game) : []
  expect(lobby.memberships.map(({ id }) => id).sort()).toEqual(
    members.map(member => member.membershipId).sort()
  )
  expect(lobby.memberships.every(({ state }) => state === 'confirmed')).toBe(true)
  expect(members.every(member => member.offlineUntil === null)).toBe(true)
  if (!room) return expect(lobby.rooms).toEqual([])
  expect(members).not.toEqual([])
  const { host, opponent, spectators } = room.game
  expect(lobby.rooms).toEqual([
    {
      status: isPlaying(room.game) ? 'playing' : 'waiting',
      players: [host, opponent].filter(Boolean).length,
      spectators: spectators.length,
      listed: 1
    }
  ])
  const { sequence, acknowledged, released } = room.report
  expect([acknowledged, released]).toEqual([sequence, []])
}

// The scenario

/**
 * Plays the scenario up to the step in which the given write fails, and lets everybody finish that
 * step. Returns the statement that failed, or null if the scenario has fewer writes than that.
 */
async function playWithFailure(failing: number, isForgotten: boolean): Promise<string | null> {
  await reset()
  // Real time never catches up with the alarms, so only the test runs them.
  vi.setSystemTime(Date.now() + 24 * 60 * MINUTE)
  captureErrors()
  forceRoomCode(ROOM)
  const stranger = await Player.register('路人')
  let writes = 0
  const fault = await runInDurableObject(lobbyStub(), (_, ctx) => {
    keepHeartbeats(ctx)
    return failWrite(ctx.storage, () => ++writes === failing)
  })

  const clients: Client[] = []
  const [a, b] = [() => clients[0]!, () => clients[1]!]
  const steps: (() => Promise<unknown>)[] = [
    async () => clients.push(await Client.signIn('甲')),
    async () => clients.push(await Client.signIn('乙')),
    () => a().create(),
    () => a().enter(),
    () => b().reserve(),
    () => b().enter(),
    () => a().request('toggle_ready', { ready: true }),
    // Ready, but gone
    () => a().loseRoom(),
    () => checkPresence(clients),
    () => a().enter(),
    () => a().request('toggle_ready', { ready: true }),
    () => b().request('toggle_ready', { ready: true }),
    async () => {
      const { hostColor } = (await a().enter()).state
      const [black, white] = hostColor === 'black' ? [a(), b()] : [b(), a()]
      await black.place(7, 7)
      const socket = await white.enter()
      await socket.untilState('the first stone', ({ history }) => history.length === 1)
      await white.place(8, 8)
    },
    // Away for a moment during the match
    () => b().loseRoom(),
    () => checkPresence(clients),
    () => b().enter(),
    () => b().leave('room'),
    // A reservation that is given up, and one that runs out
    () => b().reserve(),
    () => b().leave('lobby'),
    () => b().reserve(),
    () => passTime(RESERVATION_TTL_MS + ROOM_ACTION_INTERVAL_MS),
    // Away for too long
    () => b().reserve(),
    () => b().enter(),
    () => b().loseRoom(),
    () => passTime(DISCONNECT_GRACE_MS + ROOM_ACTION_INTERVAL_MS),
    () => b().reserve(),
    () => b().enter(),
    // Both are there and begin a match, but nobody moves.
    () => a().request('toggle_ready', { ready: true }),
    () => b().request('toggle_ready', { ready: true }),
    async () => {
      await passTime(ROOM_IDLE_LIMIT_MS + PEER_RETRY_DELAY_MS)
      for (const client of clients) await client.beSentAway()
    },
    () => a().create(),
    () => a().enter(),
    () => b().reserve(),
    () => b().enter(),
    () => b().signOut(),
    () => a().leave('room'),
    // One room after another with the same code, which ends with nobody there to notice
    () => a().create(),
    () => a().enter(),
    () => a().loseRoom(),
    () => passTime(DISCONNECT_GRACE_MS + ROOM_ACTION_INTERVAL_MS),
    () => a().signOut()
  ]
  for (const [index, step] of steps.entries()) {
    await step().catch((error: unknown) => {
      throw new Error(`Step ${index + 1} after a failed "${fault.statement}"`, { cause: error })
    })
    if (fault.hasFired) break
  }
  // From here on nothing fails any more.
  fault.hasFired = true
  if (isForgotten) for (const stub of objects()) await evictDurableObject(stub)

  await checkPresence(clients)
  // A lost alarm of the lobby comes back with the next visitor.
  await stranger.verify()
  await passTime(3 * MINUTE)
  if (clients.some(client => client.room)) await checkAgreement()

  for (const client of clients) {
    await client.loseRoom()
  }
  await stranger.verify()
  await passTime(ROOM_CHECK_IN_INTERVAL_MS + WAITING_AUDIT_INTERVAL_MS)
  expect(await readLobby()).toEqual({ memberships: [], rooms: [] })
  expect(await readRoom()).toBeNull()
  expect(await alarmOf(roomStub(ROOM))).toBeNull()
  return fault.statement || null
}

it.each([
  ['', false],
  [', also when the objects hibernate right after it', true]
])('recovers from the failure of any single write%s', { timeout: 60_000 }, async (_, forgets) => {
  const failed: string[] = []
  for (let failing = 1; ; failing++) {
    const statement = await playWithFailure(failing, forgets).catch((error: unknown) => {
      throw new Error(`After the failure of write ${failing}`, { cause: error })
    })
    vi.restoreAllMocks()
    vi.useRealTimers()
    if (statement === null) break
    failed.push(statement)
  }
  // Every kind of write was among them.
  for (const kind of ['INTO sessions', 'INTO room ', 'CREATE TABLE', 'setAlarm', 'deleteAll']) {
    expect(failed.some(statement => statement.includes(kind))).toBe(true)
  }
})
