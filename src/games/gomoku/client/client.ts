import {
  CHAT_HISTORY_LIMIT,
  COMPLETED_REQUESTS_KEPT,
  CONNECTION_RENEWAL_MS,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TIMEOUT_MS,
  LOBBY_POLL_MAX_MS,
  LOBBY_POLL_MIN_MS,
  RECONNECT_BASE_DELAY_MS,
  RECONNECT_MAX_DELAY_MS,
  RECONNECT_RESET_AFTER_MS,
  REQUEST_RESEND_WINDOW_MS,
  RETRACT_COOLDOWN_MS,
  ROOM_BACKGROUND_LIMIT_MS
} from '@shared/gomoku/limits'
import { chatPace, extendBusy } from '@shared/gomoku/pace'
import {
  CLOSE,
  DEFAULT_ROOM_CONFIG,
  enterRequestSchema,
  HEARTBEAT_PING,
  HEARTBEAT_PONG,
  leaveRequestSchema,
  PROTOCOL_VERSION,
  roomClientFrameSchema,
  type AuthenticateFrame,
  type ChatMessage,
  type ClientAction,
  type Coord,
  type EnterRequest,
  type EnterResponse,
  type LeaveRequest,
  type LobbyRoom,
  type RoomClientFrame,
  type RoomConfig,
  type RoomStateView,
  type ServerFrame,
  type TicketRequest
} from '@shared/gomoku/protocol'
import { cleanDisplayText, normalizeNickname } from '@shared/gomoku/text'
import {
  RealtimeConnection,
  type Destination,
  type PolledDestination,
  type PollResult,
  type RealtimeState,
  type RetryPace
} from '@/lib/realtime/connection'
import { watchPage, type WatchedPage } from '@/lib/realtime/page'
import type { Reply } from '@/lib/realtime/pending-requests'
import { createRandomId } from '@/lib/realtime/random-id'
import { TabOwnership, type Ownership } from '@/lib/realtime/tab-ownership'
import { createGomokuApi, type GomokuApi } from './api'
import { readServerFrame } from './server-frame'
import { describeChanges } from './snapshot-events'
import type { ActionResult, ClientErrorCode, GomokuClient, GomokuEvent, GomokuState } from './types'

/** Replaces the facilities of the browser in tests. */
export interface GomokuClientOptions {
  origin?: string
  fetch?: typeof fetch
  createSocket?: (url: string) => WebSocket
  random?: () => number
  page?: LoadedPage
}

/**
 * What outlives a client. Going to the catalog and back creates a new one, but it still runs the code
 * that the page was loaded with. Only a reload changes that, so this must never be stored.
 */
interface LoadedPage {
  isOutdated: boolean
}

const THIS_PAGE: LoadedPage = { isOutdated: false }

/** Has no side effects before start(). */
export function createGomokuClient(options: GomokuClientOptions = {}): GomokuClient {
  return new Client(options)
}

type FrameData<T extends ServerFrame['type']> = Extract<ServerFrame, { type: T }>['data']
/** The lobby takes requests over HTTP, a room over its socket. */
type LobbyRequest = EnterRequest | LeaveRequest
type OutgoingFrame = LobbyRequest | RoomClientFrame
/** Only an entry is answered with more than that it has worked. */
type Ack = EnterResponse | null
type ServerReply = Reply<Ack, ClientErrorCode>
type WithoutIds<F> = F extends OutgoingFrame ? Omit<F, 'requestId' | 'playerId'> : never
type RequestBody = WithoutIds<OutgoingFrame>
type EntryBody = Extract<RequestBody, { action: 'create_room' | 'join_room' }>

/** A public call that is still under way. */
interface Call {
  action: ClientAction
  result: Promise<ActionResult>
  resolve(result: ActionResult): void
}

/** createRoom() or joinRoom(), from the request to the lobby until the first snapshot of the room. */
interface Entry {
  call: Call
  roomId: string | null // null until the lobby has picked the code of a new room
  isAccepted: boolean // the lobby has reserved the place
  ticket: string | null // came with the place, for the first attempt to get there
}

/** leaveRoom(), until the server has confirmed that the player is out. */
interface Departure {
  call: Call
  /** The same for every attempt. The lobby then knows one that arrives after the player has moved on. */
  requestId: string
  roomId: string | null // null for a new room whose code has not arrived
  /** A cancelled entry that the lobby has yet to answer. Leaving first would let the entry win. */
  openEntry: Entry | null
  isSent: boolean
  /** The lobby has refused. What verify says next decides whether the player is out regardless. */
  failure: ClientErrorCode | null
}

const TAB_KEY = 'gomoku_tab'
const STEP_TIMEOUT_MS = 10_000
const RESIGN_ATTEMPTS = 3
const LOBBY: TicketRequest = { target: 'lobby' }
const OK: ActionResult = { ok: true }

const OUTSIDE_ROOM = {
  enteringRoomId: null,
  room: null,
  chat: [],
  pendingMove: null,
  retractReadyAt: null,
  chatBusyUntil: null
} satisfies Partial<GomokuState>

const INITIAL_STATE: GomokuState = {
  ...OUTSIDE_ROOM,
  phase: 'starting',
  connection: { status: 'idle', attempt: 0, retryAt: null },
  player: null,
  rooms: null,
  pendingActions: new Set()
}

/**
 * Decides where the player belongs and keeps what the page shows.
 *
 * #target is the one place the connection leads to. While #mustVerify is set it is only a guess, and
 * the next attempt asks the server first. #entry and #departure are the two operations that move the
 * player. They outlive single connections, and at most one of them exists.
 *
 * An attempt reads these fields at once, so they have to be right before connect() is called.
 */
