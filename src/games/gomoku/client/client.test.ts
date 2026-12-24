import { roomState, serverFrames } from '@shared/gomoku/fixtures'
import { CONNECTION_RENEWAL_MS } from '@shared/gomoku/limits'
import {
  DEFAULT_ROOM_CONFIG,
  type ErrorCode,
  type RoomStateView,
  type ServerFrame,
  type ServerFrameType
} from '@shared/gomoku/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeSocket } from '@/lib/realtime/fake-socket'
import { createGomokuClient } from './client'
import {
  createTicket,
  errorResponse,
  FakeServer,
  REGISTERED_ID,
  type FakeSession,
  type Route
} from './fake-server'
import type { ActionResult, ClientErrorCode, GomokuClient, GomokuEvent } from './types'

const START = new Date('2026-12-22T08:00:00Z').getTime()
const TAB_KEY = 'gomoku_tab'

const ROOM = roomState.id
const OTHER_ROOM = '654321'
const MATCH = roomState.matchId!
const OTHER_MATCH = '7d444840-9dc0-41d1-b245-5ffdce74fad2'
const MING = { playerId: roomState.host!.id, nickname: '小明' }
const HONG = { playerId: roomState.spectators[0].id, nickname: '小红' }
const LIST = serverFrames.room_list.data
const ENTRY_TICKET = createTicket(999)

const OK = { ok: true }
const failed = (code: ClientErrorCode) => ({ ok: false, code })

let server: FakeServer
let clients: GomokuClient[]

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  server = new FakeServer()
  clients = []
})

afterEach(async () => {
  for (const client of clients) client.dispose()
  await settle()
  const forgottenTimers = vi.getTimerCount()
  vi.restoreAllMocks()
  vi.useRealTimers()
  expect(forgottenTimers).toBe(0)
})

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const settle = () => pass(0)

/**
 * Without jitter, so the delays are exactly 500 ms, 1 s, 2 s and so on. Every client is in a tab of its
 * own, unless it gets the page of another one.
 */
function setup(session: FakeSession | null = null, page = { isOutdated: false }) {
  server.session = session
  const client = createGomokuClient({
    origin: 'https://games.test',
    fetch: server.fetch,
    createSocket: server.createSocket,
    random: () => 1,
    page
  })
  const events: GomokuEvent[] = []
  client.onEvent(event => events.push(event))
  clients.push(client)
  return { client, events, state: () => client.getState() }
}

function push<T extends ServerFrameType>(
  type: T,
  data: Extract<ServerFrame, { type: T }>['data'],
  socket = server.socket
) {
  socket.receive(JSON.stringify({ type, data }))
}

/** Accepts the socket that the client has just opened. */
async function accept(
  player: typeof MING,
  room: { roomId: string; role: RoomStateView['self']['role']; resumed: boolean }
): Promise<FakeSocket> {
  await settle()
  const { socket } = server
  expect(socket.readyState).toBe(WebSocket.CONNECTING)
  socket.open()
  push('authenticated', { ...serverFrames.authenticated.data, ...player, room })
  return socket
}

async function serveRoom(room: RoomStateView, { resumed = true, player = MING } = {}) {
  const socket = await accept(player, { roomId: room.id, role: room.self.role, resumed })
  push('room_state', room)
  await settle()
  return socket
}

async function inLobby() {
  const harness = setup({ ...MING, roomId: null })
  harness.client.start()
  await settle()
  expect(harness.state()).toMatchObject({ phase: 'lobby', connection: { status: 'synced' } })
  return harness
}

async function inRoom(room = playing()) {
  const harness = setup({ ...MING, roomId: room.id })
  harness.client.start()
  await serveRoom(room)
  return harness
}

interface SentFrame {
  action: string
  requestId: string
  data?: Record<string, unknown>
}

/** The requests on a socket, without the pings and the authentication. */
function frames(socket = server.socket): SentFrame[] {
  const sent = socket.sent.filter(text => text !== 'ping')
  return sent.slice(1).map(text => JSON.parse(text) as SentFrame)
}

const actions = (socket = server.socket) => frames(socket).map(({ action }) => action)
const lastFrame = () => frames().at(-1)!

/** The requests to enter or to leave a room, which the lobby takes over HTTP. */
const lobbyActions = () => server.lobbyRequests.map(({ action }) => action)
/** Those to the lobby first, and then those on any socket. */
const sentActions = () => [...lobbyActions(), ...server.sockets.flatMap(socket => actions(socket))]

async function ack({ requestId, action }: SentFrame) {
  push('action_ack', { requestId, action } as typeof serverFrames.action_ack.data)
  await settle()
}

async function reject(code: ErrorCode, { requestId }: SentFrame) {
  push('error_message', { code, message: code, requestId })
  await settle()
}

/** Answers the last request to the lobby. */
async function answer(response: Response) {
  server.answerLobbyRequest(response)
  await settle()
}

/** The lobby lets the player into a room. */
function admit(roomId = ROOM) {
  server.session!.roomId = roomId
  return answer(Response.json({ roomId, ticket: ENTRY_TICKET, expiresInMs: 30_000 }))
}

/** The lobby has ended the visit of the player. */
function release() {
  server.session!.roomId = null
  return answer(new Response(null, { status: 204 }))
}

const refuse = (code: ErrorCode) => answer(errorResponse(409, code))

/** Keeps the answers to this route back. The function that it returns sends the last one of them. */
function hold(route: Route): (response: Response) => void {
  let reply!: (response: Response) => void
  server.answers.set(route, () => new Promise(resolve => (reply = resolve)))
  return response => reply(response)
}

function track(call: Promise<ActionResult>): { result: ActionResult | 'pending' } {
  const tracked: { result: ActionResult | 'pending' } = { result: 'pending' }
  void call.then(result => (tracked.result = result))
  return tracked
}

/** 小明 has black, and it is their turn. */
function playing(changes: Partial<RoomStateView> = {}): RoomStateView {
  return {
    ...roomState,
    opponent: { ...roomState.opponent!, isOffline: false },
    retractPending: false,
    retractRequesterName: '',
    ...changes
  }
}

/** Nobody has played here yet. */
function waiting(changes: Partial<RoomStateView> = {}): RoomStateView {
  return playing({
    status: 'waiting',
    history: [],
    consecutiveGames: 0,
    matchId: null,
    matchPlayers: null,
    ...changes
  })
}

function withStone(room: RoomStateView, row: number, col: number): RoomStateView {
  return {
    ...room,
    history: [...room.history, { row, col, player: room.turn }],
    turn: room.turn === 'black' ? 'white' : 'black',
    revision: room.revision + 1
  }
}

function resigned(room: RoomStateView): RoomStateView {
  return { ...room, status: 'waiting', winner: 'white', revision: room.revision + 1 }
}

const chatLine = (id: string) => ({ ...serverFrames.chat_message.data, id })

/** Another tab with the same session is opened, or used again. */
const useOtherTab = () => localStorage.setItem(TAB_KEY, 'other-tab')
const closeOtherTab = () => localStorage.removeItem(TAB_KEY)

const goOffline = () => window.dispatchEvent(new Event('offline'))
const comeOnline = () => window.dispatchEvent(new Event('online'))
const setVisibility = (state: DocumentVisibilityState) => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
  document.dispatchEvent(new Event('visibilitychange'))
}
const becomeVisible = () => setVisibility('visible')
const becomeHidden = () => setVisibility('hidden')

describe('starting', () => {
  it('does nothing before start()', async () => {
    const { client, state } = setup({ ...MING, roomId: null })
    expect(createGomokuClient().getState().phase).toBe('starting')
    await pass(60_000)
    comeOnline()
    client.resume()
    client.dispose()
    await settle()
    expect(server.calls).toEqual([])
    expect(localStorage.length).toBe(0)
    expect(state().connection.status).toBe('idle')
  })

  it('asks for a name when there is no session', async () => {
    const { client, state, events } = setup()
    client.start()
    expect(state()).toMatchObject({ phase: 'starting', connection: { status: 'connecting' } })
    await settle()
    expect(state()).toMatchObject({
      phase: 'signed-out',
      connection: { status: 'idle', attempt: 0, retryAt: null },
      player: null
    })
    expect(server.calls).toEqual(['verify'])
    expect(server.sockets).toHaveLength(0)
    expect(events).toEqual([])
  })

  it('goes to the lobby with a session, and is synced with the first list', async () => {
    const { client, state, events } = setup({ ...MING, roomId: null })
    const reply = hold('rooms')
    client.start()
    await settle()
    expect(state()).toMatchObject({
      phase: 'lobby',
      connection: { status: 'connecting' },
      player: MING,
      rooms: null
    })

    reply(Response.json({ playerId: MING.playerId, rooms: LIST }))
    await settle()
    expect(state()).toMatchObject({ connection: { status: 'synced' }, rooms: LIST })
    expect(server.calls).toEqual(['verify', 'rooms'])
    expect(server.sockets).toHaveLength(0)
    expect(events).toEqual([])
  })

  it.each([
    ['a running match', playing()],
    ['a finished match', resigned(playing())]
  ])('returns to its room with %s and announces nothing', async (_, room) => {
    const { client, state, events } = setup({ ...MING, roomId: ROOM })
    client.start()
    await settle()
    expect(server.socket.url).toBe(`wss://games.test/ws/gomoku?roomId=${ROOM}`)
    expect(state()).toMatchObject({ phase: 'starting', enteringRoomId: ROOM, room: null })

    const socket = await serveRoom(room)
    expect(JSON.parse(socket.sent[0])).toEqual({
      action: 'authenticate',
      data: { protocolVersion: 2, ticket: createTicket(2) }
    })
    expect(server.calls).toEqual(['verify', `ticket ${ROOM}`])
    expect(state()).toMatchObject({
      phase: 'room',
      connection: { status: 'synced' },
      enteringRoomId: null,
      room
    })
    expect(events).toEqual([])
  })

  it('shows the lobby when its room is out of reach, and can give the room up there', async () => {
    const { client, state, events } = setup({ ...MING, roomId: ROOM })
    client.start()
    await settle()
    server.socket.drop()
    expect(state()).toMatchObject({ phase: 'lobby', enteringRoomId: ROOM })

    const leaving = track(client.leaveRoom())
    await settle()
    expect(lobbyActions()).toEqual(['leave_room'])
    await release()
    expect(leaving.result).toEqual(OK)
    expect(state()).toMatchObject({ phase: 'lobby', enteringRoomId: null })
    expect(events).toEqual([])
  })

  it('says so when the room is gone by the time it gets there', async () => {
    const { client, state, events } = setup({ ...MING, roomId: ROOM })
    client.start()
    await settle()
    server.session!.roomId = null
    server.socket.drop(4004)
    await pass(500)
    expect(state()).toMatchObject({ phase: 'lobby', enteringRoomId: null })
    expect(events).toEqual([{ type: 'room_lost', code: 'ROOM_UNAVAILABLE' }])
  })

  it('survives the start, dispose, start of React StrictMode', async () => {
    const { client, state, events } = setup({ ...MING, roomId: ROOM })
    client.start()
    client.dispose()
    client.start()
    await serveRoom(playing())
    expect(server.sockets).toHaveLength(1)
    expect(state()).toMatchObject({ phase: 'room', connection: { status: 'synced' } })
    expect(events).toEqual([])

    // The first run no longer listens to the page, so one event starts one attempt.
    server.calls.length = 0
    server.socket.drop()
    comeOnline()
    await settle()
    expect(server.calls).toEqual([`ticket ${ROOM}`])
  })

  it('takes no late reply over into the next run', async () => {
    const { client, state } = setup()
    client.start()
    await settle()
    const registering = track(client.register('小明'))
    client.dispose()
    await settle()
    expect(registering.result).toEqual(failed('NOT_CONNECTED'))
    expect(state()).toMatchObject({ phase: 'starting', connection: { status: 'idle' } })
    expect(server.calls).toEqual(['verify', 'register'])
  })

  it.each<[string, () => FakeSession | null, (client: GomokuClient) => unknown, () => Response]>([
    ['verify', () => ({ ...MING, roomId: ROOM }), () => {}, () => Response.json({ valid: false })],
    [
      'ticket',
      () => ({ ...MING, roomId: ROOM }),
      () => {},
      () => errorResponse(401, 'INVALID_SESSION')
    ],
    [
      'rooms',
      () => ({ ...MING, roomId: null }),
      () => {},
      () => Response.json({ playerId: MING.playerId, rooms: LIST })
    ],
    [
      'enter',
      () => ({ ...MING, roomId: null }),
      client => client.joinRoom(ROOM),
      () => Response.json({ roomId: ROOM, ticket: ENTRY_TICKET, expiresInMs: 30_000 })
    ],
    [
      'register',
      () => null,
      client => client.register('小明'),
      () => Response.json({ playerId: REGISTERED_ID, nickname: '小明' })
    ],
    [
      'logout',
      () => ({ ...MING, roomId: null }),
      client => client.signOut(),
      () => new Response(null, { status: 204 })
    ]
  ])('ignores the answer to %s that arrives together with dispose()', async (...row) => {
    const [route, session, act, answer] = row
    const { client, state, events } = setup(session())
    const reply = hold(route as Route)
    client.start()
    await settle()
    const call = act(client)
    reply(answer())
    client.dispose()
    await settle()
    expect(state()).toMatchObject({ phase: 'starting', connection: { status: 'idle' } })
    expect(events).toEqual([])
    if (call) expect(await call).toEqual(failed('NOT_CONNECTED'))
  })

  it('starts only once', async () => {
    const { client } = setup()
    client.start()
    client.start()
    await settle()
    expect(server.calls).toEqual(['verify'])
  })

  it('leaves nothing behind when it is disposed, and can start again', async () => {
    const { client, state } = await inRoom()
    const { socket } = server
    const calls = [client.setReady(true), client.leaveRoom()]
    client.dispose()
    expect(await Promise.all(calls)).toEqual([failed('NOT_CONNECTED'), failed('NOT_CONNECTED')])
    expect(socket.isOpen).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(state()).toMatchObject({ phase: 'starting', player: null, room: null })
    await pass(60_000)
    expect(server.sockets).toHaveLength(1)

    client.start()
    await serveRoom(playing())
    expect(state().phase).toBe('room')
  })

  it('stops listening to the page when it is disposed', async () => {
    const added = [vi.spyOn(window, 'addEventListener'), vi.spyOn(document, 'addEventListener')]
    const { client } = await inLobby()
    client.dispose()
    const signals = added.flatMap(({ mock }) =>
      mock.calls.map(([, , options]) => (options as AddEventListenerOptions | undefined)?.signal)
    )
    expect(signals).not.toEqual([])
    expect(signals.filter(signal => !signal?.aborted)).toEqual([])
  })
})

