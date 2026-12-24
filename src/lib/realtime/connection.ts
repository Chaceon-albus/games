import { backoffDelay } from './backoff'
import type { WakeReason } from './page'
import { PendingRequests, type LocalFailure, type Reply } from './pending-requests'

export type RealtimeStatus =
  | 'idle' // stopped
  | 'connecting' // from the first request of an attempt to the first snapshot
  | 'synced' // live, requests allowed
  | 'waiting' // lost, next attempt at retryAt
  | 'resting' // given up because nobody needed it, until the page is on screen again

export interface RealtimeState {
  status: RealtimeStatus
  attempt: number // consecutive failed attempts, 0 while synced
  retryAt: number | null // epoch ms
}

/** Where one attempt connects to, and the frame that authenticates it. */
export interface Destination {
  url: string
  firstFrame: string
}

/** How long to wait before the next attempt. A server that asked for quiet gets the longest delay. */
export type RetryPace = 'soon' | 'slow'

/**
 * What the owner of the connection decides. prepare() and lost() may also call connect() or stop()
 * themselves. That supersedes the attempt they were asked about, and their return value is ignored.
 */
export interface RealtimeHandlers {
  /**
   * Starts every attempt: finds the destination and fetches a fresh ticket for it. Has to settle by
   * itself, whatever happens to the network.
   */
  prepare(signal: AbortSignal): Promise<Destination | RetryPace>
  /**
   * Handles one text frame. Calls confirm() on the first snapshot, and adopt() once the server has
   * accepted a connection. A late frame comes from a connection that has been replaced meanwhile.
   */
  receive(text: string, isLate: boolean): void
  /** The attempt failed or the connection broke. The code is null if the server did not close it. */
  lost(closeCode: number | null): RetryPace
  /** Asked at every beat of a working connection. One that is not needed is given up. */
  isNeeded(): boolean
  /** The state has changed. */
  changed(state: RealtimeState): void
}

export interface RealtimeOptions {
  ping: string
  pong: string
  heartbeatIntervalMs: number
  heartbeatTimeoutMs: number
  /** For opening the socket, and again for authentication and the first snapshot. */
  stepTimeoutMs: number
  reconnectBaseMs: number
  reconnectMaxMs: number
  reconnectResetAfterMs: number
  requestTimeLimitMs: number
  /**
   * The age at which a connection is replaced at the latest, before something on the way ends it.
   * The last quarter is random, so that clients who have come all at once do not stay in step.
   */
  renewAfterMs: number
  /** The code with which the server closes a connection after it has accepted the next one. */
  replacedCode: number
  /** The server remembers only so many completed requests to recognise a repeated one by. */
  maxRepeatableRequests: number
  createSocket(url: string): WebSocket
  random(): number
}

/** The connection that takes over from a working one as soon as the server has accepted it. */
interface Successor {
  preparation: AbortController
  socket: WebSocket | null
  createdAt: number
  isAuthenticating: boolean
}

/**
 * Keeps one connection alive until it is told to stop.
 *
 *   idle --connect()--> connecting --confirm()--> synced
 *                         ^      \                 /
 *                         |       +----- lost ----+
 *                         +-- waiting <--+
 *
 * Every transition goes through #supersede(), which moves #attempt on and tears down what the old
 * attempt owned. Asynchronous callbacks compare their attempt with the current one before they act.
 * There is one timer for this, and the status says what it is for: the deadline of a connecting step,
 * the heartbeat while synced, or the next attempt while waiting.
 *
 * A second timer gives a synced connection a successor at a certain age. The status stays the same
 * until that one takes over, and also if it fails: then the timer tries again.
 *
 * One that nobody needs is closed at the next beat. It is then resting, and goes on with connecting as
 * soon as the page is shown.
 */
export class RealtimeConnection<Ack, Code extends string> {
  readonly #handlers: RealtimeHandlers
  readonly #options: RealtimeOptions
  readonly #requests: PendingRequests<Ack, Code>

  #status: RealtimeStatus = 'idle'
  #attempt = 0
  #failures = 0
  #retryAt: number | null = null

  #preparation: AbortController | null = null
  #socket: WebSocket | null = null
  #socketCreatedAt = 0
  #successor: Successor | null = null
  /** What it had sent before it was replaced may still be on the way. */
  #predecessor: WebSocket | null = null
  #timer: ReturnType<typeof setTimeout> | undefined
  #renewalTimer: ReturnType<typeof setTimeout> | undefined