class Client implements GomokuClient {
  readonly #api: GomokuApi
  readonly #socketUrl: string
  readonly #connection: RealtimeConnection<OutgoingFrame, Ack, ClientErrorCode>
  readonly #ownership = new TabOwnership(TAB_KEY)
  readonly #page: LoadedPage

  #state = INITIAL_STATE
  readonly #listeners = new Set<() => void>()
  readonly #eventListeners = new Set<(event: GomokuEvent) => void>()
  #events: GomokuEvent[] = []
  #isPublishing = false

  /** Everything between one start() and its dispose(). */
  #run: { controller: AbortController; page: WatchedPage } | null = null
  #halted: 'replaced' | 'outdated' | null = null
  #target = LOBBY
  #mustVerify = true
  /**
   * Another tab may have had the session, so the room that verify names next can be another visit. A
   * room that turns the player away is no reason for this doubt, or they could never leave it.
   */
  #isVisitInDoubt = false
  #entry: Entry | null = null
  #departure: Departure | null = null
  readonly #calls = new Set<Call>()

  /**
   * Nobody needs to know at once what happens there, so it is not worth a socket. #request() builds
   * nothing but lobby requests while the connection leads there.
   */
  readonly #lobby: PolledDestination<OutgoingFrame, Ack, ClientErrorCode> = {
    poll: signal => this.#pollRooms(signal),
    send: (request, signal, isRepeated) =>
      this.#askLobby(request as LobbyRequest, signal, isRepeated)
  }

  #registration: Promise<ActionResult> | null = null
  #logout: Promise<ActionResult> | null = null
  #isRevoked = false
  /** Why a room last turned the player away, for the message in the lobby. */
  #refusal: ClientErrorCode | null = null
  /** The last error of this connection that answered no request. It explains a close that follows. */
  #serverError: ClientErrorCode | null = null

  constructor(options: GomokuClientOptions) {
    const origin = options.origin ?? location.origin
    this.#page = options.page ?? THIS_PAGE
    this.#api = createGomokuApi({
      origin,
      fetch: options.fetch ?? ((...request) => globalThis.fetch(...request))
    })
    this.#socketUrl = `${origin.replace(/^http/, 'ws')}/ws/gomoku`
    this.#connection = new RealtimeConnection(
      {
        prepare: signal => this.#prepare(signal),
        receive: (text, isLate) => this.#receive(text, isLate),
        lost: closeCode => this.#onLost(closeCode),
        isNeeded: () => this.#isNeeded(),
        changed: state => this.#onConnectionChanged(state)
      },
      {
        ping: HEARTBEAT_PING,
        pong: HEARTBEAT_PONG,
        heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
        heartbeatTimeoutMs: HEARTBEAT_TIMEOUT_MS,
        stepTimeoutMs: STEP_TIMEOUT_MS,
        reconnectBaseMs: RECONNECT_BASE_DELAY_MS,
        reconnectMaxMs: RECONNECT_MAX_DELAY_MS,
        reconnectResetAfterMs: RECONNECT_RESET_AFTER_MS,
        requestTimeLimitMs: REQUEST_RESEND_WINDOW_MS,
        pollMinMs: LOBBY_POLL_MIN_MS,
        pollMaxMs: LOBBY_POLL_MAX_MS,
        renewAfterMs: CONNECTION_RENEWAL_MS,
        replacedCode: CLOSE.SESSION_REPLACED.code,
        maxRepeatableRequests: COMPLETED_REQUESTS_KEPT,
        createSocket: options.createSocket ?? (url => new WebSocket(url)),
        random: options.random ?? Math.random
      }
    )
  }

  // Reading

  getState(): GomokuState {
    return this.#state
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  onEvent(listener: (event: GomokuEvent) => void): () => void {
    this.#eventListeners.add(listener)
    return () => this.#eventListeners.delete(listener)
  }

  // Lifetime

  start(): void {
    if (this.#run) return
    this.#run = {
      controller: new AbortController(),
      page: watchPage({
        onOffline: () => this.#connection.abandon(),
        onWake: reason => this.#connection.wake(reason),
        onActivity: () => this.#connection.hurry(),
        onHide: () => this.#ownership.release()
      })
    }
    if (this.#page.isOutdated) {
      this.#halt('outdated', 'PROTOCOL_MISMATCH')
      return
    }
    this.#ownership.claim()
    this.#verifyNow()
  }

  dispose(): void {
    if (!this.#run) return
    this.#run.controller.abort()
    this.#run.page.unwatch()
    this.#run = null
    this.#ownership.release()
    this.#reset('starting', 'NOT_CONNECTED')
    this.#events = []
  }

  resume(): void {
    if (!this.#run || this.#state.phase === 'signed-out' || this.#halted === 'outdated') return
    const isTakeover = this.#halted === 'replaced' || this.#ownership.check() !== 'kept'
    this.#ownership.claim()
    if (isTakeover) {
      this.#halted = null
      this.#distrustState()
      this.#connection.connect()
    } else {
      this.#connection.wake('visible')
    }
  }

  // Session

  register(nickname: string): Promise<ActionResult> {
    if (this.#halted === 'outdated') return refuse('PROTOCOL_MISMATCH')
    if (!this.#run || this.#state.phase !== 'signed-out') return refuse('NOT_CONNECTED')
    const cleaned = normalizeNickname(nickname)
    if (!cleaned) return refuse('INVALID_NICKNAME')
    const { signal } = this.#run.controller
    this.#registration ??= this.#register(cleaned, signal).finally(() => {
      if (!signal.aborted) this.#registration = null
    })
    return this.#registration
  }

  async #register(nickname: string, signal: AbortSignal): Promise<ActionResult> {
    if (this.#ownership.check() !== 'kept') {
      // Another tab may have signed in since. The server ends the session of a browser that registers
      // again, and with it a game that the other tab may be playing.
      const session = await this.#api.verify(signal)
      if (signal.aborted) return failure('NOT_CONNECTED')
      if (!session.ok) return session
      this.#ownership.claim()
      if (session.data.valid) {
        // Go on as if the page had just been loaded.
        this.#set({ phase: 'starting' })
        this.#verifyNow()
        return OK
      }
    }

    const answer = await this.#api.register(nickname, signal)
    if (signal.aborted) return failure('NOT_CONNECTED')
    if (!answer.ok) {
      if (answer.code === 'PROTOCOL_MISMATCH') this.#halt('outdated', answer.code)
      return answer
    }

    this.#ownership.claim()
    this.#mustVerify = false
    this.#set({ phase: 'lobby', player: answer.data })
    this.#connection.connect()
    return OK
  }

  signOut(): Promise<ActionResult> {
    if (!this.#run) return refuse('NOT_CONNECTED')
    // Even if this page owns the session, it may have taken it over from a newer one, and cannot see
    // the match that would end with it.
    if (this.#halted === 'outdated') return refuse('PROTOCOL_MISMATCH')
    if (this.#state.phase === 'signed-out') return Promise.resolve(OK)
    if (this.#logout) return this.#logout
    // The tabs share one cookie. The session behind it can be in use in another tab, or belong to
    // another player than the one on this page.
    if (this.#halted === 'replaced' || !this.#isUpToDate()) return refuse('NOT_CONNECTED')
    this.#logout = this.#logOut(this.#run.controller.signal)
    return this.#logout
  }

  async #logOut(signal: AbortSignal): Promise<ActionResult> {
    const answer = await this.#api.logout(signal)
    if (signal.aborted) return failure('NOT_CONNECTED')
    this.#logout = null
    if (!answer.ok && answer.code !== 'INVALID_SESSION' && !this.#isRevoked) return answer
    const isOutdated = this.#halted === 'outdated'
    this.#reset('signed-out', 'NOT_CONNECTED')
    // Only a reload changes that.
    if (isOutdated) this.#halt('outdated', 'PROTOCOL_MISMATCH')
    return OK
  }

  /** The server no longer knows the session. */
  #endSession(): void {
    if (this.#logout) {
      // The player asked for this. Stay on the page until the logout is answered: that answer clears
      // the cookie, and would take the new one of a quick registration with it.
      this.#isRevoked = true
      this.#abandonCalls('NOT_CONNECTED')
      this.#connection.stop('NOT_CONNECTED')
      return
    }
    const wasSignedIn = this.#state.player !== null
    this.#reset('signed-out', 'INVALID_SESSION')
    if (wasSignedIn) this.#emit({ type: 'signed_out' })
  }

  /** Forgets everything. Calls that are still under way fail with the code. */
  #reset(phase: 'starting' | 'signed-out', code: ClientErrorCode): void {
    this.#abandonCalls(code)
    this.#connection.stop(code)
    this.#calls.clear()
    this.#registration = null
    this.#logout = null
    this.#isRevoked = false
    this.#halted = null
    this.#target = LOBBY
    this.#mustVerify = true
    this.#isVisitInDoubt = false
    this.#refusal = null
    this.#set({ ...INITIAL_STATE, phase })
  }

  // Entering a room

  createRoom(name: string, config: Partial<RoomConfig> = {}): Promise<ActionResult> {
    const roomName = cleanDisplayText(name) || `${this.#state.player?.nickname}的房间`
    return this.#enterRoom(null, {
      action: 'create_room',
      data: { name: roomName, config: { ...DEFAULT_ROOM_CONFIG, ...config } }
    })
  }

  joinRoom(roomId: string): Promise<ActionResult> {
    return this.#enterRoom(roomId, { action: 'join_room', data: { roomId } })
  }

  #enterRoom(roomId: string | null, body: EntryBody): Promise<ActionResult> {
    const isMoving = this.#entry !== null || this.#departure !== null
    if (isMoving || !this.#isLive('lobby') || !this.#isUpToDate()) return refuse('NOT_CONNECTED')
    const entry: Entry = {
      call: this.#begin(body.action),
      roomId,
      isAccepted: false,
      ticket: null
    }
    this.#entry = entry
    void this.#requestEntry(entry, body)
    return entry.call.result
  }

  async #requestEntry(entry: Entry, body: EntryBody): Promise<void> {
    const reply = await this.#request(body)
    const roomId = (reply.ok ? reply.ack?.roomId : null) ?? entry.roomId
    if (this.#departure?.openEntry === entry) {
      this.#continueDeparture(this.#departure, roomId, reply)
      return
    }
    // Verify may have found the new place before a lost reply could be repeated.
    if (this.#entry !== entry || entry.isAccepted) return

    if (reply.ok) {
      // Only the answer to a departure is empty.
      entry.ticket = reply.ack!.ticket
      this.#headFor(roomId!)
      this.#connection.connect()
      return
    }
    this.#finishEntry(reply)
    // The player holds a place that this page does not know about, or may hold one.
    if (reply.code === 'ALREADY_IN_ROOM' || reply.code === 'TIMEOUT') this.#verifyNow()
  }

  // Leaving a room

  leaveRoom(): Promise<ActionResult> {
    if (this.#departure) return this.#departure.call.result
    if (this.#connection.status === 'idle') return refuse('NOT_CONNECTED')
    const { phase, room, enteringRoomId } = this.#state
    const roomId = room?.id ?? enteringRoomId ?? this.#entry?.roomId ?? null
    if (!roomId && !this.#entry) {
      return phase === 'lobby' ? Promise.resolve(OK) : refuse('NOT_CONNECTED')
    }

    const departure: Departure = {
      call: this.#begin('leave_room'),
      requestId: createRandomId(),
      roomId,
      openEntry: this.#entry?.isAccepted === false ? this.#entry : null,
      isSent: false,
      failure: null
    }
    this.#departure = departure
    this.#finishEntry(failure('CANCELLED'))
    this.#set({ enteringRoomId: null, phase: room ? 'room' : 'lobby' })

    if (this.#isLive('room')) void this.#sendLeave(departure)
    else if (!departure.openEntry) this.#leaveThroughLobby(departure)
    return departure.call.result
  }

  /** The lobby has answered the entry that this departure cancels. */
  #continueDeparture(departure: Departure, roomId: string | null, reply: ServerReply): void {
    departure.openEntry = null
    departure.roomId = roomId
    if (reply.ok) {
      this.#leaveThroughLobby(departure)
    } else if (reply.code === 'TIMEOUT') {
      // The entry may still be on its way, and must not be overtaken by the departure. So this ends
      // the request, if there is one, and asks where the player is.
      this.#connection.connect()
    } else {
      // A refused entry leaves nothing to undo. If the player turns out to be in another room, that is
      // not the one they have just given up.
      this.#finishDeparture(OK)
      if (reply.code === 'ALREADY_IN_ROOM') this.#verifyNow()
    }
  }

  /** The lobby can end a membership while the room itself is out of reach. */
  #leaveThroughLobby(departure: Departure): void {
    if (this.#isLive('lobby')) {
      void this.#sendLeave(departure)
    } else if (this.#target.target === 'room') {
      this.#aim(LOBBY)
      this.#connection.connect()
    }
    // Otherwise the way to the lobby is already being sought, and its first answer goes on here.
  }

  async #sendLeave(departure: Departure): Promise<void> {
    // A room ends the visit of this socket, but the lobby ends whatever visit the player is on.
    if (this.#target.target === 'lobby' && !this.#isUpToDate()) return
    departure.isSent = true
    // The connection must not repeat it by itself. If it breaks, verify has to be asked first.
    const { requestId } = departure
    const options = { requestId, survivesReconnect: false }
    const reply = await this.#request({ action: 'leave_room' }, options)
    if (this.#departure !== departure) return
    departure.isSent = false

    const wasAtRoom = this.#target.target === 'room'
    if (reply.ok || reply.code === 'NOT_ROOM_MEMBER') {
      this.#settleInLobby(null)
      if (wasAtRoom) this.#connection.connect()
    } else if (reply.code === 'TIMEOUT' && (wasAtRoom || !this.#isLive('lobby'))) {
      this.#leaveThroughLobby(departure)
    } else if (wasAtRoom) {
      this.#finishDeparture(reply)
    } else {
      departure.failure = reply.code
      this.#verifyNow()
    }
  }

  // Other actions

  async refreshRooms(): Promise<ActionResult> {
    if (!this.#isLive('lobby')) return failure('NOT_CONNECTED')
    const result = await this.#connection.refresh()
    if (result === 'slow') return failure('RATE_LIMITED')
    if (result !== 'soon') return OK
    // The connection to the lobby also ends when the player goes to a room.
    return failure(this.#target.target === 'lobby' ? 'NOT_CONNECTED' : 'CANCELLED')
  }

  setReady(ready: boolean): Promise<ActionResult> {
    return this.#perform('room', { action: 'toggle_ready', data: { ready } })
  }

  async placeStone({ row, col }: Coord): Promise<ActionResult> {
    const { room, pendingMove } = this.#state
    if (!room || !this.#isLive('room')) return failure('NOT_CONNECTED')
    const isTurn = room.status === 'playing' && room.turn === room.self.color
    if (!isTurn || pendingMove || isOccupied(room, { row, col })) {
      return failure('PERMISSION_DENIED')
    }

    const move = { row, col }
    this.#set({ pendingMove: move })
    const result = await this.#performInMatch(match => ({
      action: 'place_stone',
      data: { ...match, ...move }
    }))
    // By now this can be another move, in the next match.
    if (this.#state.pendingMove === move) this.#set({ pendingMove: null })
    return result
  }

  async requestRetract(): Promise<ActionResult> {
    const result = await this.#performInMatch(match => ({ action: 'request_retract', data: match }))
    // Counted from the reply, so that it does not end before the cooldown on the server.
    if (result.ok) this.#set({ retractReadyAt: Date.now() + RETRACT_COOLDOWN_MS })
    return result
  }

  respondRetract(agree: boolean): Promise<ActionResult> {
    return this.#performInMatch(match => ({ action: 'retract_respond', data: { ...match, agree } }))
  }

  /**
   * A player gives up the match and not a position, so a stone that arrives at the same moment is no
   * reason to ask them again. The server sends every change before it refuses a request for being
   * outdated, so by then the state holds the revision to repeat it with.
   */
  async resign(): Promise<ActionResult> {
    const { room } = this.#state
    if (!room || !this.#isLive('room')) return failure('NOT_CONNECTED')
    const { matchId } = room
    if (!matchId) return failure('PERMISSION_DENIED')

    const call = this.#begin('resign')
    let expectedRevision = room.revision
    let reply: ServerReply
    for (let attempt = 1; ; attempt++) {
      reply = await this.#request({ action: 'resign', data: { matchId, expectedRevision } })
      const { room: current } = this.#state
      const isStale = !reply.ok && reply.code === 'STALE_STATE'
      const isStillPlaying = current?.matchId === matchId && current.status === 'playing'
      if (!isStale || !isStillPlaying || attempt === RESIGN_ATTEMPTS) break
      expectedRevision = current.revision
    }
    this.#finish(call, reply.ok ? OK : reply)
    return call.result
  }

  configureRoom(changes: Partial<RoomConfig>): Promise<ActionResult> {
    return this.#perform('room', { action: 'configure_room', data: { config: changes } })
  }

  claimSeat(): Promise<ActionResult> {
    return this.#perform('room', { action: 'claim_seat' })
  }

  /**
   * Counts the messages as the server does, so that the player waits instead of being refused. A
   * message counts from its reply on, because the server has counted it before that.
   */
  async sendChat(text: string): Promise<ActionResult> {
    const result = await this.#perform('room', { action: 'send_chat', data: { text } })
    const { room, chatBusyUntil } = this.#state
    if (!room) return result
    const pace = chatPace(room.config)
    if (result.ok) {
      this.#set({ chatBusyUntil: extendBusy(chatBusyUntil ?? 0, Date.now(), pace) })
    } else if (result.code === 'RATE_LIMITED') {
      // The server has probably counted messages from before this page was loaded again.
      this.#set({ chatBusyUntil: Date.now() + pace.burst * pace.intervalMs })
    }
    return result
  }

  /** Names the position the player is looking at, so that the server can refuse an outdated one. */
  #performInMatch(
    build: (match: { matchId: string; expectedRevision: number }) => RequestBody
  ): Promise<ActionResult> {
    const { room } = this.#state
    if (!room || !this.#isLive('room')) return refuse('NOT_CONNECTED')
    if (!room.matchId) return refuse('PERMISSION_DENIED')
    const match = { matchId: room.matchId, expectedRevision: room.revision }
    return this.#perform('room', build(match))
  }

  async #perform(where: TicketRequest['target'], body: RequestBody): Promise<ActionResult> {
    if (!this.#isLive(where)) return failure('NOT_CONNECTED')
    const call = this.#begin(body.action)
    const reply = await this.#request(body)
    this.#finish(call, reply.ok ? OK : reply)
    return call.result
  }

  // Requests and calls

  #isLive(where: TicketRequest['target']): boolean {
    return this.#connection.status === 'synced' && this.#target.target === where
  }

  #request(
    body: RequestBody,
    { requestId = createRandomId(), survivesReconnect = true } = {}
  ): Promise<ServerReply> {
    const isLobby = this.#target.target === 'lobby'
    const lobbySchema = body.action === 'leave_room' ? leaveRequestSchema : enterRequestSchema
    const frame = isLobby
      ? lobbySchema.safeParse({ ...body, requestId, playerId: this.#state.player?.playerId })
      : roomClientFrameSchema.safeParse({ ...body, requestId })
    if (!frame.success) return refuse('INVALID_PAYLOAD')
    return this.#connection.request(requestId, frame.data, { survivesReconnect })
  }

  #begin(action: ClientAction): Call {
    let resolve!: Call['resolve']
    const result = new Promise<ActionResult>(settle => (resolve = settle))
    const call = { action, result, resolve }
    this.#calls.add(call)
    this.#updatePendingActions()
    return call
  }

  #finish(call: Call, result: ActionResult): void {
    if (this.#calls.delete(call)) this.#updatePendingActions()
    call.resolve(result)
  }

  #finishEntry(result: ActionResult): void {
    const entry = this.#entry
    this.#entry = null
    if (entry) this.#finish(entry.call, result)
  }

  #finishDeparture(result: ActionResult): void {
    const departure = this.#departure
    this.#departure = null
    if (departure) this.#finish(departure.call, result)
  }

  /** Settles the two operations that outlive a connection. The connection settles all others. */
  #abandonCalls(code: ClientErrorCode): void {
    this.#finishEntry(failure(code))
    this.#finishDeparture(failure(code))
  }

  #updatePendingActions(): void {
    const actions = new Set([...this.#calls].map(call => call.action))
    const current = this.#state.pendingActions
    const isSame =
      actions.size === current.size && [...actions].every(action => current.has(action))
    if (!isSame) this.#set({ pendingActions: actions })
  }

  // Finding the way

  async #prepare(
    signal: AbortSignal
  ): Promise<Destination<OutgoingFrame, Ack, ClientErrorCode> | RetryPace> {
    const isRenewal = this.#connection.status === 'synced'
    // Renewing a working connection must not move the player. Whatever does so connects anew, and
    // still has to find out whether another tab was there.
    if (isRenewal && (this.#mustVerify || this.#entry || this.#departure)) return 'soon'
    // Otherwise a tab that has come and gone without ending this connection has not changed anything.
    if (isRenewal && this.#ownership.check() === 'vacant') this.#ownership.claim()
    if (this.#checkOwnership() === 'taken') return 'soon'
    // The lobby ends whatever visit the player is on when it is told to leave, so that has to be
    // known to be the one they want to end.
    if (this.#mustVerify || this.#departure) {
      const session = await this.#api.verify(signal)
      if (signal.aborted) return 'soon'
      if (!session.ok) return paceAfter(session.code)
      if (!session.data.valid) {
        this.#endSession()
        return 'soon'
      }
      this.#mustVerify = false
      this.#identify(session.data)
      this.#locate(session.data.roomId)
      this.#isVisitInDoubt = false
    }

    const target = this.#target
    if (target.target === 'lobby') return this.#lobby
    let ticket = this.#entry?.ticket ?? null
    // It works only once.
    if (this.#entry) this.#entry.ticket = null
    if (!ticket) {
      const answer = await this.#api.issueTicket(target, signal)
      if (signal.aborted) return 'soon'
      if (!answer.ok) {
        if (answer.code === 'INVALID_SESSION') this.#endSession()
        if (answer.code === 'NOT_ROOM_MEMBER' && !isRenewal) this.#reconsider(answer.code)
        return paceAfter(answer.code)
      }
      ticket = answer.data.ticket
    }
    // Another tab may have opened in the meantime, and may even have closed again.
    if (!this.#isUpToDate()) return 'soon'

    this.#serverError = null
    const authentication: AuthenticateFrame = {
      action: 'authenticate',
      data: { protocolVersion: PROTOCOL_VERSION, ticket }
    }
    return {
      url: `${this.#socketUrl}?roomId=${target.roomId}`,
      firstFrame: JSON.stringify(authentication)
    }
  }

  /**
   * Has to be asked right before anything that would hit the wrong player or the wrong visit if this
   * page has missed something. If it may have, it finds out at once.
   */
  #isUpToDate(): boolean {
    const ownership = this.#checkOwnership()
    if (ownership === 'taken') return false
    // Starting over would only put off the answer, unless the claim has just turned out to be gone:
    // then the attempt under way may have been answered before the other tab did something.
    const isFindingOut = ownership === 'kept' && this.#connection.status === 'connecting'
    if (this.#mustVerify && !isFindingOut) this.#connection.connect()
    return !this.#mustVerify
  }

  /** Stops if another tab uses the session now, and claims it if it is vacant. */
  #checkOwnership(): Ownership {
    const ownership = this.#ownership.check()
    if (ownership === 'taken') this.#halt('replaced', 'NOT_CONNECTED')
    if (ownership === 'vacant') {
      this.#ownership.claim()
      this.#distrustState()
    }
    return ownership
  }

  /**
   * Another tab may have moved the player. Even the same room can be another visit by now, for which
   * neither the unanswered requests nor a departure were meant. What the page shows stays until verify
   * has answered, see #headFor().
   */
  #distrustState(): void {
    this.#mustVerify = true
    this.#isVisitInDoubt = true
    this.#refusal = null
    this.#connection.failRequests('TIMEOUT')
  }

  /**
   * Tabs share one cookie, so another tab can change who this one is. Nothing of the former player
   * may then reach the server in the name of the new one. Returns false after such a change.
   */
  #identify({ playerId, nickname }: { playerId: string; nickname: string }): boolean {
    const { player } = this.#state
    if (player?.playerId === playerId) return true
    if (player) {
      this.#connection.failRequests('TIMEOUT')
      this.#abandonCalls('NOT_CONNECTED')
      this.#refusal = null
      this.#forgetRoom(null)
      this.#set({ rooms: null })
    }
    this.#set({ player: { playerId, nickname } })
    return player === null
  }

  /** Verify has said which room the player is in. */
  #locate(roomId: string | null): void {
    const departure = this.#departure
    if (roomId === null) {
      // An entry that the lobby has yet to answer is repeated there, and its reply decides.
      const hasOpenEntry = this.#entry ? !this.#entry.isAccepted : !!departure?.openEntry
      if (!hasOpenEntry) this.#settleInLobby(this.#refusal)
    } else if (!departure) {
      this.#headFor(roomId)
    } else {
      const isInThatRoom = departure.roomId === null || departure.roomId === roomId
      const code = departure.failure ?? (this.#isVisitInDoubt ? 'TIMEOUT' : null)
      if (isInThatRoom && !code) {
        this.#aim(LOBBY)
      } else {
        this.#finishDeparture(isInThatRoom && code ? failure(code) : OK)
        this.#headFor(roomId)
      }
    }
    this.#refusal = null
  }

  /**
   * The player holds a place in this room. If the page shows that room already, it stays on the screen
   * until the room answers. After a doubt it does not, as it may show an earlier visit: a match can be
   * running by now in what looks like a waiting room, and leaving that one asks no question.
   */
  #headFor(roomId: string): void {
    this.#aim({ target: 'room', roomId })
    const entry = this.#entry
    if (entry && entry.roomId !== null && entry.roomId !== roomId) {
      this.#finishEntry(failure('ALREADY_IN_ROOM'))
    } else if (entry && this.#isVisitInDoubt) {
      // They have the place they asked for. Leaving it is no longer the same as calling off an entry.
      this.#finishEntry(OK)
    } else if (entry) {
      entry.roomId = roomId
      entry.isAccepted = true
    }
    if (this.#state.room?.id !== roomId || this.#isVisitInDoubt) this.#forgetRoom(roomId)
  }

  /**
   * Goes on as if the page had just been loaded. A page that showed a room does not turn into the
   * lobby for the moment that it usually takes to get to the next one.
   */
  #forgetRoom(enteringRoomId: string | null): void {
    const { phase } = this.#state
    this.#set({ ...OUTSIDE_ROOM, enteringRoomId, phase: phase === 'room' ? 'starting' : phase })
  }

  /** The player is in no room. Settles whatever was waiting for one. */
  #settleInLobby(code: ClientErrorCode | null): void {
    const { room, enteringRoomId } = this.#state
    const wasAtRoom = room !== null || enteringRoomId !== null
    const isAnswered = this.#entry !== null || this.#departure !== null
    this.#aim(LOBBY)
    this.#set({ ...OUTSIDE_ROOM, phase: 'lobby' })
    this.#finishDeparture(OK)
    this.#finishEntry(failure(code ?? 'ROOM_UNAVAILABLE'))
    if (wasAtRoom && !isAnswered) this.#emit({ type: 'room_lost', code })
  }

  #aim(target: TicketRequest): void {
    if (isSameTarget(target, this.#target)) return
    this.#target = target
    this.#connection.failRequests('TIMEOUT')
  }

  /** The room has turned the player away. The next attempt asks where they belong. */
  #reconsider(code: ClientErrorCode): void {
    this.#refusal = code
    this.#mustVerify = true
  }

  #verifyNow(): void {
    this.#mustVerify = true
    this.#connection.connect()
  }

  #halt(reason: 'replaced' | 'outdated', code: ClientErrorCode): void {
    this.#halted = reason
    if (reason === 'outdated') {
      this.#page.isOutdated = true
      // An outdated page cannot use the session, and a newer one has to be able to reconnect.
      this.#ownership.release()
    }
    this.#abandonCalls(code)
    this.#set({ enteringRoomId: null })
    this.#connection.stop(code)
  }

  // The lobby

  async #pollRooms(signal: AbortSignal): Promise<PollResult> {
    if (!this.#isUpToDate()) return 'soon'
    const answer = await this.#api.listRooms(signal)
    // Another tab may have opened in the meantime, and may even have closed again.
    if (signal.aborted || !this.#isUpToDate()) return 'soon'
    if (answer.ok && answer.data.playerId === this.#state.player?.playerId) {
      return this.#onRoomList(answer.data.rooms) ? 'changed' : 'unchanged'
    }
    if (answer.ok || answer.code === 'INVALID_SESSION') {
      // The session is over or belongs to somebody else. Verify knows which.
      this.#mustVerify = true
      return 'soon'
    }
    // An older release does not know this route. It is back if a newer one had to be withdrawn.
    if (answer.code === 'PROTOCOL_MISMATCH' || answer.code === 'NOT_FOUND') {
      this.#halt('outdated', 'PROTOCOL_MISMATCH')
    }
    return paceAfter(answer.code)
  }

  /** Returns whether anything is new. */
  #onRoomList(rooms: LobbyRoom[]): boolean {
    const isNew = JSON.stringify(rooms) !== JSON.stringify(this.#state.rooms)
    if (isNew) this.#set({ rooms })
    if (this.#connection.status !== 'synced') {
      this.#connection.confirm()
      const departure = this.#departure
      if (departure && !departure.openEntry && !departure.isSent) void this.#sendLeave(departure)
    }
    return isNew
  }

  /** Resolves with null if nobody knows whether the lobby has carried the request out. */
  async #askLobby(
    request: LobbyRequest,
    signal: AbortSignal,
    isRepeated: boolean
  ): Promise<ServerReply | null> {
    const answer =
      request.action === 'leave_room'
        ? await this.#api.leave(request, signal)
        : await this.#api.enter(request, signal)
    if (answer.ok) return { ok: true, ack: answer.data }
    if (signal.aborted) return null
    switch (answer.code) {
      case 'INVALID_SESSION':
        // As above. If it is still this player's, the request comes again.
        this.#mustVerify = true
        return null
      case 'NETWORK_ERROR':
      case 'INTERNAL_ERROR':
      case 'NOT_FOUND':
        return null
      case 'RATE_LIMITED':
        // The Worker refuses it before the lobby could tell whether the first one has worked.
        return isRepeated ? { ok: false, code: 'TIMEOUT' } : answer
      default:
        return answer
    }
  }

  // Connection

  #onLost(closeCode: number | null): RetryPace {
    switch (closeCode) {
      case CLOSE.UNAUTHORIZED.code:
        this.#mustVerify = true
        break
      case CLOSE.SESSION_REPLACED.code:
        this.#halt('replaced', 'NOT_CONNECTED')
        break
      case CLOSE.LEFT_ROOM.code:
      case CLOSE.ROOM_IDLE.code:
        if (this.#target.target === 'room') {
          this.#settleInLobby(closeCode === CLOSE.ROOM_IDLE.code ? 'ROOM_IDLE' : null)
          this.#connection.connect()
        }
        break
      case CLOSE.ROOM_UNAVAILABLE.code:
        this.#reconsider(this.#serverError ?? 'ROOM_UNAVAILABLE')
        break
      case CLOSE.PROTOCOL_MISMATCH.code:
        this.#halt('outdated', 'PROTOCOL_MISMATCH')
        break
      case CLOSE.SESSION_REVOKED.code:
        this.#endSession()
        break
      case CLOSE.POLICY_VIOLATION.code:
        return 'slow'
    }
    return 'soon'
  }

  /**
   * A page that nobody looks at does not need the list of rooms. It must not hold its connection to a
   * room for days either. A proxy can charge for that time, and to all others the room looks as if
   * somebody waited there.
   */
  #isNeeded(): boolean {
    const hiddenForMs = this.#run?.page.hiddenForMs() ?? 0
    if (hiddenForMs === 0) return true
    const isOnTheWay = this.#mustVerify || this.#entry !== null || this.#departure !== null
    if (this.#target.target === 'lobby' && !isOnTheWay) return false
    if (hiddenForMs < ROOM_BACKGROUND_LIMIT_MS) return true
    const { room } = this.#state
    if (!room || room.self.role === 'spectator') return false
    // A match would end without its player, and for one who is ready it may have begun by now. Whoever
    // is alone takes that back first, and the room decides whether it is too late.
    const { isReady } = room[room.self.role]!
    if (isReady && !(room.host && room.opponent)) void this.setReady(false)
    return isReady || room.status === 'playing'
  }

  #onConnectionChanged({ status, attempt, retryAt }: RealtimeState): void {
    const current = this.#state.connection
    const next = { status: this.#halted ?? status, attempt, retryAt }
    const isSame =
      current.status === next.status &&
      current.attempt === next.attempt &&
      current.retryAt === next.retryAt
    if (!isSame) this.#set({ connection: next })

    // By the time somebody looks at the page again, the room has probably given the place away.
    if (status === 'resting' && this.#target.target === 'room') this.#reconsider('AWAY')

    // The nearly blank screen is for a single attempt only. When the player's room is out of reach,
    // the lobby shows what is going on and offers a way out.
    const { phase, player } = this.#state
    const hasFailed = status === 'waiting' || this.#halted !== null
    if (phase === 'starting' && player && hasFailed) this.#set({ phase: 'lobby' })
  }

  #receive(text: string, isLate: boolean): void {
    const frame = readServerFrame(text)
    if (frame === 'unknown') return
    // The new connection has begun with a newer snapshot and repeats what was left unanswered, but
    // nobody repeats a message.
    if (isLate && frame !== 'invalid' && frame.type !== 'chat_message') return
    if (frame === 'invalid') {
      // Skipping it could leave a board on screen that is no longer true.
      console.error('Received an invalid frame')
      this.#connection.abandon()
      return
    }

    switch (frame.type) {
      case 'authenticated':
        this.#onAuthenticated(frame.data)
        break
      case 'room_state':
        if (this.#target.target === 'room' && this.#target.roomId === frame.data.id) {
          this.#onRoomState(frame.data)
        }
        break
      case 'chat_message':
        if (this.#target.target === 'room') this.#onChatMessage(frame.data, isLate)
        break
      case 'action_ack':
        this.#connection.settle(frame.data.requestId, { ok: true, ack: null })
        break
      case 'error_message':
        this.#onErrorMessage(frame.data)
    }
  }

  #onAuthenticated({ playerId, nickname, room }: FrameData<'authenticated'>): void {
    if (!this.#identify({ playerId, nickname })) {
      // Only verify knows where the new player belongs.
      this.#mustVerify = true
      this.#connection.abandon()
      return
    }
    if (room && !room.resumed) {
      // A new visit, even if the page still shows an earlier one to the same room.
      this.#connection.failRequests('TIMEOUT')
      this.#set({
        chat: OUTSIDE_ROOM.chat,
        pendingMove: null,
        retractReadyAt: null,
        chatBusyUntil: null
      })
    }
    this.#connection.adopt()
  }

  #onRoomState(room: RoomStateView): void {
    const { room: previous, pendingMove } = this.#state
    // The snapshot on screen belongs to this very connection exactly while it is synced.
    const isLive = this.#connection.status === 'synced' && previous !== null
    if (isLive && room.revision < previous.revision) return

    const isStillPending =
      pendingMove !== null &&
      previous?.matchId === room.matchId &&
      room.status === 'playing' &&
      !isOccupied(room, pendingMove)
    this.#set({
      phase: 'room',
      room,
      rooms: null,
      enteringRoomId: null,
      pendingMove: isStillPending ? pendingMove : null
    })
    if (isLive) {
      this.#emit(...describeChanges(previous, room))
    } else {
      this.#connection.confirm()
      this.#finishEntry(OK)
    }
  }

  #onChatMessage(message: ChatMessage, isLate: boolean): void {
    const { chat } = this.#state
    // A repeated request makes the server send the message again, under the same id.
    if (chat.some(({ id }) => id === message.id)) return
    // The new connection can have been quicker than the one that it has replaced.
    const next = isLate ? chat.findIndex(({ timestamp }) => timestamp > message.timestamp) : -1
    const position = next < 0 ? chat.length : next
    const messages = [...chat.slice(0, position), message, ...chat.slice(position)]
    this.#set({ chat: messages.slice(-CHAT_HISTORY_LIMIT) })
  }

  #onErrorMessage({ requestId, code }: FrameData<'error_message'>): void {
    if (requestId) this.#connection.settle(requestId, { ok: false, code })
    else this.#serverError = code
    if (code === 'INVALID_SESSION') {
      this.#mustVerify = true
      this.#connection.abandon()
    }
  }

  // Publishing

  #set(changes: Partial<GomokuState>): void {
    const keys = Object.keys(changes) as (keyof GomokuState)[]
    if (keys.every(key => Object.is(this.#state[key], changes[key]))) return
    this.#state = { ...this.#state, ...changes }
    this.#publishSoon()
  }

  #emit(...events: GomokuEvent[]): void {
    if (events.length === 0) return
    this.#events.push(...events)
    this.#publishSoon()
  }

  /**
   * Listeners run once the current step is complete. They see one consistent state for everything
   * that a frame has changed, and can call the client without cutting into a transition.
   */
  #publishSoon(): void {
    if (this.#isPublishing) return
    this.#isPublishing = true
    queueMicrotask(() => {
      this.#isPublishing = false
      const events = this.#events
      this.#events = []
      for (const listener of [...this.#listeners]) runSafely(listener)
      for (const event of events) {
        for (const listener of [...this.#eventListeners]) runSafely(() => listener(event))
      }
    })
  }
}

function runSafely(listener: () => void): void {
  try {
    listener()
  } catch (error) {
    console.error(error)
  }
}

function failure(code: ClientErrorCode): { ok: false; code: ClientErrorCode } {
  return { ok: false, code }
}

function refuse(code: ClientErrorCode): Promise<{ ok: false; code: ClientErrorCode }> {
  return Promise.resolve(failure(code))
}

function paceAfter(code: ClientErrorCode): RetryPace {
  return code === 'RATE_LIMITED' ? 'slow' : 'soon'
}

function isSameTarget(a: TicketRequest, b: TicketRequest): boolean {
  if (a.target === 'lobby' || b.target === 'lobby') return a.target === b.target
  return a.roomId === b.roomId
}

function isOccupied({ history }: RoomStateView, { row, col }: Coord): boolean {
  return history.some(move => move.row === row && move.col === col)
}