describe('the session', () => {
  async function signedOut() {
    const harness = setup()
    harness.client.start()
    await settle()
    server.calls.length = 0
    return harness
  }

  it('registers and goes to the lobby', async () => {
    const { client, state } = await signedOut()
    expect(await client.register('  小 \u202e 明  ')).toEqual(OK)
    expect(state()).toMatchObject({
      phase: 'lobby',
      player: { playerId: REGISTERED_ID, nickname: '小 明' }
    })
    await settle()
    expect(state().connection.status).toBe('synced')
    expect(server.calls).toEqual(['register', 'rooms'])
  })

  it('registers once however often it is asked', async () => {
    const { client } = await signedOut()
    const calls = [client.register('小明'), client.register('小明')]
    expect(await Promise.all(calls)).toEqual([OK, OK])
    expect(server.calls.filter(call => call === 'register')).toHaveLength(1)
  })

  it('refuses an empty name by itself, and any name while signed in', async () => {
    const { client } = await signedOut()
    expect(await client.register(' \u200b ')).toEqual(failed('INVALID_NICKNAME'))
    expect(server.calls).toEqual([])

    const lobby = await inLobby()
    expect(await lobby.client.register('小明')).toEqual(failed('NOT_CONNECTED'))
  })

  it('signs out without announcing it, and can register again', async () => {
    const { client, state, events } = await inRoom()
    const { socket } = server
    const ready = track(client.setReady(true))
    expect(await client.signOut()).toEqual(OK)
    await settle()
    expect(ready.result).toEqual(failed('NOT_CONNECTED'))
    expect(socket.isOpen).toBe(false)
    expect(state()).toMatchObject({ phase: 'signed-out', player: null, room: null, chat: [] })
    expect(events).toEqual([])
    expect(await client.signOut()).toEqual(OK)

    expect(await client.register('小明')).toEqual(OK)
    await settle()
    expect(state().connection.status).toBe('synced')
  })

  it.each([
    ['its socket is closed', 'room', inRoom, (): void => server.socket.drop(4006)],
    ['the list of rooms is refused', 'lobby', inLobby, (): void => void (server.session = null)]
  ] as const)('waits for the reply to a logout, even if %s first', async (_, phase, enter, end) => {
    const { client, state, events } = await enter()
    const reply = hold('logout')
    const signingOut = track(client.signOut())
    end()
    await pass(5_000)
    // The reply clears the cookie. A registration before it would lose its new one.
    expect(state().phase).toBe(phase)
    expect(signingOut.result).toBe('pending')

    // Whatever has happened since, another click waits for the same reply.
    useOtherTab()
    closeOtherTab()
    const again = track(client.signOut())
    await settle()
    expect(again.result).toBe('pending')
    expect(state().connection.status).toBe('idle')

    reply(new Response(null, { status: 204 }))
    await settle()
    expect(signingOut.result).toEqual(OK)
    expect(again.result).toEqual(OK)
    expect(server.calls.filter(call => call === 'logout')).toHaveLength(1)
    expect(state().phase).toBe('signed-out')
    expect(events).toEqual([])
  })

  it('is signed out when the server has ended the session but the reply got lost', async () => {
    const { client, state } = await inRoom()
    server.answers.set('logout', () => new Promise(() => {}))
    const signingOut = track(client.signOut())
    server.socket.drop(4006)
    await pass(10_000)
    expect(signingOut.result).toEqual(OK)
    expect(state().phase).toBe('signed-out')
  })

  it('sends nothing more after a registration that was refused as outdated', async () => {
    const { client, state } = await signedOut()
    server.answers.set('register', () => errorResponse(400, 'PROTOCOL_MISMATCH'))
    expect(await client.register('小明')).toEqual(failed('PROTOCOL_MISMATCH'))
    const outdated = { phase: 'signed-out', connection: { status: 'outdated' } }
    expect(state()).toMatchObject(outdated)

    server.answers.clear()
    server.calls.length = 0
    // Not even to ask whose session it is by now.
    useOtherTab()
    expect(await client.register('小明')).toEqual(failed('PROTOCOL_MISMATCH'))
    expect(await client.signOut()).toEqual(failed('PROTOCOL_MISMATCH'))
    void client.leaveRoom()
    client.resume()
    client.start()
    goOffline()
    comeOnline()
    becomeVisible()
    await pass(60_000)
    expect(server.calls).toEqual([])
    expect(server.sockets).toHaveLength(0)
    expect(state()).toMatchObject(outdated)
  })

  it.each([
    ['outdated', 4005, 'outdated', failed('PROTOCOL_MISMATCH')],
    ['replaced', 4002, 'idle', OK]
  ])(
    'signs out a page that was %s before the logout was answered',
    async (_, closeCode, status, registration) => {
      const { client, state } = await inRoom()
      const reply = hold('logout')
      const signingOut = track(client.signOut())
      server.socket.drop(closeCode)
      reply(new Response(null, { status: 204 }))
      await settle()
      expect(signingOut.result).toEqual(OK)
      expect(state()).toMatchObject({ phase: 'signed-out', player: null, connection: { status } })
      expect(await client.register('小明')).toEqual(registration)
    }
  )

  it.each([
    ['closes the socket with 4006', () => server.socket.drop(4006)],
    [
      'refuses a ticket',
      () => {
        server.session = null
        server.socket.drop()
      }
    ],
    [
      'answers a request with INVALID_SESSION',
      () => {
        server.session = null
        void reject('INVALID_SESSION', lastFrame())
      }
    ]
  ])('announces the end of the session when the server %s', async (_, end) => {
    const { client, state, events } = await inRoom()
    const ready = track(client.setReady(true))
    end()
    await pass(500)
    expect(state()).toMatchObject({
      phase: 'signed-out',
      connection: { status: 'idle' },
      player: null,
      room: null
    })
    expect(events).toEqual([{ type: 'signed_out' }])
    expect(ready.result).toEqual(failed('INVALID_SESSION'))
    await pass(60_000)
    expect(server.sockets).toHaveLength(1)
  })

  describe.each([
    ['429', () => errorResponse(429, 'RATE_LIMITED'), 'RATE_LIMITED', 15_000],
    ['a 429 page', () => new Response('<html>', { status: 429 }), 'RATE_LIMITED', 15_000],
    ['500', () => errorResponse(500, 'INTERNAL_ERROR'), 'INTERNAL_ERROR', 500],
    ['503', () => errorResponse(503, 'INTERNAL_ERROR'), 'INTERNAL_ERROR', 500],
    ['a 502 page', () => new Response('<html>', { status: 502 }), 'NETWORK_ERROR', 500],
    ['the login page of a network', () => new Response('<html>'), 'NETWORK_ERROR', 500],
    ['no answer at all', () => Promise.reject(new TypeError()), 'NETWORK_ERROR', 500]
  ] satisfies [string, () => Response | Promise<Response>, ClientErrorCode, number][])(
    'answered with %s',
    (_, answer, code, delay) => {
      it('reports it for a registration and stays signed out', async () => {
        const { client, state } = await signedOut()
        server.answers.set('register', answer)
        expect(await client.register('小明')).toEqual(failed(code))
        expect(state()).toMatchObject({ phase: 'signed-out', connection: { status: 'idle' } })

        server.answers.clear()
        expect(await client.register('小明')).toEqual(OK)
      })

      it('verifies again later and signs nobody out', async () => {
        const { client, state, events } = setup({ ...MING, roomId: null })
        server.answers.set('verify', answer)
        client.start()
        await settle()
        expect(state()).toMatchObject({
          phase: 'starting',
          connection: { status: 'waiting', attempt: 1, retryAt: START + delay }
        })
        server.answers.clear()
        await pass(delay)
        expect(state().connection).toEqual({ status: 'synced', attempt: 0, retryAt: null })
        expect(events).toEqual([])
      })

      it('asks for another ticket later and keeps the board on screen', async () => {
        const { state, events } = await inRoom()
        server.answers.set('ticket', answer)
        server.socket.drop()
        await pass(500)
        expect(state()).toMatchObject({
          phase: 'room',
          connection: { status: 'waiting', attempt: 2 }
        })
        const wait = state().connection.retryAt! - Date.now()
        expect(wait).toBe(delay === 500 ? 1_000 : delay)

        server.answers.clear()
        await pass(wait)
        await serveRoom(playing())
        expect(state().connection.status).toBe('synced')
        expect(events).toEqual([])
      })

      it('reports it for a logout and stays signed in', async () => {
        const { client, state } = await inLobby()
        server.answers.set('logout', answer)
        expect(await client.signOut()).toEqual(failed(code))
        expect(state()).toMatchObject({ phase: 'lobby', connection: { status: 'synced' } })

        server.answers.clear()
        expect(await client.signOut()).toEqual(OK)
      })
    }
  )

  it('gives up on an HTTP request after 10 s', async () => {
    const { client, state } = setup({ ...MING, roomId: null })
    server.answers.set('verify', () => new Promise(() => {}))
    client.start()
    await pass(9_999)
    expect(state().connection.status).toBe('connecting')
    await pass(1)
    expect(state().connection.status).toBe('waiting')
  })

  it('connects at once after a registration, whatever has failed before it', async () => {
    const { client, state } = setup()
    server.answers.set('verify', () => errorResponse(429, 'RATE_LIMITED'))
    client.start()
    await pass(20_000)
    expect(state().connection).toMatchObject({ status: 'waiting', attempt: 2 })
    server.answers.clear()
    await pass(15_000)
    expect(state().phase).toBe('signed-out')
    server.answers.set('register', () => errorResponse(429, 'RATE_LIMITED'))
    expect(await client.register('小明')).toEqual(failed('RATE_LIMITED'))
    server.answers.clear()

    expect(await client.register('小明')).toEqual(OK)
    expect(state().connection).toEqual({ status: 'connecting', attempt: 0, retryAt: null })
    await settle()
    expect(state().connection).toEqual({ status: 'synced', attempt: 0, retryAt: null })

    // Nothing of the earlier failures is left that could cut this connection off.
    server.calls.length = 0
    await pass(60_000)
    expect(new Set(server.calls)).toEqual(new Set(['rooms']))
    void client.createRoom('房间')
    expect(state().pendingActions).toEqual(new Set(['create_room']))
    expect(lobbyActions()).toEqual(['create_room'])
  })
})

describe('the list of rooms', () => {
  const MINUTE = 60_000

  it('is looked at less and less often while nothing changes there', async () => {
    const { state } = await inLobby()
    const { rooms } = state()
    server.calls.length = 0
    await pass(5_000)
    expect(server.calls).toEqual(['rooms'])
    // An equal list is no reason to draw the page again.
    expect(state().rooms).toBe(rooms)
    await pass(9 * MINUTE)
    server.calls.length = 0
    await pass(MINUTE)
    expect(server.calls).toEqual(['rooms', 'rooms'])

    // A change is worth a closer look: the next ones come after 5, 7.5 and 11.25 s.
    server.rooms = []
    server.calls.length = 0
    await pass(MINUTE / 2)
    expect(state().rooms).toEqual([])
    expect(server.calls).toHaveLength(4)
  })

  it.each(['pointerdown', 'pointermove', 'keydown', 'wheel'])(
    'is looked at again soon after a %s',
    async type => {
      await inLobby()
      // The next time would be in 26 seconds.
      await pass(9 * MINUTE + 40_000)
      server.calls.length = 0
      document.body.dispatchEvent(new Event(type, { bubbles: true }))
      await pass(5_000)
      expect(server.calls).toEqual(['rooms'])
    }
  )

  it('is refreshed when the player asks', async () => {
    const { client, state } = await inLobby()
    server.rooms = []
    expect(await client.refreshRooms()).toEqual(OK)
    expect(state().rooms).toEqual([])
    expect(await client.refreshRooms()).toEqual(OK)
    expect(server.calls).toEqual(['verify', 'rooms', 'rooms', 'rooms'])

    client.dispose()
    const room = await inRoom()
    expect(await room.client.refreshRooms()).toEqual(failed('NOT_CONNECTED'))
  })

  it.each([
    ['429', () => errorResponse(429, 'RATE_LIMITED'), 'RATE_LIMITED', 'synced'],
    ['500', () => errorResponse(500, 'INTERNAL_ERROR'), 'NOT_CONNECTED', 'waiting'],
    ['a 404 page', () => new Response('<html>', { status: 404 }), 'NOT_CONNECTED', 'waiting'],
    ['a login page', () => new Response('<html>'), 'NOT_CONNECTED', 'waiting'],
    ['no answer', () => Promise.reject(new TypeError()), 'NOT_CONNECTED', 'waiting']
  ] as const)('stays on the page when refreshing it brings %s', async (_, reply, code, status) => {
    const { client, state, events } = await inLobby()
    server.answers.set('rooms', reply)
    expect(await client.refreshRooms()).toEqual(failed(code))
    expect(state()).toMatchObject({ phase: 'lobby', rooms: LIST, connection: { status } })
    expect(events).toEqual([])
  })

  it('keeps nobody from playing when it is refused', async () => {
    const { client } = await inLobby()
    server.answers.set('rooms', () => errorResponse(429, 'RATE_LIMITED'))
    await pass(5_000)
    const joining = track(client.joinRoom(ROOM))
    const refreshing = track(client.refreshRooms())
    hold('rooms')
    void client.refreshRooms()
    await admit()
    await serveRoom(playing(), { resumed: false })
    expect(joining.result).toEqual(OK)
    // The player has asked for something else meanwhile, so this is not worth a word.
    expect(refreshing.result).toEqual(failed('CANCELLED'))
  })

  it('tells the page that the session is over', async () => {
    const { state, events } = await inLobby()
    server.session = null
    server.calls.length = 0
    await pass(5_000)
    expect(server.calls).toEqual(['rooms', 'verify'])
    expect(state()).toMatchObject({ phase: 'signed-out', player: null, rooms: null })
    expect(events).toEqual([{ type: 'signed_out' }])
  })

  it.each([
    ['a newer', 400, 'PROTOCOL_MISMATCH'],
    ['an older', 404, 'NOT_FOUND']
  ] as const)('tells the page to stop for good when %s Worker answers', async (_, status, code) => {
    const { client, state } = await inLobby()
    for (const route of ['rooms', 'enter'] as const) {
      server.answers.set(route, () => errorResponse(status, code))
    }
    await pass(5_000)
    expect(state()).toMatchObject({ phase: 'lobby', connection: { status: 'outdated' } })
    server.calls.length = 0
    comeOnline()
    becomeVisible()
    expect(await client.joinRoom(ROOM)).toEqual(failed('NOT_CONNECTED'))
    await pass(MINUTE)
    expect(server.calls).toEqual([])
  })

  it('tells it to stop as well when an older Worker is asked for a place first', async () => {
    const { client, state } = await inLobby()
    for (const route of ['rooms', 'enter'] as const) {
      server.answers.set(route, () => errorResponse(404, 'NOT_FOUND'))
    }
    const joining = track(client.joinRoom(ROOM))
    await pass(500)
    expect(joining.result).toEqual(failed('PROTOCOL_MISMATCH'))
    expect(state().connection.status).toBe('outdated')
  })

  it('is left to another tab that has taken over', async () => {
    const { state } = await inLobby()
    useOtherTab()
    server.calls.length = 0
    await pass(5_000)
    expect(server.calls).toEqual([])
    expect(state()).toMatchObject({ phase: 'lobby', connection: { status: 'replaced' } })
  })

  it('is not asked for without a pause by a server that contradicts itself', async () => {
    const { state } = await inLobby()
    server.answers.set('rooms', () => errorResponse(401, 'INVALID_SESSION'))
    server.calls.length = 0
    await pass(MINUTE)
    expect(state()).toMatchObject({ phase: 'lobby', connection: { status: 'waiting' } })
    expect(server.calls.length).toBeLessThan(20)
  })
})

