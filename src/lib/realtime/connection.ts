import { backoffDelay } from './backoff'
import type { WakeReason } from './page'
import { PendingRequests, type LocalFailure, type Reply } from './pending-requests'

export type RealtimeStatus =
  | 'idle' // stopped
  | 'connecting' // from the first request of an attempt to the first snapshot
  | 'synced' // live, requests allowed
  | 'waiting' // lost, next attempt at retryAt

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
  /** Handles one text frame. Calls confirm() on the first snapshot. */
  receive(text: string): void
  /** The attempt failed or the connection broke. The code is null if the server did not close it. */
  lost(closeCode: number | null): RetryPace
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
  /** The server remembers only so many completed requests to recognise a repeated one by. */
  maxRepeatableRequests: number
  createSocket(url: string): WebSocket
  random(): number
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
 * There is one timer, and the status says what it is for: the deadline of a connecting step, the
 * heartbeat while synced, or the next attempt while waiting.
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
  #timer: ReturnType<typeof setTimeout> | undefined

  #stepStartedAt = 0
  #syncedAt = 0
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
    this.#syncedAt = Date.now()
    this.#setStatus('synced')
    this.#requests.resend(frame => socket.send(frame))
    this.#ping(socket)
  }

  /** Checks a connection that may have died unnoticed, or retries at once instead of waiting. */
  wake(reason: WakeReason): void {
    if (this.#status === 'idle') return
    // Before `online` there was another network or none, so not even a socket that looks open is of
    // any use.
    if (this.#status === 'waiting' || reason === 'online') {
      this.connect()
    } else if (this.#status === 'connecting') {
      // An attempt from before the page was frozen may never finish.
      const isOverdue = Date.now() - this.#stepStartedAt >= this.#options.stepTimeoutMs
      if (isOverdue) this.connect()
    } else if (this.#socket?.readyState !== WebSocket.OPEN) {
      this.#lose(null)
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
    this.#startStep()
    socket.onopen = () => {
      if (attempt !== this.#attempt) return
      this.#startStep()
      socket.send(firstFrame)
    }
    socket.onmessage = event => {
      if (attempt === this.#attempt) this.#hear(event.data)
    }
    // An error is always followed by a close event, so it needs no handler of its own.
    socket.onclose = event => {
      if (attempt === this.#attempt) this.#lose(event.code)
    }
  }

  #startStep(): void {
    this.#stepStartedAt = Date.now()
    this.#startTimer(this.#options.stepTimeoutMs, () => this.#lose(null))
  }

  #hear(data: unknown): void {
    this.#isPingUnanswered = false
    this.#hasAskedAgain = false
    if (typeof data === 'string' && data !== this.#options.pong) this.#handlers.receive(data)
  }

  #ping(socket: WebSocket): void {
    socket.send(this.#options.ping)
    this.#pingSentAt = Date.now()
    this.#isPingUnanswered = true
    this.#startTimer(this.#options.heartbeatTimeoutMs, () => this.#checkHeartbeat(socket))
  }

  /**
   * The pings go out at a steady interval even while frames keep arriving, because the server judges
   * this side by what it hears from it.
   */
  #checkHeartbeat(socket: WebSocket): void {
    const { heartbeatIntervalMs, heartbeatTimeoutMs } = this.#options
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
    if (pause > 0) this.#startTimer(pause, () => this.#ping(socket))
    else this.#ping(socket)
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
    this.#retryAt = null
    this.#preparation?.abort()
    this.#preparation = null

    const socket = this.#socket
    this.#socket = null
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null
      socket.close()
    }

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
