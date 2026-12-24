// Drives the Worker the way browsers do: over HTTP and WebSockets, with a cookie per player.
import {
  DEFAULT_ROOM_CONFIG,
  enterResponseSchema,
  PROTOCOL_VERSION,
  roomsResponseSchema,
  serverFrameSchema,
  type ChatMessage,
  type EnterResponse,
  type ErrorResponse,
  type LobbyRoom,
  type RegisterRequest,
  type RequestAction,
  type RoomConfig,
  type RoomStateView,
  type ServerFrame,
  type TicketRequest,
  type VerifyResponse
} from '@shared/gomoku/protocol'
import { exports } from 'cloudflare:workers'
import { expect, vi } from 'vitest'

export const ORIGIN = 'https://games.example'
const API = `${ORIGIN}/api/v1/gomoku`
const PATIENCE_MS = 3_000

export const lobbyStub = () => exports.GomokuLobby.getByName('lobby')
export const roomStub = (roomId: string) => exports.GomokuRoom.getByName(roomId)

export function post(
  route: string,
  { body, cookie, headers }: { body?: unknown; cookie?: string; headers?: HeadersInit } = {}
): Promise<Response> {
  return exports.default.fetch(
    new Request(`${API}/${route}`, {
      method: 'POST',
      headers: { Origin: ORIGIN, ...(cookie && { Cookie: cookie }), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    })
  )
}

/** The body of a registration, as a page of this release sends it. */
export function registration(nickname: string): RegisterRequest {
  return { protocolVersion: PROTOCOL_VERSION, nickname }
}

/** Moves the clock of the tests and the objects. Alarms have to be run by hand. */
export function advance(ms: number): void {
  vi.setSystemTime(Date.now() + ms)
}

let requestCount = 0
export function newRequestId(): string {
  return `request-${++requestCount}`
}

/** The code of a request that was refused. */
export async function errorCode(response: Response): Promise<string> {
  return (await response.json<ErrorResponse>()).error.code
}

type Outcome = Extract<ServerFrame, { type: 'action_ack' | 'error_message' }>

export class TestSocket {
  /** What arrived, as it arrived. Parsing drops every field that the protocol does not know. */
  readonly rawFrames: string[] = []
  readonly frames: ServerFrame[] = []
  closed: { code: number; reason: string } | null = null
  private readonly checks = new Set<() => void>()

  private constructor(private readonly socket: WebSocket) {
    socket.accept()
    socket.addEventListener('message', ({ data }) => {
      this.rawFrames.push(data as string)
      this.frames.push(serverFrameSchema.parse(JSON.parse(data as string)))
      this.notify()
    })
    socket.addEventListener('close', ({ code, reason }) => {
      this.closed = { code, reason }
      this.notify()
    })
  }

  static async open(roomId?: string): Promise<TestSocket> {
    const query = roomId === undefined ? '' : `?roomId=${roomId}`
    const response = await exports.default.fetch(
      new Request(`${ORIGIN}/ws/gomoku${query}`, {
        headers: { Upgrade: 'websocket', Origin: ORIGIN }
      })
    )
    expect(response.status).toBe(101)
    return new TestSocket(response.webSocket!)
  }

  private notify(): void {
    for (const check of this.checks) check()
  }

  /** Resolves as soon as `find` returns something, now or after a later event. */
  async until<T>(what: string, find: () => T | null | undefined | false): Promise<T> {
    const found = find()
    if (found) return found
    return new Promise((resolve, reject) => {
      const check = () => {
        const result = find()
        if (!result) return
        clearTimeout(timer)
        this.checks.delete(check)
        resolve(result)
      }
      const timer = setTimeout(() => {
        this.checks.delete(check)
        const seen = this.frames.map(frame => frame.type).join(', ')
        const end = this.closed ? `closed with ${this.closed.code}` : 'still open'
        reject(new Error(`Never saw ${what}. Received: ${seen || 'nothing'}, ${end}`))
      }, PATIENCE_MS)
      this.checks.add(check)
    })
  }

  sendRaw(message: string | ArrayBuffer): void {
    this.socket.send(message)
  }

  authenticate(ticket: string, protocolVersion = PROTOCOL_VERSION): void {
    this.sendRaw(JSON.stringify({ action: 'authenticate', data: { protocolVersion, ticket } }))
  }

  /** Sends a request without waiting for its reply. */
  post(action: RequestAction, data?: object, requestId = newRequestId()): string {
    this.sendRaw(JSON.stringify({ action, requestId, data }))
    return requestId
  }

  outcomes(requestId: string): Outcome[] {
    return this.frames.filter(
      (frame): frame is Outcome =>
        (frame.type === 'action_ack' || frame.type === 'error_message') &&
        frame.data.requestId === requestId
    )
  }

  /** Sends a request and resolves to `ok` or to the error code. */
  async request(action: RequestAction, data?: object, requestId?: string): Promise<string> {
    const id = this.post(action, data, requestId)
    const seen = this.outcomes(id).length
    const outcome = await this.until(`a reply to ${action}`, () => this.outcomes(id)[seen])
    return outcome.type === 'action_ack' ? 'ok' : outcome.data.code
  }

  /** A match action that refers to the newest snapshot. */
  act(action: RequestAction, data: object = {}, requestId?: string): Promise<string> {
    const { matchId, revision } = this.state
    return this.request(action, { matchId, expectedRevision: revision, ...data }, requestId)
  }

  place(row: number, col: number): Promise<string> {
    return this.act('place_stone', { row, col })
  }

  get snapshots(): RoomStateView[] {
    return this.frames.flatMap(frame => (frame.type === 'room_state' ? [frame.data] : []))
  }

  get state(): RoomStateView {
    const state = this.snapshots.at(-1)
    if (!state) throw new Error('No snapshot yet')
    return state
  }

  get messages(): ChatMessage[] {
    return this.frames.flatMap(frame => (frame.type === 'chat_message' ? [frame.data] : []))
  }

  get systemTexts(): string[] {
    return this.messages.filter(message => message.isSystem).map(message => message.text)
  }

  get roomLists() {
    return this.frames.flatMap(frame => (frame.type === 'room_list' ? [frame.data] : []))
  }

  get authenticated() {
    return this.frames.flatMap(frame => (frame.type === 'authenticated' ? [frame.data] : []))[0]
  }

  untilState(what: string, matches: (state: RoomStateView) => boolean): Promise<RoomStateView> {
    return this.until(`a snapshot with ${what}`, () => {
      const state = this.snapshots.at(-1)
      return state && matches(state) ? state : null
    })
  }

  untilClosed(): Promise<{ code: number; reason: string }> {
    return this.until('the end of the connection', () => this.closed)
  }

  close(): void {
    this.socket.close(1000, 'bye')
  }
}

/** A browser that has signed in. */
export class Player {
  private constructor(
    readonly nickname: string,
    readonly playerId: string,
    readonly cookie: string
  ) {}

  static async register(nickname: string, cookie?: string): Promise<Player> {
    const response = await post('register', { body: registration(nickname), cookie })
    expect(response.status).toBe(200)
    const [session] = response.headers.get('Set-Cookie')!.split(';')
    const { playerId } = await response.json<{ playerId: string }>()
    return new Player(nickname, playerId, session!)
  }

  async verify(): Promise<VerifyResponse> {
    const response = await post('verify', { cookie: this.cookie })
    expect(response.status).toBe(200)
    return response.json()
  }

  /** The room the lobby has this player in. */
  async roomId(): Promise<string | null> {
    const session = await this.verify()
    if (!session.valid) throw new Error('The session has ended')
    return session.roomId
  }

  requestTicket(target: TicketRequest): Promise<Response> {
    return post('ticket', { body: target, cookie: this.cookie })
  }

  async ticket(roomId?: string): Promise<string> {
    const response = await this.requestTicket(
      roomId === undefined ? { target: 'lobby' } : { target: 'room', roomId }
    )
    expect(response.status).toBe(200)
    return (await response.json<{ ticket: string }>()).ticket
  }

  logout(): Promise<Response> {
    return post('logout', { cookie: this.cookie })
  }

  /** Opens a socket and authenticates, whatever comes of it. */
  async connect(roomId?: string, ticket?: string): Promise<TestSocket> {
    ticket ??= await this.ticket(roomId)
    const socket = await TestSocket.open(roomId)
    socket.authenticate(ticket)
    return socket
  }

  /** Opens a socket to the lobby, as only pages of earlier releases do. */
  async enterLobby(): Promise<TestSocket> {
    const socket = await this.connect()
    await socket.until('the room list', () => socket.roomLists.length > 0)
    return socket
  }

  async enterRoom(roomId: string, ticket?: string): Promise<TestSocket> {
    const socket = await this.connect(roomId, ticket)
    await socket.until('the first snapshot', () => socket.snapshots.length > 0)
    return socket
  }

  requestRooms(protocolVersion: unknown = PROTOCOL_VERSION): Promise<Response> {
    const url = `${API}/rooms?protocolVersion=${protocolVersion}`
    return exports.default.fetch(new Request(url, { headers: { Cookie: this.cookie } }))
  }

  /** The list of rooms, as this player sees it in the lobby. */
  async rooms(): Promise<LobbyRoom[]> {
    const response = await this.requestRooms()
    expect(response.status).toBe(200)
    const { playerId, rooms } = roomsResponseSchema.parse(await response.json())
    expect(playerId).toBe(this.playerId)
    return rooms
  }

  /** Asks the lobby for a place in a room. Returns its answer, or the code of its refusal. */
  async enter(
    data: { roomId: string } | { name: string; config: RoomConfig },
    requestId = newRequestId()
  ): Promise<EnterResponse | string> {
    const action = 'roomId' in data ? 'join_room' : 'create_room'
    const body = { playerId: this.playerId, action, requestId, data }
    const response = await post('enter', { body, cookie: this.cookie })
    return response.ok ? enterResponseSchema.parse(await response.json()) : errorCode(response)
  }

  /** Leaves through the lobby. Returns `ok` or the code of its refusal. */
  async leave(requestId = newRequestId()): Promise<string> {
    const body = { playerId: this.playerId, action: 'leave_room', requestId }
    const response = await post('leave', { body, cookie: this.cookie })
    return response.status === 204 ? 'ok' : errorCode(response)
  }

  private async expectPlace(data: Parameters<Player['enter']>[0]): Promise<EnterResponse> {
    const answer = await this.enter(data)
    if (typeof answer === 'string') throw new Error(`Refused with ${answer}`)
    return answer
  }

  /** Reserves a new room without going there. */
  reserveNew(config: Partial<RoomConfig> = {}): Promise<EnterResponse> {
    return this.expectPlace({ name: '测试房间', config: { ...DEFAULT_ROOM_CONFIG, ...config } })
  }

  async createRoom(config?: Partial<RoomConfig>): Promise<string> {
    return (await this.reserveNew(config)).roomId
  }

  /** Reserves a place without going there. */
  async reserve(roomId: string): Promise<EnterResponse> {
    const isListed = async () => {
      expect((await this.rooms()).map(room => room.id)).toContain(roomId)
    }
    await vi.waitFor(isListed, { interval: 5 })
    return this.expectPlace({ roomId })
  }

  async join(roomId: string): Promise<TestSocket> {
    const { ticket } = await this.reserve(roomId)
    return this.enterRoom(roomId, ticket)
  }
}

export interface Table {
  roomId: string
  players: Player[]
  sockets: TestSocket[]
}

/** Opens a room with a host, an opponent and any number of spectators, in this order. */
export async function openRoom(
  nicknames: string[],
  config: Partial<RoomConfig> = {}
): Promise<Table> {
  const players: Player[] = []
  const sockets: TestSocket[] = []
  let roomId = ''
  for (const nickname of nicknames) {
    const player = await Player.register(nickname)
    if (players.length === 0) {
      const entry = await player.reserveNew(config)
      roomId = entry.roomId
      sockets.push(await player.enterRoom(roomId, entry.ticket))
    } else {
      sockets.push(await player.join(roomId))
    }
    players.push(player)
  }
  await settle(sockets)
  return { roomId, players, sockets }
}

/** Waits until all sockets have the same newest snapshot. */
export async function settle(sockets: TestSocket[]): Promise<void> {
  const newest = () => Math.max(...sockets.map(socket => socket.state.revision))
  for (const socket of sockets) {
    await socket.untilState('the newest revision', state => state.revision === newest())
  }
}

/** Starts a match between the first two. The host plays black in the first match of a room. */
export async function startMatch({ sockets }: Table): Promise<void> {
  const [host, opponent] = sockets
  expect(await host!.request('toggle_ready', { ready: true })).toBe('ok')
  expect(await opponent!.request('toggle_ready', { ready: true })).toBe('ok')
  await settle(sockets)
  expect(host!.state.status).toBe('playing')
}

/** Lets both players place their stones in turn, the player whose turn it is first. */
export async function playMoves({ sockets }: Table, moves: [number, number][]): Promise<void> {
  const [host, opponent] = sockets
  for (const [row, col] of moves) {
    const socket = host!.state.turn === host!.state.hostColor ? host! : opponent!
    expect(await socket.place(row, col)).toBe('ok')
    await settle(sockets)
  }
}

/** Nine moves with which black completes the top row from the left. */
export const BLACK_WINS: [number, number][] = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
  [0, 2],
  [1, 2],
  [0, 3],
  [1, 3],
  [0, 4]
]