describe('entering a room', () => {
  it('creates one and stays in the lobby until its first snapshot', async () => {
    const { client, state, events } = await inLobby()
    const creating = track(client.createRoom('  新  房间 ', { colorMode: 'random' }))
    expect(state().pendingActions).toEqual(new Set(['create_room']))
    expect(server.lobbyRequests).toEqual([
      {
        action: 'create_room',
        requestId: expect.any(String) as string,
        playerId: MING.playerId,
        data: { name: '新 房间', config: { ...DEFAULT_ROOM_CONFIG, colorMode: 'random' } }
      }
    ])

    await admit()
    expect(state()).toMatchObject({
      phase: 'lobby',
      enteringRoomId: ROOM,
      room: null,
      connection: { status: 'connecting' }
    })
    expect(creating.result).toBe('pending')

    const room = waiting()
    const socket = await serveRoom(room, { resumed: false })
    // The ticket has come with the place, so nobody had to ask for one.
    expect(server.calls).toEqual(['verify', 'rooms', 'enter'])
    expect(JSON.parse(socket.sent[0])).toMatchObject({ data: { ticket: ENTRY_TICKET } })
    expect(creating.result).toEqual(OK)
    expect(state()).toMatchObject({
      phase: 'room',
      enteringRoomId: null,
      room,
      rooms: null,
      pendingActions: new Set()
    })
    expect(events).toEqual([])
  })

  it('names a room after the player when the name is empty', async () => {
    const { client } = await inLobby()
    void client.createRoom(' ')
    expect(server.lobbyRequests).toMatchObject([{ data: { name: '小明的房间' } }])
  })

  it('joins one', async () => {
    const { client, state } = await inLobby()
    const joining = track(client.joinRoom(ROOM))
    expect(state().pendingActions).toEqual(new Set(['join_room']))
    expect(server.lobbyRequests).toMatchObject([{ action: 'join_room', data: { roomId: ROOM } }])
    await admit()
    await serveRoom(playing(), { resumed: false })
    expect(joining.result).toEqual(OK)
    expect(state().phase).toBe('room')
  })

  it.each(['ROOM_NOT_FOUND', 'ROOM_CAPACITY_REACHED', 'RATE_LIMITED'] as const)(
    'stays in the lobby when the lobby answers %s, and looks at the list again',
    async code => {
      const { client, state } = await inLobby()
      const joining = track(client.joinRoom(ROOM))
      server.rooms = []
      await refuse(code)
      expect(joining.result).toEqual(failed(code))
      expect(state()).toMatchObject({
        phase: 'lobby',
        connection: { status: 'synced' },
        rooms: [],
        enteringRoomId: null,
        pendingActions: new Set()
      })
      expect(server.calls).toEqual(['verify', 'rooms', 'enter', 'rooms'])
      expect(server.sockets).toHaveLength(0)
    }
  )

  it('refuses at once while it is not synced, or already entering or leaving', async () => {
    const { client } = setup({ ...MING, roomId: null })
    const reply = hold('rooms')
    client.start()
    await settle()
    expect(await client.createRoom('房间')).toEqual(failed('NOT_CONNECTED'))
    server.answers.clear()
    reply(Response.json({ playerId: MING.playerId, rooms: LIST }))
    await settle()
    expect(await client.joinRoom('12')).toEqual(failed('INVALID_PAYLOAD'))

    void client.createRoom('房间')
    expect(await client.joinRoom(ROOM)).toEqual(failed('NOT_CONNECTED'))
    void client.leaveRoom()
    expect(await client.joinRoom(ROOM)).toEqual(failed('NOT_CONNECTED'))
    expect(lobbyActions()).toEqual(['create_room'])
  })

  it('goes to the room the player turns out to be in already', async () => {
    const { client, state } = await inLobby()
    const joining = track(client.joinRoom(ROOM))
    server.session!.roomId = OTHER_ROOM
    await refuse('ALREADY_IN_ROOM')
    expect(joining.result).toEqual(failed('ALREADY_IN_ROOM'))
    expect(server.calls.slice(-2)).toEqual(['verify', `ticket ${OTHER_ROOM}`])
    await serveRoom(waiting({ id: OTHER_ROOM }))
    expect(state().room?.id).toBe(OTHER_ROOM)
  })

  it.each([
    ['nothing', () => Promise.reject(new TypeError())],
    ['a broken page', () => new Response('<html>', { status: 502 })],
    ['an error', () => errorResponse(500, 'INTERNAL_ERROR')]
  ])('repeats a request that was answered with %s, under the same id', async (_, fail) => {
    const { client, state } = await inLobby()
    server.answers.set('enter', fail)
    const creating = track(client.createRoom('房间'))
    await settle()
    expect(state()).toMatchObject({
      connection: { status: 'waiting', attempt: 1 },
      pendingActions: new Set(['create_room'])
    })
    server.answers.clear()
    await pass(500)
    expect(server.calls).toEqual(['verify', 'rooms', 'enter', 'rooms', 'enter'])
    const [first, second] = server.lobbyRequests
    expect(second).toEqual(first)

    await admit()
    await serveRoom(waiting(), { resumed: false })
    expect(creating.result).toEqual(OK)
  })

  it('repeats it as well when the network breaks before the answer', async () => {
    const { client } = await inLobby()
    const joining = track(client.joinRoom(ROOM))
    goOffline()
    await pass(500)
    const [first, second] = server.lobbyRequests
    expect(second).toEqual(first)
    await admit()
    await serveRoom(waiting(), { resumed: false })
    expect(joining.result).toEqual(OK)
    expect(server.lobbyRequests).toHaveLength(2)
  })

  it('needs no reply when verify already names the room', async () => {
    const { client, state } = await inLobby()
    const creating = track(client.createRoom('房间'))
    server.session!.roomId = ROOM
    await refuse('INVALID_SESSION')
    await pass(500)
    expect(state().enteringRoomId).toBe(ROOM)
    await serveRoom(waiting(), { resumed: false })
    expect(creating.result).toEqual(OK)
    expect(sentActions()).toEqual(['create_room'])
  })

  it('is repeated as well when verify finds no room yet', async () => {
    const { client, state } = await inLobby()
    const joining = track(client.joinRoom(ROOM))
    await refuse('INVALID_SESSION')
    await pass(500)
    expect(server.calls.slice(-3)).toEqual(['verify', 'rooms', 'enter'])
    expect(joining.result).toBe('pending')
    expect(state().pendingActions).toEqual(new Set(['join_room']))
    const [first, second] = server.lobbyRequests
    expect(second).toEqual(first)
  })

  it('fails when verify finds the player in another room, and goes there', async () => {
    const { client, state } = await inLobby()
    const joining = track(client.joinRoom(ROOM))
    server.session!.roomId = OTHER_ROOM
    await refuse('INVALID_SESSION')
    await pass(500)
    expect(joining.result).toEqual(failed('ALREADY_IN_ROOM'))
    await serveRoom(waiting({ id: OTHER_ROOM }))
    expect(state().room?.id).toBe(OTHER_ROOM)
  })

  it('asks where the player is when the lobby never answers', async () => {
    const { client, state } = await inLobby()
    const creating = track(client.createRoom('房间'))
    server.session!.roomId = ROOM
    await pass(14_999)
    // An HTTP request ends after 10 s, so there was another one.
    expect(lobbyActions()).toEqual(['create_room', 'create_room'])
    expect(creating.result).toBe('pending')
    await pass(1)
    expect(creating.result).toEqual(failed('TIMEOUT'))
    expect(server.calls.slice(-2)).toEqual(['verify', `ticket ${ROOM}`])
    await serveRoom(waiting(), { resumed: false })
    expect(state().phase).toBe('room')
  })

  it('asks as well when only the repeated request was refused for the rate', async () => {
    const { client, state } = await inLobby()
    const joining = track(client.joinRoom(ROOM))
    goOffline()
    await pass(500)
    // The first one had worked. The limit applies before the lobby can say so.
    server.session!.roomId = ROOM
    await answer(errorResponse(429, 'RATE_LIMITED'))
    expect(joining.result).toEqual(failed('TIMEOUT'))
    expect(server.calls.slice(-2)).toEqual(['verify', `ticket ${ROOM}`])
    await serveRoom(waiting(), { resumed: false })
    expect(state().phase).toBe('room')
  })

  it('returns to the lobby with the reason when the room turns the player away', async () => {
    const { client, state, events } = await inLobby()
    const joining = track(client.joinRoom(ROOM))
    await admit()
    server.socket.open()
    push('error_message', { code: 'ROOM_CAPACITY_REACHED', message: '', action: 'authenticate' })
    server.session!.roomId = null
    server.socket.drop(4004)
    await pass(500)
    expect(joining.result).toEqual(failed('ROOM_CAPACITY_REACHED'))
    expect(state()).toMatchObject({
      phase: 'lobby',
      connection: { status: 'synced' },
      enteringRoomId: null,
      pendingActions: new Set()
    })
    // The result has said it already.
    expect(events).toEqual([])
  })

  it('returns to the lobby when the place is gone before the second attempt', async () => {
    const { client, state, events } = await inLobby()
    const joining = track(client.joinRoom(ROOM))
    await admit()
    server.session!.roomId = null
    server.socket.drop()
    await pass(500)
    expect(server.calls.at(-1)).toBe(`ticket ${ROOM}`)
    await pass(1_000)
    expect(joining.result).toEqual(failed('NOT_ROOM_MEMBER'))
    expect(state()).toMatchObject({ phase: 'lobby', connection: { status: 'synced' } })
    expect(events).toEqual([])
  })

  it('keeps trying while the room is out of reach, with a new ticket each time', async () => {
    const { client, state } = await inLobby()
    const joining = track(client.joinRoom(ROOM))
    await admit()
    server.calls.length = 0
    server.socket.drop()
    await pass(500)
    server.socket.drop()
    expect(server.calls).toEqual([`ticket ${ROOM}`])
    expect(state()).toMatchObject({ enteringRoomId: ROOM, connection: { status: 'waiting' } })
    await pass(1_000)
    expect(joining.result).toBe('pending')
    await serveRoom(playing(), { resumed: false })
    expect(joining.result).toEqual(OK)
  })

  describe('and cancelling it', () => {
    it('leaves only after the lobby has answered, or the entry would win', async () => {
      const { client, state } = await inLobby()
      const joining = track(client.joinRoom(ROOM))
      const leaving = track(client.leaveRoom())
      await settle()
      expect(joining.result).toEqual(failed('CANCELLED'))
      expect(lobbyActions()).toEqual(['join_room'])

      await admit()
      expect(server.lobbyRequests.at(-1)).toEqual({
        action: 'leave_room',
        requestId: expect.any(String) as string,
        playerId: MING.playerId
      })
      expect(leaving.result).toBe('pending')
      await release()
      expect(leaving.result).toEqual(OK)
      expect(state()).toMatchObject({ phase: 'lobby', enteringRoomId: null })
      expect(state().pendingActions.size).toBe(0)
      expect(lobbyActions()).toEqual(['join_room', 'leave_room'])
      expect(server.sockets).toHaveLength(0)
    })

    it('has nothing to undo when the lobby has refused the entry', async () => {
      const { client } = await inLobby()
      void client.createRoom('房间')
      const leaving = track(client.leaveRoom())
      await refuse('ROOM_LIMIT_REACHED')
      expect(leaving.result).toEqual(OK)
      expect(lobbyActions()).toEqual(['create_room'])
    })

    it('goes back to the lobby from the way to the room', async () => {
      const { client, state, events } = await inLobby()
      const joining = track(client.joinRoom(ROOM))
      await admit()
      const roomSocket = server.socket
      const leaving = track(client.leaveRoom())
      expect(state()).toMatchObject({ phase: 'lobby', enteringRoomId: null })
      await settle()
      expect(roomSocket.readyState).toBe(WebSocket.CLOSED)
      expect(joining.result).toEqual(failed('CANCELLED'))
      expect(lobbyActions()).toEqual(['join_room', 'leave_room'])
      await release()
      expect(leaving.result).toEqual(OK)
      expect(events).toEqual([])
    })

    it('goes through with it when the connection breaks in between', async () => {
      const { client } = await inLobby()
      void client.joinRoom(ROOM)
      const leaving = track(client.leaveRoom())
      goOffline()
      await pass(500)
      const [first, second] = server.lobbyRequests
      expect(second).toEqual(first)
      await admit()
      expect(lobbyActions()).toEqual(['join_room', 'join_room', 'leave_room'])
      await refuse('NOT_ROOM_MEMBER')
      expect(leaving.result).toEqual(OK)
    })

    it('stays on course when verify names the room before the lobby has answered', async () => {
      const { client, state } = await inLobby()
      void client.joinRoom(ROOM)
      const leaving = track(client.leaveRoom())
      server.session!.roomId = ROOM
      await refuse('INVALID_SESSION')
      await pass(500)
      expect(state().enteringRoomId).toBeNull()
      expect(lobbyActions()).toEqual(['join_room', 'join_room'])
      await admit()
      await release()
      expect(leaving.result).toEqual(OK)
    })

    it('ends at once when verify finds the player in another room, and goes there', async () => {
      const { client, state } = await inLobby()
      const joining = track(client.joinRoom(ROOM))
      const leaving = track(client.leaveRoom())
      server.session!.roomId = OTHER_ROOM
      await refuse('INVALID_SESSION')
      await pass(500)
      expect(joining.result).toEqual(failed('CANCELLED'))
      expect(leaving.result).toEqual(OK)
      await serveRoom(waiting({ id: OTHER_ROOM }))
      expect(state().room?.id).toBe(OTHER_ROOM)
      expect(state().pendingActions.size).toBe(0)
      expect(sentActions()).toEqual(['join_room'])
    })

    it('still goes to another room that the player turns out to be in', async () => {
      const { client, state } = await inLobby()
      void client.createRoom('房间')
      const leaving = track(client.leaveRoom())
      server.session!.roomId = OTHER_ROOM
      await refuse('ALREADY_IN_ROOM')
      expect(leaving.result).toEqual(OK)
      await serveRoom(waiting({ id: OTHER_ROOM }))
      expect(state().room?.id).toBe(OTHER_ROOM)
      expect(sentActions()).toEqual(['create_room'])
    })

    describe('when nobody knows whether the entry has worked', () => {
      it.each([
        ['the lobby never answers', () => pass(14_500)],
        [
          'only the repeated request was refused, for the rate',
          () => answer(errorResponse(429, 'RATE_LIMITED'))
        ]
      ])('asks where the player is and then leaves, if %s', async (_, end) => {
        const { client } = await inLobby()
        void client.joinRoom(ROOM)
        const leaving = track(client.leaveRoom())
        goOffline()
        await pass(500)
        server.session!.roomId = ROOM
        await end()
        // Not without asking: a departure that overtakes the entry would find nothing to end.
        expect(server.calls.slice(-3)).toEqual(['verify', 'rooms', 'leave'])
        await release()
        expect(leaving.result).toEqual(OK)
      })

      it('asks as well if the player cancels on the way back to the lobby', async () => {
        const { client } = await inLobby()
        void client.joinRoom(ROOM)
        await pass(9_999)
        // The request for the entry gives up now, and the next connection begins half a second later.
        hold('rooms')
        await pass(501)
        const leaving = track(client.leaveRoom())
        server.session!.roomId = ROOM
        server.answers.clear()
        await pass(4_500)
        expect(server.calls.slice(-3)).toEqual(['verify', 'rooms', 'leave'])
        expect(lobbyActions()).toEqual(['join_room', 'leave_room'])
        await release()
        expect(leaving.result).toEqual(OK)
      })

      it('has nothing to undo if verify finds no room', async () => {
        const { client, state } = await inLobby()
        void client.joinRoom(ROOM)
        const leaving = track(client.leaveRoom())
        await pass(14_999)
        expect(leaving.result).toBe('pending')
        await pass(1)
        expect(server.calls.slice(-2)).toEqual(['verify', 'rooms'])
        expect(lobbyActions()).toEqual(['join_room', 'join_room'])
        expect(leaving.result).toEqual(OK)
        expect(state()).toMatchObject({ phase: 'lobby', connection: { status: 'synced' } })
      })
    })
  })
})