  #stepStartedAt = 0
  #syncedAt = 0
  /** The server may have accepted a successor of this connection, even if that one has failed. */
  #hasOfferedSuccessor = false
  #pingSentAt = 0
  #isPingUnanswered = false
  #hasAskedAgain = false

  constructor(handlers: RealtimeHandlers, options: RealtimeOptions) {
    this.#handlers = handlers
    this.#options = options
    this.#requests = new PendingRequests(options.requestTimeLimitMs)
  }

  get status(): RealtimeStatus {
    return this.#status
  }

  /** Starts a new attempt now, in place of whatever is going on. Unanswered requests are kept. */
  connect(): void {
    this.#supersede()
    this.#setStatus('connecting')
    void this.#run(this.#attempt)
  }

  /** Stays idle until the next connect(). */
  stop(code: Code | LocalFailure): void {
    this.#requests.failAll(code)
    this.#supersede()
    this.#failures = 0
    this.#setStatus('idle')
  }

  /**
   * Gives up on a connection or an attempt that cannot work any more, and tries again after a delay.
   */
  abandon(): void {
    if (this.#status === 'connecting' || this.#status === 'synced') this.#lose(null)
  }

  /** The first snapshot is in. Repeats the requests that the previous connection left unanswered. */
  confirm(): void {
    if (this.#status !== 'connecting' || !this.#socket) return
    const socket = this.#socket
    this.#startLife()
    this.#setStatus('synced')
    this.#requests.resend(frame => socket.send(frame))
    this.#ping(socket)
  }

  /** The server has accepted a connection. If that is the successor, it takes over. */
  adopt(): void {
    const successor = this.#successor
    if (this.#status !== 'synced' || !successor?.socket) return
    const { socket, createdAt } = successor
    this.#successor = null
    this.#hasOfferedSuccessor = false
    discard(this.#predecessor)
    this.#predecessor = this.#socket
    this.#socket = socket
    this.#socketCreatedAt = createdAt
    this.#startLife()
    this.#failures = 0
    // Whatever the old connection has not answered by now, the server may have ignored.
    this.#requests.interrupt()
    this.#requests.resend(frame => socket.send(frame))
    this.#ping(socket)
  }

  /** Checks a connection that may have died unnoticed, or retries at once instead of waiting. */
  wake(reason: WakeReason): void {
    const isResting = this.#status === 'resting'
    // The network alone brings nobody back who could need the connection.
    if (this.#status === 'idle' || (isResting && reason === 'online')) return
    // Before `online` there was another network or none, so not even a socket that looks open is of
    // any use.
    if (isResting || this.#status === 'waiting' || reason === 'online') {
      this.connect()
    } else if (this.#status === 'connecting') {
      // An attempt from before the page was frozen may never finish.
      const isOverdue = Date.now() - this.#stepStartedAt >= this.#options.stepTimeoutMs
      if (isOverdue) this.connect()
    } else if (this.#socket?.readyState !== WebSocket.OPEN) {
      // The server may have closed it in favour of a successor. That one has a deadline of its own.
      if (!this.#successor?.isAuthenticating) this.#lose(null)
    } else if (!this.#isPingUnanswered) {
      // One that is still unanswered keeps its deadline. Asking anew would only put it off.
      this.#ping(this.#socket)
    }
  }

  /**
   * Sends a request and resolves with its reply. A request that loses its connection is repeated on
   * the next one, unless survivesReconnect is false. That one then fails with TIMEOUT.
   */
  request(id: string, frame: string, { survivesReconnect = true } = {}): Promise<Reply<Ack, Code>> {
    if (this.#status !== 'synced' || !this.#socket) {
      return Promise.resolve({ ok: false, code: 'NOT_CONNECTED' })
    }
    const { maxRepeatableRequests } = this.#options
    if (survivesReconnect && this.#requests.repeatableCount >= maxRepeatableRequests) {
      return Promise.resolve({ ok: false, code: 'RATE_LIMITED' })
    }
    const reply = this.#requests.add(id, frame, survivesReconnect)
    this.#socket.send(frame)
    // Finds out now whether the connection still works. Waiting for the next beat could take longer
    // than the request may live, and then nothing would be left to repeat.
    if (!this.#isPingUnanswered) this.#ping(this.#socket)
    return reply
  }

  settle(id: string, reply: Reply<Ack, Code>): void {
    this.#requests.settle(id, reply)
  }

  /** The unanswered requests were meant for another destination, and must not reach the next one. */
  failRequests(code: Code | LocalFailure): void {
    this.#requests.failAll(code)
  }

  async #run(attempt: number): Promise<void> {
    this.#stepStartedAt = Date.now()
    this.#preparation = new AbortController()
    let destination: Destination | RetryPace
    try {
      destination = await this.#handlers.prepare(this.#preparation.signal)
    } catch (error) {
      console.error(error)
      destination = 'soon'
    }
    if (attempt !== this.#attempt) return
    if (typeof destination === 'string') this.#wait(destination)
    else this.#open(attempt, destination)
  }

  #open(attempt: number, { url, firstFrame }: Destination): void {
    let socket: WebSocket
    try {
      socket = this.#options.createSocket(url)
    } catch (error) {
      console.error(error)
      this.#wait('soon')
      return
    }
    this.#socket = socket
    this.#socketCreatedAt = Date.now()
    this.#startStep()
    socket.onopen = () => {
      if (attempt !== this.#attempt) return
      this.#startStep()
      socket.send(firstFrame)
    }
    this.#listen(socket, attempt)
  }

  #listen(socket: WebSocket, attempt: number): void {
    socket.onmessage = event => {
      if (attempt === this.#attempt) this.#hear(socket, event.data)
    }
    // An error is always followed by a close event, so it needs no handler of its own.
    socket.onclose = event => {
      if (attempt === this.#attempt) this.#onClosed(socket, event.code)
    }
  }

  #onClosed(socket: WebSocket, code: number): void {
    const successor = this.#successor
    if (socket === successor?.socket) {
      this.#dropSuccessor()
      // Without the old connection there is nothing to go on with.
      if (this.#socket?.readyState !== WebSocket.OPEN) this.#lose(code)
    } else if (socket === this.#socket) {
      const isReplaced = code === this.#options.replacedCode && this.#hasOfferedSuccessor
      if (isReplaced && successor?.isAuthenticating) this.#awaitSuccessor()
      // Without a successor, the code does not tell who has taken over. The next attempt finds out.
      else this.#lose(isReplaced ? null : code)
    }
  }

  /**
   * The news that the server has accepted the successor can take longer than the end of the old
   * connection. Until then nothing may be sent, because only that frame tells whose connection it is.
   */
  #awaitSuccessor(): void {
    clearTimeout(this.#renewalTimer)
    // Keeps a request from asking the old connection, which would put the deadline off.
    this.#isPingUnanswered = true
    this.#startTimer(this.#options.stepTimeoutMs, () => this.connect())
  }

  /** Prepares the next connection while this one is in use, so that nobody notices the change. */
  async #renew(): Promise<void> {
    const attempt = this.#attempt
    const preparation = new AbortController()
    const successor: Successor = {
      preparation,
      socket: null,
      createdAt: 0,
      isAuthenticating: false
    }
    this.#dropSuccessor()
    this.#successor = successor
    try {
      const destination = await this.#handlers.prepare(preparation.signal)
      if (successor !== this.#successor) return
      if (typeof destination === 'string') {
        this.#dropSuccessor()
        return
      }
      const socket = this.#options.createSocket(destination.url)
      successor.socket = socket
      successor.createdAt = Date.now()
      socket.onopen = () => {
        if (successor !== this.#successor) return
        successor.isAuthenticating = true
        this.#hasOfferedSuccessor = true
        socket.send(destination.firstFrame)
      }
      this.#listen(socket, attempt)
    } catch (error) {
      console.error(error)
      if (successor === this.#successor) this.#dropSuccessor()
    }
  }

  #dropSuccessor(): void {
    const successor = this.#successor
    this.#successor = null
    successor?.preparation.abort()
    discard(successor?.socket ?? null)
  }

  #startLife(): void {
    const { renewAfterMs, random } = this.#options
    this.#syncedAt = Date.now()
    // Whatever ends connections at a certain age counts from their beginning.
    const age = Math.max(this.#syncedAt - this.#socketCreatedAt, 0)
    this.#renewAfter((renewAfterMs / 4) * (3 + random()) - age)
  }

  #renewAfter(delayMs: number): void {
    clearTimeout(this.#renewalTimer)
    this.#renewalTimer = setTimeout(() => {
      // One that got stuck makes room for the next. Preparing and opening may take a step each.
      this.#renewAfter(2 * this.#options.stepTimeoutMs)
      void this.#renew()
    }, delayMs)
  }

  #startStep(): void {
    this.#stepStartedAt = Date.now()
    this.#startTimer(this.#options.stepTimeoutMs, () => this.#lose(null))
  }

  #hear(socket: WebSocket, data: unknown): void {
    if (socket === this.#socket) {
      this.#isPingUnanswered = false
      this.#hasAskedAgain = false
    }
    if (typeof data !== 'string' || data === this.#options.pong) return
    this.#handlers.receive(data, socket === this.#predecessor)
  }

  #ping(socket: WebSocket): void {
    socket.send(this.#options.ping)
    this.#pingSentAt = Date.now()
    this.#isPingUnanswered = true
    this.#startTimer(this.#options.heartbeatTimeoutMs, () => this.#checkHeartbeat(socket))
  }

  #beat(socket: WebSocket): void {
    if (this.#handlers.isNeeded()) {
      this.#ping(socket)
      return
    }
    this.#supersede()
    this.#setStatus('resting')
  }

  /**
   * The pings go out at a steady interval even while frames keep arriving, because the server judges
   * this side by what it hears from it.
   */
  #checkHeartbeat(socket: WebSocket): void {
    const { heartbeatIntervalMs, heartbeatTimeoutMs } = this.#options
    // It has had long enough for its last frames.
    discard(this.#predecessor)
    this.#predecessor = null
    const sincePing = Date.now() - this.#pingSentAt
    if (this.#isPingUnanswered) {
      // A timer this late means that the page was throttled or frozen. The answer may be queued
      // right behind it, so ask once more before giving up.
      const isLate = sincePing >= 2 * heartbeatTimeoutMs
      if (!isLate || this.#hasAskedAgain) {
        this.#lose(null)
        return
      }
      this.#hasAskedAgain = true
      this.#ping(socket)
      return
    }
    // The clock may have been set back, which must not stretch the pause.
    const pause = Math.min(heartbeatIntervalMs - sincePing, heartbeatIntervalMs)
    if (pause > 0) this.#startTimer(pause, () => this.#beat(socket))
    else this.#beat(socket)
  }

  #lose(closeCode: number | null): void {
    this.#supersede()
    const attempt = this.#attempt
    const pace = this.#handlers.lost(closeCode)
    if (attempt === this.#attempt) this.#wait(pace)
  }

  #wait(pace: RetryPace): void {
    this.#supersede()
    this.#failures++
    const { reconnectBaseMs, reconnectMaxMs, random } = this.#options
    const baseMs = pace === 'slow' ? reconnectMaxMs : reconnectBaseMs
    const delay = backoffDelay(this.#failures, { baseMs, maxMs: reconnectMaxMs }, random)
    this.#retryAt = Date.now() + delay
    this.#startTimer(delay, () => this.connect())
    this.#setStatus('waiting')
  }

  /** Ends the current attempt, with its socket, its timer and its HTTP requests. */
  #supersede(): void {
    this.#attempt++
    clearTimeout(this.#timer)
    clearTimeout(this.#renewalTimer)
    this.#retryAt = null
    this.#preparation?.abort()
    this.#preparation = null

    discard(this.#socket)
    discard(this.#predecessor)
    this.#socket = null
    this.#predecessor = null
    this.#dropSuccessor()
    this.#hasOfferedSuccessor = false

    if (this.#status === 'synced') {
      const wasStable = Date.now() - this.#syncedAt >= this.#options.reconnectResetAfterMs
      if (wasStable) this.#failures = 0
      this.#requests.interrupt()
    }
    this.#status = 'idle'
    this.#isPingUnanswered = false
    this.#hasAskedAgain = false
  }

  #setStatus(status: RealtimeStatus): void {
    this.#status = status
    this.#handlers.changed({
      status,
      attempt: status === 'synced' ? 0 : this.#failures,
      retryAt: this.#retryAt
    })
  }

  #startTimer(delayMs: number, run: () => void): void {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(run, delayMs)
  }
}

function discard(socket: WebSocket | null): void {
  if (!socket) return
  socket.onopen = socket.onmessage = socket.onclose = null
  socket.close()
}
