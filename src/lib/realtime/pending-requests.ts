/** Failures that this side declares, without an answer from the server. */
export type LocalFailure = 'TIMEOUT' | 'NOT_CONNECTED' | 'RATE_LIMITED'

export type Reply<Ack, Code extends string> =
  { ok: true; ack: Ack } | { ok: false; code: Code | LocalFailure }

interface PendingRequest<Frame, Ack, Code extends string> {
  frame: Frame
  createdAt: number
  survivesReconnect: boolean
  timer: ReturnType<typeof setTimeout>
  resolve(reply: Reply<Ack, Code>): void
}

/** The requests that wait for their reply. Every one of them settles within the time limit. */
export class PendingRequests<Frame, Ack, Code extends string> {
  readonly #timeLimitMs: number
  readonly #requests = new Map<string, PendingRequest<Frame, Ack, Code>>()

  constructor(timeLimitMs: number) {
    this.#timeLimitMs = timeLimitMs
  }

  /** How many the server may have to recognise if this connection breaks. */
  get repeatableCount(): number {
    return [...this.#requests.values()].filter(request => request.survivesReconnect).length
  }

  add(id: string, frame: Frame, survivesReconnect: boolean): Promise<Reply<Ack, Code>> {
    return new Promise(resolve => {
      const timer = setTimeout(
        () => this.settle(id, { ok: false, code: 'TIMEOUT' }),
        this.#timeLimitMs
      )
      this.#requests.set(id, { frame, createdAt: Date.now(), survivesReconnect, timer, resolve })
    })
  }

  /** Does nothing for a request that is already settled, so a second reply is harmless. */
  settle(id: string, reply: Reply<Ack, Code>): void {
    const request = this.#requests.get(id)
    if (!request) return
    this.#requests.delete(id)
    clearTimeout(request.timer)
    request.resolve(reply)
  }

  /** The connection is gone. Gives up on the requests that must not be repeated on the next one. */
  interrupt(): void {
    for (const [id, request] of this.#requests) {
      if (!request.survivesReconnect) this.settle(id, { ok: false, code: 'TIMEOUT' })
    }
  }

  /**
   * Repeats the requests on a new connection, each under its old id, by which the server recognises
   * one it has already carried out. Goes by the clock, because the timer of a frozen page is late. A
   * negative age means that the clock was set back, and then the true age is unknown.
   */
  resend(send: (frame: Frame, id: string) => void): void {
    const now = Date.now()
    for (const [id, request] of this.#requests) {
      const age = now - request.createdAt
      if (age >= 0 && age < this.#timeLimitMs) send(request.frame, id)
      else this.settle(id, { ok: false, code: 'TIMEOUT' })
    }
  }

  failAll(code: Code | LocalFailure): void {
    for (const id of this.#requests.keys()) this.settle(id, { ok: false, code })
  }
}