describe('leaving a room', () => {
  it('returns to the lobby', async () => {
    const { client, state, events } = await inRoom()
    const roomSocket = server.socket
    const leaving = track(client.leaveRoom())
    expect(state()).toMatchObject({ phase: 'room', pendingActions: new Set(['leave_room']) })
    expect(client.leaveRoom()).toBe(client.leaveRoom())
    expect(actions()).toEqual(['leave_room'])

    server.session!.roomId = null
    await ack(lastFrame())
    expect(leaving.result).toEqual(OK)
    expect(state()).toMatchObject({
      phase: 'lobby',
      connection: { status: 'synced' },
      room: null,
      chat: [],
      rooms: LIST
    })
    expect(roomSocket.isOpen).toBe(false)
    expect(server.calls).toEqual(['verify', `ticket ${ROOM}`, 'rooms'])
    expect(events).toEqual([])
  })

  it.each([4003, 4007])(
    'is done when the server closes with %i, even without a reply',
    async code => {
      const { client, state, events } = await inRoom()
      const leaving = track(client.leaveRoom())
      server.session!.roomId = null
      server.socket.drop(code)
      await settle()
      expect(leaving.result).toEqual(OK)
      expect(state().phase).toBe('lobby')
      expect(events).toEqual([])
    }
  )

  it.each([
    ['the room had carried it out', 'NOT_ROOM_MEMBER'],
    ['it had got lost', null]
  ] as const)('asks the lobby after a lost connection, when %s', async (_, refusal) => {
    const { client, state, events } = await inRoom()
    const leaving = track(client.leaveRoom())
    server.socket.drop()
    await settle()
    expect(leaving.result).toBe('pending')
    expect(lobbyActions()).toEqual(['leave_room'])

    if (refusal) await refuse(refusal)
    else await release()
    expect(leaving.result).toEqual(OK)
    expect(state()).toMatchObject({ phase: 'lobby', room: null })
    expect(events).toEqual([])
  })

  it('works while the room is out of reach', async () => {
    const { client, state } = await inRoom()
    server.socket.drop()
    const leaving = track(client.leaveRoom())
    // No waiting for the next attempt to reach the room.
    await settle()
    await release()
    expect(leaving.result).toEqual(OK)
    expect(state().phase).toBe('lobby')
  })

  it('works although the room turns the player away and verify still names it', async () => {
    const { client, state } = await inRoom()
    server.socket.drop(4004)
    const leaving = track(client.leaveRoom())
    await settle()
    await release()
    expect(leaving.result).toEqual(OK)
    expect(state().phase).toBe('lobby')
  })

  it('survives a broken connection to the lobby as well, and asks where the player is', async () => {
    const { client } = await inRoom()
    const leaving = track(client.leaveRoom())
    server.socket.drop()
    await settle()
    server.calls.length = 0
    goOffline()
    await pass(1_000)
    expect(server.calls).toEqual(['verify', 'rooms', 'leave'])
    // Under the same id, or the first one could still arrive and end the next visit.
    const [first, second] = server.lobbyRequests
    expect(second).toEqual(first)
    await release()
    expect(leaving.result).toEqual(OK)
  })

  it('stays when the room refuses', async () => {
    const { client, state } = await inRoom()
    const leaving = track(client.leaveRoom())
    await reject('INTERNAL_ERROR', lastFrame())
    expect(leaving.result).toEqual(failed('INTERNAL_ERROR'))
    expect(state()).toMatchObject({ phase: 'room', connection: { status: 'synced' } })
  })

  it('returns to the room when the lobby cannot end the visit', async () => {
    const { client, state } = await inRoom()
    server.socket.drop()
    const leaving = track(client.leaveRoom())
    await settle()
    await refuse('ROOM_UNAVAILABLE')
    expect(server.calls.slice(-2)).toEqual(['verify', `ticket ${ROOM}`])
    expect(leaving.result).toEqual(failed('ROOM_UNAVAILABLE'))
    await serveRoom(playing())
    expect(state().phase).toBe('room')
  })

  it('is done when the lobby refuses but no longer counts the player in', async () => {
    const { client, state } = await inRoom()
    server.socket.drop()
    const leaving = track(client.leaveRoom())
    await settle()
    // The lobby is still releasing the place. Verify already reports none.
    server.session!.roomId = null
    await refuse('ROOM_UNAVAILABLE')
    expect(leaving.result).toEqual(OK)
    expect(state()).toMatchObject({ phase: 'lobby', connection: { status: 'synced' } })
  })

  it('leaves no other room than the one on screen', async () => {
    const { client, state } = await inRoom()
    // Another tab has moved the player in the meantime.
    server.session!.roomId = OTHER_ROOM
    server.socket.drop(4001)
    const leaving = track(client.leaveRoom())
    await settle()
    expect(leaving.result).toEqual(OK)
    await serveRoom(waiting({ id: OTHER_ROOM }))
    expect(state().room?.id).toBe(OTHER_ROOM)
    expect(sentActions()).toEqual([])
  })

  it.each([
    [
      'has closed again',
      () => {
        useOtherTab()
        closeOtherTab()
      }
    ],
    ['has left no trace in the storage', () => {}]
  ])('leaves no room to which another tab that %s has moved the player', async (_, visit) => {
    const { client, state } = await inRoom()
    server.isOnline = false
    server.socket.drop()
    const leaving = track(client.leaveRoom())
    await settle()
    visit()
    server.session!.roomId = OTHER_ROOM
    server.isOnline = true
    comeOnline()
    await settle()
    expect(leaving.result).toEqual(OK)
    await serveRoom(waiting({ id: OTHER_ROOM }))
    expect(state().room?.id).toBe(OTHER_ROOM)
    expect(sentActions()).toEqual([])
  })

  it('has nothing to do in the lobby', async () => {
    const { client } = await inLobby()
    expect(await client.leaveRoom()).toEqual(OK)
    expect(sentActions()).toEqual([])
  })
})

describe('losing the connection in a room', () => {
  it('keeps the board, reconnects without verify and announces nothing', async () => {
    const { state, events } = await inRoom()
    push('chat_message', chatLine('a'))
    server.calls.length = 0
    server.socket.drop()
    expect(state()).toMatchObject({
      phase: 'room',
      room: playing(),
      connection: { status: 'waiting', attempt: 1, retryAt: START + 500 }
    })
    await pass(500)
    const missed = withStone(withStone(playing(), 8, 8), 9, 9)
    await serveRoom(missed)
    expect(server.calls).toEqual([`ticket ${ROOM}`])
    expect(state()).toMatchObject({
      room: missed,
      connection: { status: 'synced', attempt: 0, retryAt: null },
      chat: [chatLine('a')]
    })
    expect(events).toEqual([])
  })

  it('repeats every unanswered request of a resumed visit under its old id', async () => {
    const { client, state } = await inRoom()
    const calls = [
      client.placeStone({ row: 8, col: 8 }),
      client.setReady(true),
      client.requestRetract(),
      client.respondRetract(true),
      client.resign(),
      client.configureRoom({ disableChat: true }),
      client.claimSeat(),
      client.sendChat('你好')
    ].map(track)
    const requests = frames()
    expect(requests).toHaveLength(8)
    server.socket.drop()
    await pass(500)
    expect(calls.every(({ result }) => result === 'pending')).toBe(true)

    // The snapshot is newer than what the requests refer to. They are repeated all the same.
    await serveRoom(playing({ revision: 14 }))
    expect(frames()).toEqual(requests)
    expect(state().pendingMove).toEqual({ row: 8, col: 8 })
    for (const request of requests) await ack(request)
    expect(calls.map(({ result }) => result)).toEqual(Array(8).fill(OK))
  })

  it('repeats nothing in another visit to the same room', async () => {
    const { client, state } = await inRoom()
    push('chat_message', chatLine('a'))
    void client.requestRetract()
    await ack(lastFrame())
    void client.sendChat('你好')
    await ack(lastFrame())
    expect(state().retractReadyAt).not.toBeNull()
    expect(state().chatBusyUntil).not.toBeNull()
    const placing = track(client.placeStone({ row: 8, col: 8 }))
    server.socket.drop()
    await pass(500)
    await serveRoom(playing({ revision: 14 }), { resumed: false })
    expect(frames()).toEqual([])
    expect(placing.result).toEqual(failed('TIMEOUT'))
    expect(state()).toMatchObject({
      pendingMove: null,
      chat: [],
      retractReadyAt: null,
      chatBusyUntil: null
    })
  })

  it('repeats nothing that is 15 s old', async () => {
    const { client } = await inRoom()
    const old = track(client.setReady(true))
    await pass(5_000)
    const recent = track(client.sendChat('你好'))
    const [, chat] = frames()
    server.socket.drop()
    await pass(500)
    server.socket.drop()
    await pass(1_000)
    server.isOnline = false
    server.socket.drop()
    await pass(7_000)
    server.isOnline = true
    expect(old.result).toBe('pending')
    await pass(1_500)
    expect(old.result).toEqual(failed('TIMEOUT'))
    comeOnline()
    await serveRoom(playing())
    expect(frames()).toEqual([chat])
    await ack(chat)
    expect(recent.result).toEqual(OK)
  })

  it('has at most 8 requests under way', async () => {
    const { client } = await inRoom()
    const calls = Array.from({ length: 9 }, () => track(client.setReady(true)))
    await settle()
    expect(calls[8].result).toEqual(failed('RATE_LIMITED'))
    expect(frames()).toHaveLength(8)
    // Leaving must always be possible.
    void client.leaveRoom()
    expect(lastFrame().action).toBe('leave_room')
  })

  it.each([
    ['4004', () => server.socket.drop(4004), 'ROOM_UNAVAILABLE'],
    [
      '4004 after an error',
      () => {
        push('error_message', { code: 'NOT_ROOM_MEMBER', message: '' })
        server.socket.drop(4004)
      },
      'NOT_ROOM_MEMBER'
    ],
    ['a refused ticket', () => server.socket.drop(), 'NOT_ROOM_MEMBER']
  ] as const)('goes to the lobby after %s and says why', async (_, end, code) => {
    const { client, state, events } = await inRoom()
    const ready = track(client.setReady(true))
    server.session!.roomId = null
    end()
    await pass(500)
    // A refused ticket is one failed attempt more.
    if (state().phase !== 'lobby') await pass(1_000)
    expect(server.calls.slice(-2)).toEqual(['verify', 'rooms'])
    expect(state()).toMatchObject({ phase: 'lobby', room: null, enteringRoomId: null })
    expect(events).toEqual([{ type: 'room_lost', code }])
    expect(ready.result).toEqual(failed('TIMEOUT'))
    expect(sentActions()).toEqual(['toggle_ready'])
  })

  it('stays in the room when verify still names it after 4004', async () => {
    const { state, events } = await inRoom()
    server.socket.drop(4004)
    await pass(500)
    await serveRoom(playing())
    expect(server.calls.slice(-2)).toEqual(['verify', `ticket ${ROOM}`])
    expect(state().phase).toBe('room')
    expect(events).toEqual([])
  })

  it('does not explain a loss with an error on an earlier connection', async () => {
    const { events } = await inRoom()
    push('error_message', { code: 'RATE_LIMITED', message: '' })
    server.socket.drop()
    await pass(500)
    server.session!.roomId = null
    server.socket.drop(4004)
    await pass(1_000)
    expect(events).toEqual([{ type: 'room_lost', code: 'ROOM_UNAVAILABLE' }])
  })

  it('does not explain a loss with a refusal that verify has overruled', async () => {
    const { events } = await inRoom()
    server.socket.drop(4004)
    await pass(500)
    await serveRoom(playing())
    server.session!.roomId = null
    server.socket.drop(4001)
    await pass(1_000)
    expect(events).toEqual([{ type: 'room_lost', code: null }])
  })

  it('goes to the lobby after a 4003 that it has not asked for', async () => {
    const { state, events } = await inRoom()
    server.session!.roomId = null
    server.socket.drop(4003)
    await settle()
    expect(state()).toMatchObject({ phase: 'lobby', connection: { status: 'synced' } })
    expect(events).toEqual([{ type: 'room_lost', code: null }])
  })

  it('goes to the lobby when the room closes for want of a match, and explains it', async () => {
    const { client, state, events } = await inRoom(waiting())
    server.calls.length = 0
    const ready = track(client.setReady(true))
    server.session!.roomId = null
    server.socket.drop(4007)
    await settle()
    expect(ready.result).toEqual(failed('TIMEOUT'))
    expect(state()).toMatchObject({ phase: 'lobby', room: null, connection: { status: 'synced' } })
    expect(server.calls).toEqual(['rooms'])
    expect(sentActions()).toEqual(['toggle_ready'])
    expect(events).toEqual([{ type: 'room_lost', code: 'ROOM_IDLE' }])
  })

  it('verifies after 4001, with growing delays', async () => {
    const { state } = await inRoom()
    server.calls.length = 0
    server.socket.drop(4001)
    await pass(500)
    expect(server.calls).toEqual(['verify', `ticket ${ROOM}`])
    server.socket.open()
    server.socket.drop(4001)
    expect(state()).toMatchObject({
      phase: 'room',
      connection: { status: 'waiting', attempt: 2, retryAt: Date.now() + 1_000 }
    })
    await pass(1_000)
    await serveRoom(playing())
    expect(state().connection.status).toBe('synced')
  })

  it('stops for good after 4005', async () => {
    const { client, state } = await inRoom()
    const ready = track(client.setReady(true))
    server.socket.drop(4005)
    expect(state()).toMatchObject({ phase: 'room', connection: { status: 'outdated' } })
    server.calls.length = 0
    goOffline()
    comeOnline()
    becomeVisible()
    client.resume()
    client.start()
    // Not even to take the session back from another tab.
    useOtherTab()
    client.resume()
    expect(await client.leaveRoom()).toEqual(failed('NOT_CONNECTED'))
    await pass(60_000)
    expect(server.calls).toEqual([])
    expect(server.sockets).toHaveLength(1)
    expect(ready.result).toEqual(failed('PROTOCOL_MISMATCH'))
    expect(state().connection.status).toBe('outdated')
  })

  it('keeps quiet for a while after 4008', async () => {
    const { state } = await inRoom()
    server.socket.drop(4008)
    expect(state().connection).toEqual({
      status: 'waiting',
      attempt: 1,
      retryAt: START + 15_000
    })
  })

  it('blocks the actions as soon as the network is gone, and keeps what is under way', async () => {
    const { client, state } = await inRoom()
    const placing = track(client.placeStone({ row: 8, col: 8 }))
    const request = lastFrame()
    server.isOnline = false
    goOffline()
    expect(state()).toMatchObject({
      phase: 'room',
      connection: { status: 'waiting', attempt: 1 },
      pendingMove: { row: 8, col: 8 }
    })
    expect(await client.sendChat('你好')).toEqual(failed('NOT_CONNECTED'))

    await pass(5_000)
    server.isOnline = true
    comeOnline()
    await serveRoom(playing())
    expect(frames()).toEqual([request])
    await ack(request)
    expect(placing.result).toEqual(OK)
  })

  it('delivers a stone that was placed on a dead connection before the network changed', async () => {
    const { client, state } = await inRoom()
    server.socket.isAlive = false
    const placing = track(client.placeStone({ row: 8, col: 8 }))
    const request = lastFrame()
    await pass(7_000)
    expect(server.socket.isOpen).toBe(true)
    comeOnline()
    await serveRoom(playing())
    expect(server.sockets).toHaveLength(2)
    expect(frames()).toEqual([request])
    push('room_state', withStone(playing(), 8, 8))
    await ack(request)
    expect(placing.result).toEqual(OK)
    expect(state().pendingMove).toBeNull()
  })

  it('does not come back to life with the network after it was stopped', async () => {
    const { state } = await inRoom()
    server.socket.drop(4002)
    goOffline()
    comeOnline()
    await pass(60_000)
    expect(server.sockets).toHaveLength(1)
    expect(state().connection.status).toBe('replaced')
  })

  it('retries at once when the network is back, the page is shown or the player asks', async () => {
    const { client } = await inRoom()
    const wakes = [comeOnline, becomeVisible, () => client.resume()]
    for (const [index, wake] of wakes.entries()) {
      server.socket.drop()
      wake()
      await serveRoom(playing())
      expect(server.sockets).toHaveLength(index + 2)
    }
    expect(server.calls.filter(call => call === 'verify')).toHaveLength(1)
  })
})

