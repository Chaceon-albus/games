import {
  PROTOCOL_VERSION,
  registerRequestSchema,
  type ErrorCode,
  type TicketRequest
} from '@shared/gomoku/protocol'
import { FakeSocket } from '@/lib/realtime/fake-socket'

export type Route = 'register' | 'verify' | 'ticket' | 'logout'

/** What the lobby knows about the player behind the cookie. */
export interface FakeSession {
  playerId: string
  nickname: string
  roomId: string | null
}

/**
 * The Worker as the client sees it, for tests. HTTP requests are answered from `session`, unless a
 * test decides otherwise in `answers`. The sockets are played by the test itself.
 */
export class FakeServer {
  isOnline = true
  session: FakeSession | null = null
  readonly answers = new Map<Route, () => Response | Promise<Response>>()
  /** Every HTTP request in order: its route, followed by the room for a room ticket. */
  readonly calls: string[] = []
  readonly sockets: FakeSocket[] = []

  get socket(): FakeSocket {
    const socket = this.sockets.at(-1)
    if (!socket) throw new Error('The client has not opened a socket')
    return socket
  }

  readonly createSocket = (url: string): WebSocket => {
    const socket = new FakeSocket(url)
    this.sockets.push(socket)
    return socket as unknown as WebSocket
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const route = String(input).split('/').at(-1) as Route
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined
    const isRoomTicket = route === 'ticket' && (body as TicketRequest).target === 'room'
    this.calls.push(isRoomTicket ? `ticket ${(body as { roomId: string }).roomId}` : route)
    if (!this.isOnline) throw new TypeError('Failed to fetch')

    const answer = this.answers.get(route) ?? (() => this.#answer(route, body))
    const { signal } = init ?? {}
    return Promise.race([
      answer(),
      new Promise<never>((_, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')))
      })
    ])
  }

  #answer(route: Route, body: unknown): Response {
    switch (route) {
      case 'register': {
        const { protocolVersion, nickname } = registerRequestSchema.parse(body)
        if (protocolVersion !== PROTOCOL_VERSION) return errorResponse(400, 'PROTOCOL_MISMATCH')
        this.session = { playerId: REGISTERED_ID, nickname, roomId: null }
        return Response.json({ playerId: REGISTERED_ID, nickname })
      }
      case 'verify':
        return Response.json(this.session ? { valid: true, ...this.session } : { valid: false })
      case 'ticket': {
        if (!this.session) return errorResponse(401, 'INVALID_SESSION')
        const target = body as TicketRequest
        if (target.target === 'room' && target.roomId !== this.session.roomId) {
          return errorResponse(409, 'NOT_ROOM_MEMBER')
        }
        return Response.json({ ticket: createTicket(this.calls.length), expiresInMs: 30_000 })
      }
      case 'logout':
        this.session = null
        return new Response(null, { status: 204 })
    }
  }
}

/** Who a registration makes the player. */
export const REGISTERED_ID = 'player_00000000000000000000beef'

export function createTicket(number: number): string {
  return String(number).padStart(43, 't')
}

export function errorResponse(status: number, code: ErrorCode): Response {
  return Response.json({ error: { code, message: code } }, { status })
}