// Whoever goes to the catalog and back gets another client in the same page.
describe.each([
  [
    'a 4005',
    async (page: { isOutdated: boolean }) => {
      const { client } = setup({ ...MING, roomId: ROOM }, page)
      client.start()
      await settle()
      server.socket.drop(4005)
      return client
    }
  ],
  [
    'the lobby',
    async (page: { isOutdated: boolean }) => {
      const { client } = setup({ ...MING, roomId: null }, page)
      server.answers.set('rooms', () => errorResponse(400, 'PROTOCOL_MISMATCH'))
      client.start()
      await settle()
      server.answers.clear()
      return client
    }
  ],
  [
    'a refused registration',
    async (page: { isOutdated: boolean }) => {
      const { client } = setup(null, page)
      client.start()
      await settle()
      server.answers.set('register', () => errorResponse(400, 'PROTOCOL_MISMATCH'))
      await client.register('小明')
      server.answers.clear()
      return client
    }
  ]
])('a page that knows from %s that it is outdated', (_, findOut) => {
  it.each([
    ['of another tab', 'other-tab'],
    ['that nobody has', null]
  ])('leaves the session %s alone', async (_, claim) => {
    const page = { isOutdated: false }
    const former = await findOut(page)
    former.dispose()
    if (claim) useOtherTab()
    const openedBefore = server.sockets.length
    server.calls.length = 0

    const { client, state } = setup({ ...HONG, roomId: ROOM }, page)
    client.start()
    const outdated = { phase: 'starting', player: null, connection: { status: 'outdated' } }
    expect(state()).toMatchObject(outdated)
    expect(await client.register('小明')).toEqual(failed('PROTOCOL_MISMATCH'))
    expect(await client.signOut()).toEqual(failed('PROTOCOL_MISMATCH'))
    client.resume()
    goOffline()
    comeOnline()
    becomeVisible()
    await pass(60_000)
    expect(server.calls).toEqual([])
    expect(server.sockets).toHaveLength(openedBefore)
    expect(state()).toMatchObject(outdated)
    client.dispose()
    expect(localStorage.getItem(TAB_KEY)).toBe(claim)
  })

  it('does not stop another page', async () => {
    await findOut({ isOutdated: false })
    const { state } = await inRoom()
    expect(state().connection.status).toBe('synced')
  })
})

describe('renewing the connection', () => {
  it('goes on in the room without anything to notice', async () => {
    const { client, state, events } = await inRoom()
    const old = server.socket
    push('chat_message', chatLine('first'))
    await pass(CONNECTION_RENEWAL_MS)
    expect(server.calls.at(-1)).toBe(`ticket ${ROOM}`)
    expect(server.sockets).toHaveLength(2)
    const statuses = new Set<string>()
    client.subscribe(() => statuses.add(state().connection.status))

    const placing = track(client.placeStone({ row: 8, col: 8 }))
    const [request] = frames(old)
    await serveRoom(playing())
    push('chat_message', { ...chatLine('third'), timestamp: '2026-12-22T08:31:00.000Z' })
    push('chat_message', chatLine('second'), old)
    push('room_state', playing({ revision: 999 }), old)
    old.drop(4002)
    expect(frames()).toEqual([request])
    expect(state().pendingMove).toEqual({ row: 8, col: 8 })

    const moved = withStone(playing(), 8, 8)
    push('room_state', moved)
    await ack(request)
    expect(placing.result).toEqual(OK)
    expect(state().room).toEqual(moved)
    expect(state().chat.map(({ id }) => id)).toEqual(['first', 'second', 'third'])
    expect(events).toEqual([{ type: 'stone_placed', bySelf: true }])
    expect(statuses).toEqual(new Set(['synced']))
  })

  it('goes on after another tab has come and gone', async () => {
    const { client, state } = await inRoom()
    useOtherTab()
    closeOtherTab()
    server.calls.length = 0
    await pass(CONNECTION_RENEWAL_MS - 1)
    const placing = track(client.placeStone({ row: 8, col: 8 }))
    const [request] = frames()
    await pass(1)
    await serveRoom(playing())
    expect(frames()).toEqual([request])
    await ack(request)
    expect(placing.result).toEqual(OK)
    await pass(CONNECTION_RENEWAL_MS)
    expect(server.calls).toEqual([`ticket ${ROOM}`, `ticket ${ROOM}`])
    expect(server.sockets).toHaveLength(3)
    expect(state().connection.status).toBe('synced')
  })

  it('repeats nothing in the name of another player', async () => {
    const { client, state } = await inRoom()
    const old = server.socket
    // Another tab has signed out and in again, and the news of that is late.
    server.session = { ...HONG, roomId: ROOM }
    await pass(CONNECTION_RENEWAL_MS)
    const chatting = track(client.sendChat('你好'))
    server.socket.open()
    old.drop(4002)
    const place = { roomId: ROOM, role: 'spectator', resumed: true } as const
    push('authenticated', { ...serverFrames.authenticated.data, ...HONG, room: place })
    await settle()
    expect(chatting.result).toEqual(failed('TIMEOUT'))
    expect(state().player).toEqual(HONG)
    await pass(500)
    await serveRoom(playing(), { player: HONG })
    expect(server.sockets.slice(1).flatMap(socket => actions(socket))).toEqual([])
  })

  it.each(['the old connection', 'the new one'])(
    'is over when the room closes meanwhile and %s hears of it first',
    async first => {
      const { state, events } = await inRoom(waiting())
      const old = server.socket
      await pass(CONNECTION_RENEWAL_MS)
      const next = server.socket
      next.open()
      server.session!.roomId = null
      if (first === 'the new one') {
        push('error_message', { code: 'NOT_ROOM_MEMBER', message: '' })
        next.drop(4004)
      }
      old.drop(4007)
      await settle()
      expect(state()).toMatchObject({ phase: 'lobby', connection: { status: 'synced' } })
      expect(server.sockets.map(socket => socket.isOpen)).toEqual([false, false])
      expect(events).toEqual([{ type: 'room_lost', code: 'ROOM_IDLE' }])
    }
  )

  it('leaves the session to another tab that uses it now', async () => {
    const { state } = await inRoom()
    server.calls.length = 0
    useOtherTab()
    await pass(CONNECTION_RENEWAL_MS)
    expect(server.calls).toEqual([])
    expect(state().connection.status).toBe('replaced')
  })

  it('stays where it is when the lobby refuses the ticket, and tries again', async () => {
    const { state } = await inRoom()
    server.answers.set('ticket', () => errorResponse(409, 'NOT_ROOM_MEMBER'))
    await pass(CONNECTION_RENEWAL_MS)
    expect(server.calls.at(-1)).toBe(`ticket ${ROOM}`)
    expect(server.sockets).toHaveLength(1)
    server.answers.clear()
    await pass(20_000)
    expect(server.sockets).toHaveLength(2)
    expect(state()).toMatchObject({ phase: 'room', connection: { status: 'synced' } })
  })

  it.each([1, 10_001, 20_001, 30_001, 40_001, 50_001])(
    'has time for two attempts within 300 s in a page whose timers run once a minute (%i)',
    async sinceLastRun => {
      const setTimer = globalThis.setTimeout
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms = 0) => {
        const nextRun = Math.ceil((Date.now() + ms) / 60_000) * 60_000
        return setTimer(run, nextRun - Date.now())
      }) as typeof setTimeout)
      await pass(sinceLastRun)
      const { client, state } = setup({ ...MING, roomId: ROOM })
      client.start()
      await settle()
      // The proxy counts from the beginning of the connection, however long the rest takes.
      await pass(9_000)
      const old = await serveRoom(playing())
      server.answers.set('ticket', () => {
        server.answers.clear()
        return errorResponse(500, 'INTERNAL_ERROR')
      })
      await pass(290_000)
      expect(server.answers.size).toBe(0)
      expect(server.socket).not.toBe(old)
      await serveRoom(playing())
      expect(old.isOpen).toBe(true)
      expect(state().connection.status).toBe('synced')
    }
  )

  it('does not get in the way of leaving', async () => {
    const { client, state } = await inRoom()
    await pass(CONNECTION_RENEWAL_MS - 1_000)
    const callsBefore = server.calls.length
    const leaving = track(client.leaveRoom())
    await pass(2_000)
    expect(server.calls).toHaveLength(callsBefore)
    expect(server.sockets).toHaveLength(1)
    server.session!.roomId = null
    server.socket.drop(4003)
    await settle()
    expect(leaving.result).toEqual(OK)
    expect(state().phase).toBe('lobby')
  })
})

describe('a page in the background', () => {
  const MINUTE = 60_000
  /** Until the beat at which a connection is given up */
  const BEAT = 25_000

  /** Two players of whom none is ready */
  const idle = waiting({
    host: { ...roomState.host!, isReady: false },
    opponent: { ...roomState.opponent!, isReady: false, isOffline: false }
  })

  /** Lets time pass, in which the server accepts every new connection to the room. */
  async function stay(room: RoomStateView, ms: number) {
    const end = Date.now() + ms
    while (Date.now() < end) {
      await pass(Math.min(5_000, end - Date.now()))
      if (server.socket.readyState !== WebSocket.CONNECTING) continue
      await serveRoom(room)
      server.sockets.at(-2)!.drop(4002)
    }
  }

  /** A page that has been in the background for so long that it has given up its place. */
  async function away() {
    const harness = await inRoom(idle)
    becomeHidden()
    await stay(idle, 15 * MINUTE + BEAT)
    expect(harness.state().connection.status).toBe('resting')
    server.calls.length = 0
    return harness
  }

  it('does not look at the list of rooms, and does so at once when it is shown', async () => {
    const { client, state } = await inLobby()
    const seen = vi.fn()
    client.subscribe(() => seen(state().connection.status))
    server.calls.length = 0
    becomeHidden()
    await pass(60 * MINUTE)
    expect(server.calls).toEqual([])

    server.rooms = []
    becomeVisible()
    await settle()
    expect(server.calls).toEqual(['rooms'])
    expect(state().rooms).toEqual([])
    expect(new Set(seen.mock.calls.flat())).toEqual(new Set(['synced']))
  })

  it('looks at it once if it has been opened there', async () => {
    becomeHidden()
    await inLobby()
    await pass(60 * MINUTE)
    expect(server.calls).toEqual(['verify', 'rooms'])
  })

  it('does not try to reach the lobby again either', async () => {
    const { state } = await inLobby()
    becomeHidden()
    server.calls.length = 0
    goOffline()
    await pass(60 * MINUTE)
    comeOnline()
    await settle()
    expect(server.calls).toEqual([])
    expect(state()).toMatchObject({ rooms: LIST, connection: { status: 'resting' } })
    becomeVisible()
    await settle()
    expect(server.calls).toEqual(['rooms'])
    expect(state().connection.status).toBe('synced')
  })

  it('still brings its player into a room, or back to the lobby', async () => {
    const { client, state } = await inLobby()
    const joining = track(client.joinRoom(ROOM))
    becomeHidden()
    goOffline()
    await pass(500)
    expect(lobbyActions()).toEqual(['join_room', 'join_room'])
    await admit()
    await serveRoom(idle, { resumed: false })
    expect(joining.result).toEqual(OK)

    server.socket.drop()
    const leaving = track(client.leaveRoom())
    await settle()
    goOffline()
    await pass(2_000)
    expect(lobbyActions().slice(2)).toEqual(['leave_room', 'leave_room'])
    await release()
    expect(leaving.result).toEqual(OK)
    expect(state().phase).toBe('lobby')
  })

  it('keeps its place in a room for 15 minutes, and explains afterwards why it is gone', async () => {
    const { state, events } = await inRoom(idle)
    becomeHidden()
    await stay(idle, 15 * MINUTE - 1)
    expect(state().connection.status).toBe('synced')
    await stay(idle, BEAT)
    expect(state()).toMatchObject({ phase: 'room', connection: { status: 'resting' } })
    expect(server.sockets.length).toBeGreaterThan(4)
    expect(server.sockets.map(({ readyState }) => readyState)).not.toContain(WebSocket.OPEN)

    server.calls.length = 0
    server.session!.roomId = null
    becomeVisible()
    await settle()
    expect(server.calls).toEqual(['verify', 'rooms'])
    expect(state()).toMatchObject({ phase: 'lobby', room: null, connection: { status: 'synced' } })
    expect(events).toEqual([{ type: 'room_lost', code: 'AWAY' }])
  })

  it('goes on in the room when it is shown in time', async () => {
    const { state, events } = await away()
    becomeVisible()
    await settle()
    expect(state()).toMatchObject({ phase: 'room', connection: { status: 'connecting' } })
    await serveRoom(idle)
    expect(server.calls).toEqual(['verify', `ticket ${ROOM}`])
    expect(state()).toMatchObject({ phase: 'room', connection: { status: 'synced' } })
    expect(events).toEqual([])

    // What ends the visit much later has another reason.
    server.session!.roomId = null
    server.socket.drop(4003)
    await settle()
    expect(events).toEqual([{ type: 'room_lost', code: null }])
  })

  it('leaves the session to a tab that has been opened meanwhile', async () => {
    const { client, state, events } = await away()
    useOtherTab()
    becomeVisible()
    await settle()
    expect(server.calls).toEqual([])
    expect(state()).toMatchObject({ phase: 'room', connection: { status: 'replaced' } })

    server.session!.roomId = null
    client.resume()
    await settle()
    expect(events).toEqual([{ type: 'room_lost', code: null }])
  })

  it('never takes a player out of a match, but a spectator', async () => {
    const { state } = await inRoom(playing())
    becomeHidden()
    await stay(playing(), 180 * MINUTE)
    expect(state().connection.status).toBe('synced')
    push('room_state', playing({ self: { playerId: HONG.playerId, role: 'spectator' } }))
    await pass(BEAT)
    expect(state().connection.status).toBe('resting')
  })

  it('stays with a player who is ready while there is an opponent, who could begin the match', async () => {
    const ready = waiting({ opponent: { ...roomState.opponent!, isReady: false } })
    const { state } = await inRoom(ready)
    becomeHidden()
    await stay(ready, 60 * MINUTE)
    expect(state().connection.status).toBe('synced')
    expect(sentActions()).toEqual([])
  })

  /** Ready and alone, in a page that would give its connection up if it were not for that. */
  async function forgotten() {
    const alone = waiting({ opponent: null })
    const harness = await inRoom(alone)
    becomeHidden()
    await stay(alone, 15 * MINUTE - 1)
    expect(sentActions()).toEqual([])
    await stay(alone, BEAT)
    expect(frames()).toMatchObject([{ action: 'toggle_ready', data: { ready: false } }])
    expect(harness.state().connection.status).toBe('synced')
    return { ...harness, alone }
  }

  it('first takes back that its player is ready, if there is no opponent', async () => {
    const { state, alone } = await forgotten()
    const { revision, host } = alone
    push('room_state', { ...alone, revision: revision + 1, host: { ...host!, isReady: false } })
    await ack(lastFrame())
    await pass(BEAT)
    expect(state().connection.status).toBe('resting')
    expect(sentActions()).toEqual(['toggle_ready'])
  })

  it('stays if an opponent has come and begun the match at that very moment', async () => {
    const { state, events } = await forgotten()
    push('room_state', playing({ revision: 99 }))
    await reject('PERMISSION_DENIED', lastFrame())
    await stay(playing({ revision: 99 }), 60 * MINUTE)
    expect(state()).toMatchObject({ room: { matchId: MATCH }, connection: { status: 'synced' } })
    expect(sentActions()).toEqual(['toggle_ready'])
    expect(events).toMatchObject([{ type: 'match_started' }])
  })
})

describe('frames from the server', () => {
  it('ignores an older snapshot of the same connection', async () => {
    const { state, events } = await inRoom()
    const newer = withStone(playing(), 8, 8)
    push('room_state', newer)
    push('room_state', playing())
    await settle()
    expect(state().room).toEqual(newer)
    expect(events).toHaveLength(1)
  })

  it('accepts a lower revision on a new connection', async () => {
    const { state } = await inRoom()
    server.socket.drop()
    await pass(500)
    const restarted = playing({ revision: 3 })
    await serveRoom(restarted)
    expect(state().room).toEqual(restarted)
  })

  it('announces what has changed between two snapshots', async () => {
    const { events } = await inRoom()
    const room = withStone(withStone(playing(), 8, 8), 9, 9)
    push('room_state', withStone(playing(), 8, 8))
    push('room_state', room)
    push('room_state', resigned(room))
    await settle()
    expect(events).toEqual([
      { type: 'stone_placed', bySelf: true },
      { type: 'stone_placed', bySelf: false },
      {
        type: 'match_ended',
        result: { winner: 'white', outcome: 'lost', byResignation: true }
      }
    ])
  })

  it('ignores what belongs to another place', async () => {
    const { state } = await inRoom()
    push('room_list', LIST)
    push('room_state', playing({ id: OTHER_ROOM, revision: 99 }))
    expect(state()).toMatchObject({ rooms: null, room: { id: ROOM, revision: 12 } })
  })

  it('ignores a type that it does not know', async () => {
    const { state } = await inRoom()
    server.socket.receive('{"type":"season_greetings","data":{}}')
    expect(state().connection.status).toBe('synced')
  })

  it.each(['{"type":"room_state","data":{}}', 'not JSON', '{}', '{"type":"toString"}'])(
    'fetches the state anew after the broken frame %s',
    async text => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { state } = await inRoom()
      server.socket.receive(text)
      expect(state().connection.status).toBe(text.includes('toString') ? 'synced' : 'waiting')
      expect(logged).toHaveBeenCalledTimes(text.includes('toString') ? 0 : 1)
    }
  )

  it('keeps the last 200 chat messages, each of them once', async () => {
    const { state } = await inRoom()
    push('chat_message', chatLine('0'))
    push('chat_message', chatLine('0'))
    expect(state().chat).toHaveLength(1)
    for (let id = 1; id <= 200; id++) push('chat_message', chatLine(String(id)))
    push('chat_message', chatLine('200'))
    const ids = state().chat.map(({ id }) => Number(id))
    expect(ids).toEqual(Array.from({ length: 200 }, (_, index) => index + 1))
  })
})

describe('several tabs', () => {
  const owner = () => localStorage.getItem(TAB_KEY)

  it('claims the session on start and gives it up when the page closes', async () => {
    const { state } = await inLobby()
    expect(owner()).toMatch(/^[0-9a-f]{24}$/)
    window.dispatchEvent(new Event('pagehide'))
    expect(owner()).toBeNull()

    // The page may come back from the cache of the browser.
    becomeVisible()
    await settle()
    expect(server.calls).toEqual(['verify', 'rooms', 'verify', 'rooms'])
    expect(owner()).not.toBeNull()
    expect(state().connection.status).toBe('synced')
  })

  it('gives way when another tab claims the session at the same moment', async () => {
    const { client, state } = setup({ ...MING, roomId: null })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(useOtherTab)
    client.start()
    await settle()
    expect(owner()).toBe('other-tab')
    expect(server.calls).toEqual([])
    expect(state().connection.status).toBe('replaced')
  })

  it('gives up nothing that another tab has claimed', async () => {
    const { client } = await inLobby()
    useOtherTab()
    client.dispose()
    expect(owner()).toBe('other-tab')
  })

  it('does not take the session back after it was offline, until the player asks', async () => {
    const { client, state } = await inRoom()
    server.isOnline = false
    server.socket.drop()
    await pass(3_000)
    useOtherTab()
    server.isOnline = true
    server.calls.length = 0
    comeOnline()
    await settle()
    expect(state()).toMatchObject({ phase: 'room', connection: { status: 'replaced' } })
    comeOnline()
    becomeVisible()
    await pass(60_000)
    expect(server.calls).toEqual([])
    expect(owner()).toBe('other-tab')

    client.resume()
    // The other tab may have moved the player, so this starts with verify.
    await serveRoom(playing())
    expect(server.calls).toEqual(['verify', `ticket ${ROOM}`])
    expect(state().connection.status).toBe('synced')
    expect(owner()).not.toBe('other-tab')
  })

  it('is in charge again when the player comes back to the game after a 4002', async () => {
    const page = { isOutdated: false }
    const session = { ...MING, roomId: ROOM }
    const former = setup(session, page)
    former.client.start()
    await serveRoom(playing())
    useOtherTab()
    server.socket.drop(4002)
    former.client.dispose()

    const { client, state } = setup(session, page)
    client.start()
    await serveRoom(playing())
    expect(state()).toMatchObject({ phase: 'room', connection: { status: 'synced' } })
  })

  it('stops after 4002 until the player asks', async () => {
    const { client, state } = await inRoom()
    const ready = track(client.setReady(true))
    server.socket.drop(4002)
    expect(state()).toMatchObject({
      phase: 'room',
      connection: { status: 'replaced', attempt: 0, retryAt: null }
    })
    comeOnline()
    becomeVisible()
    await pass(60_000)
    expect(server.sockets).toHaveLength(1)
    expect(ready.result).toEqual(failed('NOT_CONNECTED'))
    expect(await client.sendChat('你好')).toEqual(failed('NOT_CONNECTED'))
    expect(await client.leaveRoom()).toEqual(failed('NOT_CONNECTED'))

    client.resume()
    await serveRoom(playing())
    expect(state().connection.status).toBe('synced')
  })

  it('gives up a join when it is replaced on the way', async () => {
    const { client, state } = await inLobby()
    const joining = track(client.joinRoom(ROOM))
    await admit()
    server.socket.drop(4002)
    await settle()
    expect(joining.result).toEqual(failed('NOT_CONNECTED'))
    expect(state()).toMatchObject({ enteringRoomId: null, connection: { status: 'replaced' } })
  })

  it('opens no socket when another tab takes over during the ticket request', async () => {
    const { client, state } = setup({ ...MING, roomId: ROOM })
    server.answers.set('ticket', () => {
      useOtherTab()
      return Response.json({ ticket: createTicket(1), expiresInMs: 30_000 })
    })
    client.start()
    await settle()
    expect(server.sockets).toHaveLength(0)
    expect(state().connection.status).toBe('replaced')
  })

  describe('after another one has been open and has closed again', () => {
    const visitAndLeave = (roomId: string | null) => {
      useOtherTab()
      closeOtherTab()
      server.session!.roomId = roomId
    }

    it('reconnects by itself and claims the session', async () => {
      const { state } = await inRoom()
      server.socket.drop()
      visitAndLeave(ROOM)
      await pass(500)
      await serveRoom(playing())
      expect(state().connection.status).toBe('synced')
      expect(owner()).toMatch(/^[0-9a-f]{24}$/)
    })

    it('goes from the lobby to the room that the player is in by now', async () => {
      const { state } = await inLobby()
      visitAndLeave(ROOM)
      server.calls.length = 0
      await pass(5_000)
      expect(server.calls).toEqual(['verify', `ticket ${ROOM}`])
      await serveRoom(waiting())
      expect(state()).toMatchObject({ phase: 'room', connection: { status: 'synced' } })
    })

    it('does the same when that happens while the list is on its way', async () => {
      const { state } = await inLobby()
      const reply = hold('rooms')
      await pass(5_000)
      visitAndLeave(ROOM)
      server.calls.length = 0
      reply(Response.json({ playerId: MING.playerId, rooms: [] }))
      await settle()
      expect(server.calls).toEqual(['verify', `ticket ${ROOM}`])
      expect(state().rooms).toEqual(LIST)
    })

    it('begins no entry before it knows where the player is', async () => {
      const { client, state } = await inLobby()
      visitAndLeave(ROOM)
      expect(await client.joinRoom(OTHER_ROOM)).toEqual(failed('NOT_CONNECTED'))
      await serveRoom(waiting())
      expect(sentActions()).toEqual([])
      expect(state().room?.id).toBe(ROOM)
    })

    it('asks where the player is before it follows an entry, and then takes it for done', async () => {
      const { client } = await inLobby()
      const joining = track(client.joinRoom(ROOM))
      visitAndLeave(null)
      server.calls.length = 0
      await admit()
      expect(server.calls).toEqual(['verify', `ticket ${ROOM}`])
      expect(joining.result).toEqual(OK)
    })

    it('repeats nothing, because the same room can be another visit', async () => {
      const { client, state } = await inRoom()
      const ready = track(client.setReady(true))
      const placing = track(client.placeStone({ row: 8, col: 8 }))
      server.socket.drop()
      visitAndLeave(ROOM)
      await pass(500)
      await serveRoom(playing({ revision: 20 }), { resumed: true })
      expect(frames()).toEqual([])
      expect(ready.result).toEqual(failed('TIMEOUT'))
      expect(placing.result).toEqual(failed('TIMEOUT'))
      expect(state()).toMatchObject({ pendingMove: null, pendingActions: new Set() })
    })

    it('repeats no join either, but goes to the room if the player is in it', async () => {
      const { client, state } = await inLobby()
      const joining = track(client.joinRoom(ROOM))
      goOffline()
      visitAndLeave(ROOM)
      await pass(500)
      await serveRoom(playing())
      expect(joining.result).toEqual(failed('TIMEOUT'))
      expect(state()).toMatchObject({ phase: 'room', pendingActions: new Set() })
      expect(sentActions()).toEqual(['join_room'])
    })

    it('does the same when that happens during the ticket request', async () => {
      const { client, state } = await inRoom()
      const ready = track(client.setReady(true))
      server.answers.set('ticket', () => {
        server.answers.clear()
        visitAndLeave(OTHER_ROOM)
        return Response.json({ ticket: createTicket(1), expiresInMs: 30_000 })
      })
      server.socket.drop()
      await pass(500)
      expect(server.sockets).toHaveLength(2)
      expect(server.calls.slice(-3)).toEqual([`ticket ${ROOM}`, 'verify', `ticket ${OTHER_ROOM}`])
      await serveRoom(waiting({ id: OTHER_ROOM }))
      expect(state().room?.id).toBe(OTHER_ROOM)
      expect(ready.result).toEqual(failed('TIMEOUT'))
    })

    it.each([
      ['has closed again', closeOtherTab],
      ['is still open', () => {}]
    ])('does the same when the player asks and the other tab %s', async (_, end) => {
      const { client } = await inRoom()
      const ready = track(client.setReady(true))
      server.isOnline = false
      server.socket.drop()
      useOtherTab()
      end()
      server.isOnline = true
      server.calls.length = 0
      client.resume()
      await serveRoom(playing(), { resumed: true })
      expect(server.calls).toEqual(['verify', `ticket ${ROOM}`])
      expect(frames()).toEqual([])
      expect(ready.result).toEqual(failed('TIMEOUT'))
    })

    it.each([
      ['another room is not taken for the cancelled one', OTHER_ROOM, failed('TIMEOUT')],
      ['the player is in no room', null, OK]
    ])('ends a cancelled creation without a leave_room when %s', async (_, roomId, result) => {
      const { client, state } = await inLobby()
      void client.createRoom('房间')
      const leaving = track(client.leaveRoom())
      goOffline()
      visitAndLeave(roomId)
      await pass(500)
      if (roomId) await serveRoom(waiting({ id: roomId }))
      expect(leaving.result).toEqual(result)
      expect(state()).toMatchObject({ connection: { status: 'synced' } })
      expect(state().room?.id).toBe(roomId ?? undefined)
      expect(sentActions()).toEqual(['create_room'])
    })

    it('leaves it to the player whether to leave the same room, as that can be another visit', async () => {
      const { client, state } = await inRoom(waiting())
      server.isOnline = false
      server.socket.drop()
      const leaving = track(client.leaveRoom())
      await settle()
      visitAndLeave(ROOM)
      server.isOnline = true
      comeOnline()
      await serveRoom(playing())
      expect(leaving.result).toEqual(failed('TIMEOUT'))
      expect(sentActions()).toEqual([])
      expect(state()).toMatchObject({ phase: 'room', pendingActions: new Set() })

      // Now they have seen it, so this time they mean it.
      server.socket.drop()
      const leavingAgain = track(client.leaveRoom())
      await settle()
      await release()
      expect(leavingAgain.result).toEqual(OK)
      expect(sentActions()).toEqual(['leave_room'])
    })

    it('has no doubts left after a new registration', async () => {
      const { client, state } = await inLobby()
      goOffline()
      useOtherTab()
      closeOtherTab()
      server.session = null
      await pass(500)
      expect(state().phase).toBe('signed-out')

      await client.register('小明')
      await settle()
      void client.joinRoom(ROOM)
      await admit()
      server.socket.drop()
      const leaving = track(client.leaveRoom())
      await settle()
      await release()
      expect(leaving.result).toEqual(OK)
      expect(sentActions()).toEqual(['join_room', 'leave_room'])
    })

    it('leaves no other visit either when that happens on the way to the lobby', async () => {
      const { client, state } = await inRoom(waiting())
      const reply = hold('rooms')
      server.socket.drop()
      const leaving = track(client.leaveRoom())
      await settle()
      visitAndLeave(ROOM)
      reply(Response.json({ playerId: MING.playerId, rooms: LIST }))
      await serveRoom(playing())
      expect(leaving.result).toEqual(failed('TIMEOUT'))
      expect(sentActions()).toEqual([])
      expect(state().phase).toBe('room')
    })

    it.each([
      [
        'its first attempt to find out has failed',
        async () => {
          server.isOnline = false
          server.socket.drop()
          visitAndLeave(ROOM)
          await pass(500)
          server.isOnline = true
        }
      ],
      [
        'the player has just taken the session back',
        (client: GomokuClient) => {
          server.socket.drop(4002)
          client.resume()
        }
      ]
    ])('leaves no visit that the player has not seen yet when %s', async (_, begin) => {
      const { client } = await inRoom(waiting())
      await begin(client)
      const leaving = track(client.leaveRoom())
      await serveRoom(playing())
      expect(leaving.result).toEqual(failed('TIMEOUT'))
      expect(sentActions()).toEqual([])
    })

    // The room does not answer at once in these, so that what is on the page meanwhile can be seen.
    describe('goes on like a page that has just been loaded', () => {
      const NOTHING_OF_A_ROOM = {
        room: null,
        chat: [],
        pendingMove: null,
        retractReadyAt: null,
        chatBusyUntil: null,
        pendingActions: new Set()
      }

      it.each([
        ['the player was in the waiting room', false],
        ['they were about to leave it', true]
      ])('when %s', async (_, isLeaving) => {
        const { client, state, events } = await inRoom(waiting())
        push('chat_message', chatLine('a'))
        server.isOnline = false
        server.socket.drop()
        const leaving = isLeaving ? track(client.leaveRoom()) : null
        await settle()
        // Until verify has answered, the page only knows that it cannot be sure.
        expect(state()).toMatchObject({ phase: 'room', room: waiting() })
        visitAndLeave(ROOM)
        server.isOnline = true
        comeOnline()
        await settle()
        if (leaving) expect(leaving.result).toEqual(failed('TIMEOUT'))
        expect(state()).toMatchObject({
          ...NOTHING_OF_A_ROOM,
          phase: 'starting',
          connection: { status: 'connecting' },
          enteringRoomId: ROOM
        })

        server.socket.drop()
        expect(state()).toMatchObject({
          ...NOTHING_OF_A_ROOM,
          phase: 'lobby',
          connection: { status: 'waiting' },
          enteringRoomId: ROOM
        })

        comeOnline()
        await serveRoom(playing())
        expect(state()).toMatchObject({ phase: 'room', room: playing(), enteringRoomId: null })
        expect(events).toEqual([])
        expect(sentActions()).toEqual([])
      })

      it('when they were in a match', async () => {
        const { client, state, events } = await inRoom()
        const retracting = track(client.requestRetract())
        await ack(lastFrame())
        expect(retracting.result).toEqual(OK)
        void client.sendChat('你好')
        await ack(lastFrame())
        const placing = track(client.placeStone({ row: 8, col: 8 }))
        expect(state()).toMatchObject({ pendingMove: { row: 8, col: 8 } })
        expect(state().retractReadyAt).not.toBeNull()
        expect(state().chatBusyUntil).not.toBeNull()
        server.socket.drop()
        visitAndLeave(ROOM)
        await pass(500)
        expect(placing.result).toEqual(failed('TIMEOUT'))
        expect(state()).toMatchObject({ ...NOTHING_OF_A_ROOM, phase: 'starting' })

        // The stone and the end of the match belong to the time that this page has missed.
        const ended = resigned(withStone(playing(), 8, 8))
        await serveRoom(ended)
        expect(state()).toMatchObject({ phase: 'room', room: ended })
        expect(events).toEqual([])
      })

      it('when somebody else has signed in and entered the room', async () => {
        const { state } = await inRoom()
        server.socket.drop()
        visitAndLeave(null)
        server.session = { ...HONG, roomId: ROOM }
        await pass(500)
        expect(state()).toMatchObject({
          ...NOTHING_OF_A_ROOM,
          phase: 'starting',
          player: HONG,
          enteringRoomId: ROOM
        })
      })

      /** The lobby has accepted a join, but the room has not answered yet. */
      async function joining() {
        const harness = await inLobby()
        const join = track(harness.client.joinRoom(ROOM))
        await admit()
        server.socket.drop()
        expect(join.result).toBe('pending')
        return { ...harness, join }
      }

      it('when the lobby had let them into the room, so that this is no entry any more', async () => {
        const { client, state, events, join } = await joining()
        visitAndLeave(ROOM)
        await pass(500)
        expect(join.result).toEqual(OK)
        const inTheLobby = { ...NOTHING_OF_A_ROOM, phase: 'lobby', enteringRoomId: ROOM }
        expect(state()).toMatchObject({ ...inTheLobby, connection: { status: 'connecting' } })
        server.socket.drop()
        expect(state()).toMatchObject({ ...inTheLobby, connection: { status: 'waiting' } })

        comeOnline()
        await serveRoom(playing())
        expect(state()).toMatchObject({ phase: 'room', room: playing(), enteringRoomId: null })
        expect(events).toEqual([])

        // From there on, leaving is an operation of its own.
        void client.leaveRoom()
        expect(sentActions()).toEqual(['join_room', 'leave_room'])
      })

      it('and lets them leave while the room is out of reach', async () => {
        const { client, state } = await inRoom(waiting())
        server.socket.drop()
        visitAndLeave(ROOM)
        await pass(500)
        server.socket.drop()
        const leaving = track(client.leaveRoom())
        await settle()
        await release()
        expect(leaving.result).toEqual(OK)
        expect(state()).toMatchObject({ phase: 'lobby', enteringRoomId: null })
      })

      it('and tells them if that room turns them away after all', async () => {
        const { state, events, join } = await joining()
        visitAndLeave(ROOM)
        await pass(500)
        server.session!.roomId = null
        server.socket.drop(4004)
        await pass(2_000)
        expect(join.result).toEqual(OK)
        expect(state()).toMatchObject({ phase: 'lobby', enteringRoomId: null })
        expect(events).toEqual([{ type: 'room_lost', code: 'ROOM_UNAVAILABLE' }])
      })

      it('and fails an entry if the player is in another room by now', async () => {
        const { state, join } = await joining()
        visitAndLeave(OTHER_ROOM)
        await pass(500)
        expect(join.result).toEqual(failed('ALREADY_IN_ROOM'))
        expect(state()).toMatchObject({ phase: 'lobby', enteringRoomId: OTHER_ROOM })
        expect(state().pendingActions.size).toBe(0)
      })
    })

    it('does not give the reason of an earlier visit for the end of the last one', async () => {
      const { events } = await inRoom()
      server.socket.drop(4004)
      visitAndLeave(null)
      await pass(500)
      expect(events).toEqual([{ type: 'room_lost', code: null }])
    })
  })

  it.each([
    ['lost', undefined],
    ['turned away', 4001]
  ])('keeps the board when it was only %s and no other tab was there', async (_, closeCode) => {
    const { state } = await inRoom()
    push('chat_message', chatLine('a'))
    const { room } = state()
    server.socket.drop(closeCode)
    await pass(500)
    const kept = { phase: 'room', enteringRoomId: null, chat: [chatLine('a')] }
    expect(state()).toMatchObject({ ...kept, connection: { status: 'connecting' } })
    expect(state().room).toBe(room)
    server.socket.drop()
    expect(state()).toMatchObject({ ...kept, connection: { status: 'waiting' } })
    expect(state().room).toBe(room)
  })

  it.each([
    ['is still open', () => {}, 'NOT_CONNECTED', 'replaced'],
    ['has closed again', closeOtherTab, 'TIMEOUT', 'connecting']
  ] as const)(
    'cancels no join that another tab has completed when that tab %s',
    async (_, end, code, status) => {
      const { client, state } = await inLobby()
      void client.joinRoom(ROOM)
      const leaving = track(client.leaveRoom())
      useOtherTab()
      end()
      await admit()
      expect(leaving.result).toEqual(failed(code))
      expect(sentActions()).toEqual(['join_room'])
      expect(state().connection.status).toBe(status)
    }
  )

  describe('and the session that another one uses', () => {
    it('is not ended by signing out in a tab that has been replaced', async () => {
      const { client, state } = await inRoom()
      server.socket.drop(4002)
      expect(await client.signOut()).toEqual(failed('NOT_CONNECTED'))
      // Closing the other tab does not make this one the current page.
      useOtherTab()
      closeOtherTab()
      expect(await client.signOut()).toEqual(failed('NOT_CONNECTED'))
      expect(server.calls).not.toContain('logout')
      expect(state()).toMatchObject({ phase: 'room', connection: { status: 'replaced' } })
    })

    it('is not ended either by a tab that finds out only then', async () => {
      const { client, state } = await inRoom()
      const { socket } = server
      useOtherTab()
      expect(await client.signOut()).toEqual(failed('NOT_CONNECTED'))
      expect(server.calls).not.toContain('logout')
      expect(state()).toMatchObject({ phase: 'room', connection: { status: 'replaced' } })
      expect(socket.isOpen).toBe(false)
      expect(owner()).toBe('other-tab')
    })

    it('can be ended here once the other tab has closed and this one has caught up', async () => {
      const { client, state } = await inLobby()
      useOtherTab()
      closeOtherTab()
      expect(await client.signOut()).toEqual(failed('NOT_CONNECTED'))
      expect(server.calls).not.toContain('logout')
      await settle()
      expect(await client.signOut()).toEqual(OK)
      expect(state().phase).toBe('signed-out')
    })

    it.each([
      [
        'another tab has closed',
        () => {
          server.socket.drop()
          useOtherTab()
          closeOtherTab()
        }
      ],
      ['the server has turned this one away', () => server.socket.drop(4001)]
    ])('is not ended for the former player after %s', async (_, lose) => {
      const { client, state } = await inRoom()
      lose()
      server.session = { ...HONG, roomId: ROOM }
      server.calls.length = 0
      expect(await client.signOut()).toEqual(failed('NOT_CONNECTED'))
      // It finds out at once, not with the next attempt.
      await serveRoom(playing(), { player: HONG })
      expect(server.calls).toEqual(['verify', `ticket ${ROOM}`])
      expect(state()).toMatchObject({ phase: 'room', player: HONG })
    })

    it('is not ended while this one is still finding out whose it is', async () => {
      const { client, state } = await inLobby()
      goOffline()
      useOtherTab()
      closeOtherTab()
      const reply = hold('verify')
      server.calls.length = 0
      await pass(500)
      expect(await client.signOut()).toEqual(failed('NOT_CONNECTED'))
      expect(await client.signOut()).toEqual(failed('NOT_CONNECTED'))
      // Asking anew with every click would only put off the answer.
      expect(server.calls).toEqual(['verify'])

      server.answers.clear()
      reply(Response.json({ valid: true, ...server.session }))
      await settle()
      expect(await client.signOut()).toEqual(OK)
      expect(state().phase).toBe('signed-out')
    })

    it('can be ended while the connection is down', async () => {
      const { client, state } = await inLobby()
      goOffline()
      server.calls.length = 0
      expect(state().connection.status).toBe('waiting')
      expect(await client.signOut()).toEqual(OK)
      expect(server.calls).toEqual(['logout'])
      expect(state().phase).toBe('signed-out')
    })

    it('is not ended by an outdated page that has taken it over', async () => {
      const { client, state } = setup()
      client.start()
      await settle()
      useOtherTab()
      server.session = { ...HONG, roomId: ROOM }
      expect(await client.register('小明')).toEqual(OK)
      await settle()
      server.socket.open()
      server.socket.drop(4005)
      expect(state()).toMatchObject({ phase: 'lobby', connection: { status: 'outdated' } })
      expect(await client.signOut()).toEqual(failed('PROTOCOL_MISMATCH'))
      expect(server.calls).not.toContain('logout')
      expect(server.session).toEqual({ ...HONG, roomId: ROOM })
    })

    it('is given back by an outdated page, so that the other tab reconnects by itself', async () => {
      const outdated = setup()
      outdated.client.start()
      await settle()
      const { state } = await inRoom()
      const { socket } = server
      expect(await outdated.client.register('小明')).toEqual(OK)
      await settle()
      expect(server.sockets).toHaveLength(2)
      server.socket.open()
      server.socket.drop(4005)
      expect(state().connection.status).toBe('synced')

      socket.drop()
      await pass(500)
      await serveRoom(playing())
      expect(state()).toMatchObject({ phase: 'room', connection: { status: 'synced' } })
    })

    it.each([
      ['nobody else has claimed it', () => {}, null],
      ['another tab has claimed it meanwhile', useOtherTab, 'other-tab']
    ])('is given up with a refused registration only if %s', async (_, claim, expected) => {
      const { client, state } = setup()
      client.start()
      await settle()
      server.answers.set('register', () => {
        claim()
        return errorResponse(400, 'PROTOCOL_MISMATCH')
      })
      expect(await client.register('小明')).toEqual(failed('PROTOCOL_MISMATCH'))
      expect(state().connection.status).toBe('outdated')
      expect(owner()).toBe(expected)
    })

    it('stays with the tab that has claimed it before this page turns out to be outdated', async () => {
      const { state } = await inRoom()
      useOtherTab()
      server.socket.drop(4005)
      expect(state().connection.status).toBe('outdated')
      expect(owner()).toBe('other-tab')
    })

    it.each([
      ['is open', () => {}],
      ['has closed again', closeOtherTab]
    ])('is not even looked into by an outdated page when the other tab %s', async (_, end) => {
      const { client, state } = await inRoom()
      server.socket.drop(4005)
      useOtherTab()
      end()
      server.calls.length = 0
      expect(await client.signOut()).toEqual(failed('PROTOCOL_MISMATCH'))
      client.resume()
      await pass(60_000)
      expect(server.calls).toEqual([])
      expect(state().connection.status).toBe('outdated')
    })

    describe.each([
      ['is still open', () => {}],
      ['has closed again', closeOtherTab]
    ])('is not ended by a registration when the other tab %s', (_, end) => {
      async function onSignInScreen(session: FakeSession | null) {
        const harness = setup()
        harness.client.start()
        await settle()
        useOtherTab()
        end()
        server.session = session
        server.calls.length = 0
        return harness
      }

      it('but taken over, together with its room', async () => {
        const { client, state, events } = await onSignInScreen({ ...HONG, roomId: ROOM })
        expect(await client.register('小明')).toEqual(OK)
        await settle()
        expect(server.calls).not.toContain('register')
        expect(state()).toMatchObject({ phase: 'starting', player: HONG, enteringRoomId: ROOM })
        await serveRoom(playing(), { player: HONG })
        expect(state()).toMatchObject({ phase: 'room', connection: { status: 'synced' } })
        expect(owner()).toMatch(/^[0-9a-f]{24}$/)
        expect(events).toEqual([])
      })

      it('and there is a registration when nobody is signed in', async () => {
        const { client, state } = await onSignInScreen(null)
        expect(await client.register('小明')).toEqual(OK)
        await settle()
        expect(server.calls).toEqual(['verify', 'register', 'rooms'])
        expect(state().connection.status).toBe('synced')
      })

      it('and there is none as long as that is unknown', async () => {
        const { client, state } = await onSignInScreen({ ...HONG, roomId: null })
        server.answers.set('verify', () => errorResponse(429, 'RATE_LIMITED'))
        expect(await client.register('小明')).toEqual(failed('RATE_LIMITED'))
        expect(await client.register('小明')).toEqual(failed('RATE_LIMITED'))
        expect(server.calls).toEqual(['verify', 'verify'])
        expect(state()).toMatchObject({ phase: 'signed-out', connection: { status: 'idle' } })

        server.answers.clear()
        expect(await client.register('小明')).toEqual(OK)
        await settle()
        expect(state()).toMatchObject({ phase: 'lobby', player: HONG })
      })
    })

    it('is left alone by a registration whose verify is answered together with dispose()', async () => {
      const { client } = setup()
      client.start()
      await settle()
      useOtherTab()
      server.calls.length = 0
      const reply = hold('verify')
      const registering = track(client.register('小明'))
      await settle()
      reply(Response.json({ valid: false }))
      client.dispose()
      await settle()
      expect(registering.result).toEqual(failed('NOT_CONNECTED'))
      expect(server.calls).toEqual(['verify'])
      expect(owner()).toBe('other-tab')
    })

    it('is asked for only once when the registration itself has failed', async () => {
      const { client } = setup()
      client.start()
      await settle()
      useOtherTab()
      server.calls.length = 0
      server.answers.set('register', () => errorResponse(503, 'INTERNAL_ERROR'))
      expect(await client.register('小明')).toEqual(failed('INTERNAL_ERROR'))
      server.answers.clear()
      expect(await client.register('小明')).toEqual(OK)
      expect(server.calls.slice(0, 3)).toEqual(['verify', 'register', 'register'])
    })
  })

  it.each([
    [
      'without access to the storage',
      () => {
        throw new DOMException('', 'SecurityError')
      }
    ],
    ['when the storage forgets everything', () => null]
  ])('reconnects by itself %s', async (_, access) => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(access)
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(access)
    const { client, state } = await inRoom()
    const ready = track(client.setReady(true))
    server.socket.drop()
    await pass(500)
    await serveRoom(playing())
    expect(server.calls).toEqual(['verify', `ticket ${ROOM}`, `ticket ${ROOM}`])
    expect(state().connection.status).toBe('synced')
    await ack(lastFrame())
    expect(ready.result).toEqual(OK)
  })
})

describe('another player behind the cookie', () => {
  it('drops everything of the former player when verify names another one', async () => {
    const { client, state } = await inRoom()
    push('chat_message', chatLine('a'))
    const chatting = track(client.sendChat('你好'))
    server.session = { ...HONG, roomId: null }
    server.socket.drop(4001)
    await pass(500)
    expect(state()).toMatchObject({
      phase: 'lobby',
      connection: { status: 'synced' },
      player: HONG,
      room: null,
      chat: [],
      enteringRoomId: null
    })
    expect(chatting.result).toEqual(failed('TIMEOUT'))
    expect(sentActions()).toEqual(['send_chat'])
  })

  it('does so as well when the list of rooms names another one', async () => {
    const { state } = await inLobby()
    server.session = { ...HONG, roomId: ROOM }
    server.rooms = []
    server.calls.length = 0
    await pass(5_000)
    // It asks once more before it believes in a failure, and finds out by that.
    expect(server.calls).toEqual(['rooms', 'verify', `ticket ${ROOM}`])
    expect(state()).toMatchObject({ player: HONG, rooms: null, enteringRoomId: ROOM })
  })

  it('does the same when only the socket names another one, and asks where they are', async () => {
    const { client, state } = await inRoom()
    const chatting = track(client.sendChat('你好'))
    server.socket.drop()
    await pass(500)
    server.session = { ...HONG, roomId: OTHER_ROOM }
    const socket = await accept(HONG, { roomId: ROOM, role: 'spectator', resumed: true })
    expect(socket.isOpen).toBe(false)
    expect(frames(socket)).toEqual([])
    expect(state()).toMatchObject({ phase: 'lobby', player: HONG, room: null })

    await pass(1_000)
    expect(server.calls.slice(-2)).toEqual(['verify', `ticket ${OTHER_ROOM}`])
    await serveRoom(waiting({ id: OTHER_ROOM }), { player: HONG })
    expect(state().room?.id).toBe(OTHER_ROOM)
    expect(frames()).toEqual([])
    expect(chatting.result).toEqual(failed('TIMEOUT'))
  })

  it('gives up a join that the former player had begun', async () => {
    const { client, state } = await inLobby()
    server.session = { ...HONG, roomId: null }
    const joining = track(client.joinRoom(ROOM))
    await settle()
    expect(state()).toMatchObject({ player: MING, rooms: LIST, connection: { status: 'waiting' } })
    hold('rooms')
    await pass(500)
    expect(state()).toMatchObject({ player: HONG, rooms: null })
    expect(joining.result).toEqual(failed('NOT_CONNECTED'))
    expect(lobbyActions()).toEqual(['join_room'])
    expect(state().pendingActions.size).toBe(0)
  })
})

describe('actions in a room', () => {
  const position = { matchId: MATCH, expectedRevision: 12 }

  it.each([
    ['toggle_ready', (c: GomokuClient) => c.setReady(false), { ready: false }],
    ['request_retract', (c: GomokuClient) => c.requestRetract(), position],
    ['retract_respond', (c: GomokuClient) => c.respondRetract(true), { ...position, agree: true }],
    ['resign', (c: GomokuClient) => c.resign(), position],
    [
      'configure_room',
      (c: GomokuClient) => c.configureRoom({ disableChat: true }),
      { config: { disableChat: true } }
    ],
    ['claim_seat', (c: GomokuClient) => c.claimSeat(), undefined],
    ['send_chat', (c: GomokuClient) => c.sendChat(' 你好 '), { text: '你好' }]
  ] as const)('sends %s and waits for the reply', async (action, run, data) => {
    const { client, state } = await inRoom()
    const accepted = track(run(client))
    expect(lastFrame()).toEqual({ action, requestId: expect.any(String) as string, data })
    expect(state().pendingActions).toEqual(new Set([action]))
    await ack(lastFrame())
    expect(accepted.result).toEqual(OK)
    expect(state().pendingActions.size).toBe(0)

    const refused = track(run(client))
    await reject('PERMISSION_DENIED', lastFrame())
    expect(refused.result).toEqual(failed('PERMISSION_DENIED'))
    expect(state().pendingActions.size).toBe(0)
  })

  it('refuses malformed data by itself', async () => {
    const { client } = await inRoom()
    expect(await client.sendChat('  ')).toEqual(failed('INVALID_PAYLOAD'))
    expect(await client.configureRoom({})).toEqual(failed('INVALID_PAYLOAD'))
    expect(frames()).toEqual([])
  })

  it('refuses them outside a room, and those of a match without one', async () => {
    const outside = await inLobby()
    expect(await outside.client.setReady(true)).toEqual(failed('NOT_CONNECTED'))
    expect(await outside.client.resign()).toEqual(failed('NOT_CONNECTED'))
    expect(await outside.client.placeStone({ row: 1, col: 1 })).toEqual(failed('NOT_CONNECTED'))
    outside.client.dispose()

    const { client } = await inRoom(waiting())
    expect(await client.resign()).toEqual(failed('PERMISSION_DENIED'))
    expect(await client.requestRetract()).toEqual(failed('PERMISSION_DENIED'))
    expect(await client.placeStone({ row: 1, col: 1 })).toEqual(failed('PERMISSION_DENIED'))
    expect(frames()).toEqual([])
  })

  it('fails an unanswered request after 15 s', async () => {
    const { client } = await inRoom()
    const ready = track(client.setReady(true))
    await pass(14_999)
    expect(ready.result).toBe('pending')
    await pass(1)
    expect(ready.result).toEqual(failed('TIMEOUT'))
  })

  it('starts the retract cooldown with the reply, and only with a good one', async () => {
    const { client, state } = await inRoom()
    void client.requestRetract()
    await reject('RATE_LIMITED', lastFrame())
    expect(state().retractReadyAt).toBeNull()

    void client.requestRetract()
    await pass(1_000)
    await ack(lastFrame())
    expect(state().retractReadyAt).toBe(START + 1_000 + 5_000)

    void client.leaveRoom()
    server.session!.roomId = null
    await ack(lastFrame())
    expect(state().retractReadyAt).toBeNull()
  })

  it('counts the messages that the server has taken, from the reply on', async () => {
    const { client, state } = await inRoom()
    void client.sendChat('一')
    await pass(1_000)
    expect(state().chatBusyUntil).toBeNull()
    await ack(lastFrame())
    expect(state().chatBusyUntil).toBe(START + 1_000 + 3_000)
    void client.sendChat('二')
    await ack(lastFrame())
    expect(state().chatBusyUntil).toBe(START + 1_000 + 6_000)

    void client.sendChat('三')
    await reject('CHAT_DISABLED', lastFrame())
    expect(state().chatBusyUntil).toBe(START + 1_000 + 6_000)

    void client.leaveRoom()
    server.session!.roomId = null
    await ack(lastFrame())
    expect(state().chatBusyUntil).toBeNull()
  })

  it.each([
    ['', false, 3_000, 15_000],
    [' slow', true, 10_000, 10_000]
  ])('counts at the pace of a%s chat', async (_, slowChat, afterOne, afterRefusal) => {
    const { client, state } = await inRoom(playing({ config: { ...roomState.config, slowChat } }))
    void client.sendChat('一')
    await ack(lastFrame())
    expect(state().chatBusyUntil).toBe(START + afterOne)

    // The server knows of messages that this page does not, for example from before a reload.
    void client.sendChat('二')
    await reject('RATE_LIMITED', lastFrame())
    expect(state().chatBusyUntil).toBe(START + afterRefusal)
  })

  describe('resigning while the match moves on', () => {
    /** The opponent's stone overtakes the resignation. */
    async function overtake(room: RoomStateView) {
      const request = lastFrame()
      push('room_state', room)
      await reject('STALE_STATE', request)
      return request
    }

    it('repeats the resignation for the current position', async () => {
      const { client, state } = await inRoom()
      const resigning = track(client.resign())
      const first = await overtake(withStone(playing(), 8, 8))
      const second = await overtake(withStone(withStone(playing(), 8, 8), 9, 9))
      const third = lastFrame()

      expect(frames()).toEqual([first, second, third])
      expect(new Set([first, second, third].map(({ requestId }) => requestId)).size).toBe(3)
      expect([first, second, third].map(({ data }) => data)).toEqual([
        { matchId: MATCH, expectedRevision: 12 },
        { matchId: MATCH, expectedRevision: 13 },
        { matchId: MATCH, expectedRevision: 14 }
      ])
      expect(resigning.result).toBe('pending')
      expect(state().pendingActions).toEqual(new Set(['resign']))
      await ack(third)
      expect(resigning.result).toEqual(OK)
      expect(state().pendingActions.size).toBe(0)
    })

    it('gives up after three attempts', async () => {
      const { client, state } = await inRoom()
      const resigning = track(client.resign())
      let room = playing()
      for (const column of [1, 2, 3]) {
        room = withStone(room, 1, column)
        await overtake(room)
      }
      expect(resigning.result).toEqual(failed('STALE_STATE'))
      expect(frames()).toHaveLength(3)
      expect(state().pendingActions.size).toBe(0)
    })

    it.each([
      ['has ended', resigned(playing())],
      ['was voided', waiting({ revision: 13 })],
      ['has given way to another one', playing({ matchId: OTHER_MATCH, revision: 13 })]
    ])('does not touch anything else when the match %s', async (_, room) => {
      const { client } = await inRoom()
      const resigning = track(client.resign())
      await overtake(room)
      expect(resigning.result).toEqual(failed('STALE_STATE'))
      expect(frames()).toHaveLength(1)
    })

    it('does not repeat it for any other refusal', async () => {
      const { client } = await inRoom()
      const resigning = track(client.resign())
      await reject('RATE_LIMITED', lastFrame())
      expect(resigning.result).toEqual(failed('RATE_LIMITED'))
      expect(frames()).toHaveLength(1)
    })
  })
})

describe('placing a stone', () => {
  const POINT = { row: 8, col: 8 }

  it('shows it at once and lets the snapshot confirm it', async () => {
    const { client, state, events } = await inRoom()
    const placing = track(client.placeStone(POINT))
    expect(state().pendingMove).toEqual(POINT)
    expect(lastFrame()).toMatchObject({
      action: 'place_stone',
      data: { matchId: MATCH, expectedRevision: 12, ...POINT }
    })

    push('room_state', withStone(playing(), 8, 8))
    expect(state().pendingMove).toBeNull()
    expect(state().room?.history).toHaveLength(3)
    await ack(lastFrame())
    expect(placing.result).toEqual(OK)
    expect(events).toEqual([{ type: 'stone_placed', bySelf: true }])
  })

  it('takes it back when the server refuses', async () => {
    const { client, state, events } = await inRoom()
    const placing = track(client.placeStone(POINT))
    await reject('STALE_STATE', lastFrame())
    expect(placing.result).toEqual(failed('STALE_STATE'))
    expect(state().pendingMove).toBeNull()
    expect(events).toEqual([])
  })

  it('takes it back when no reply comes', async () => {
    const { client, state } = await inRoom()
    const placing = track(client.placeStone(POINT))
    await pass(15_000)
    expect(placing.result).toEqual(failed('TIMEOUT'))
    expect(state().pendingMove).toBeNull()
  })

  it('keeps it through a snapshot that does not concern it, and through an old one', async () => {
    const { client, state } = await inRoom()
    void client.placeStone(POINT)
    push('room_state', playing({ revision: 13, spectators: [] }))
    expect(state().pendingMove).toEqual(POINT)
    push('room_state', playing({ revision: 11, status: 'waiting', winner: 'white' }))
    expect(state().pendingMove).toEqual(POINT)
  })

  it.each([
    ['the match has ended', resigned(playing())],
    ['another match has begun', playing({ matchId: OTHER_MATCH, history: [], revision: 13 })]
  ])('takes it back when %s', async (_, room) => {
    const { client, state } = await inRoom()
    void client.placeStone(POINT)
    push('room_state', room)
    expect(state().pendingMove).toBeNull()
  })

  it('does not take back the stone of the next match for a late reply', async () => {
    const { client, state } = await inRoom()
    void client.placeStone(POINT)
    const late = lastFrame()
    push('room_state', playing({ matchId: OTHER_MATCH, history: [], revision: 13 }))
    void client.placeStone({ row: 1, col: 1 })
    await reject('STALE_STATE', late)
    expect(state().pendingMove).toEqual({ row: 1, col: 1 })
  })

  it('drops it with a reconnect whose snapshot already contains it', async () => {
    const { client, state, events } = await inRoom()
    const placing = track(client.placeStone(POINT))
    const request = lastFrame()
    server.socket.drop()
    expect(state().pendingMove).toEqual(POINT)
    await pass(500)
    await serveRoom(withStone(playing(), 8, 8))
    expect(state().pendingMove).toBeNull()
    expect(frames()).toEqual([request])
    await ack(request)
    expect(placing.result).toEqual(OK)
    expect(events).toEqual([])
  })

  it('refuses a move that cannot be right without asking the server', async () => {
    const { client } = await inRoom()
    expect(await client.placeStone({ row: 7, col: 7 })).toEqual(failed('PERMISSION_DENIED'))
    void client.placeStone(POINT)
    expect(await client.placeStone({ row: 9, col: 9 })).toEqual(failed('PERMISSION_DENIED'))
    push('room_state', withStone(playing(), 8, 8))
    expect(await client.placeStone({ row: 9, col: 9 })).toEqual(failed('PERMISSION_DENIED'))
    expect(frames()).toHaveLength(1)

    server.socket.drop()
    expect(await client.placeStone({ row: 9, col: 9 })).toEqual(failed('NOT_CONNECTED'))
  })
})

describe('the store', () => {
  it('returns the same state until something changes', async () => {
    const { client } = await inRoom()
    const before = client.getState()
    push('room_list', LIST)
    push('chat_message', chatLine('a'))
    const after = client.getState()
    push('chat_message', chatLine('a'))
    expect(after).not.toBe(before)
    expect(client.getState()).toBe(after)
  })

  it('tells listeners once per step, and only about a complete one', async () => {
    const { client, state } = await inLobby()
    const joining = track(client.joinRoom(ROOM))
    await admit()
    await accept(MING, { roomId: ROOM, role: 'host', resumed: false })
    await settle()

    const seen: unknown[] = []
    const unsubscribe = client.subscribe(() => {
      const { phase, connection, enteringRoomId, pendingActions } = state()
      seen.push([phase, connection.status, enteringRoomId, pendingActions.size])
    })
    push('room_state', playing())
    await settle()
    expect(seen).toEqual([['room', 'synced', null, 0]])
    expect(joining.result).toEqual(OK)

    unsubscribe()
    push('chat_message', chatLine('a'))
    await settle()
    expect(seen).toHaveLength(1)
  })

  it('publishes the state before the events that go with it', async () => {
    const { client, state } = await inRoom()
    const stones: number[] = []
    client.onEvent(() => stones.push(state().room!.history.length))
    push('room_state', withStone(playing(), 8, 8))
    await settle()
    expect(stones).toEqual([3])
  })

  it('is not harmed by a listener that throws or calls back', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client, state } = await inRoom()
    const seen = vi.fn()
    client.subscribe(() => {
      throw new Error('broken')
    })
    client.onEvent(event => {
      if (event.type === 'stone_placed') void client.sendChat('好棋')
    })
    client.subscribe(seen)
    push('room_state', withStone(playing(), 8, 8))
    await settle()
    expect(seen).toHaveBeenCalled()
    expect(logged).toHaveBeenCalled()
    expect(actions()).toEqual(['send_chat'])
    expect(state().pendingActions).toEqual(new Set(['send_chat']))
  })
})
