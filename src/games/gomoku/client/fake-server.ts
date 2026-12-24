import { serverFrames } from '@shared/gomoku/fixtures'
import {
  enterRequestSchema,
  leaveRequestSchema,
  PROTOCOL_VERSION,
  registerRequestSchema,
  type EnterRequest,
  type ErrorCode,
  type LeaveRequest,
  type LobbyRoom,
  type TicketRequest
} from '@shared/gomoku/protocol'
import { FakeSocket } from '@/lib/realtime/fake-socket'

export type Route = 'register' | 'verify' | 'ticket' | 'rooms' | 'enter' | 'leave' | 'logout'

/** What the lobby knows about the player behind the cookie. */
export interface FakeSession {
  playerId: string
  nickname: string
  roomId: string | null
}

/**
 * The Worker as the client sees it, for tests. HTTP requests are answered from `session` and `rooms`,
 * unless a test decides otherwise in `answers`. The sockets are played by the test itself, and so are
 * the answers to those who enter or leave a room through the lobby.
 */
export class FakeServer {
  isOnline = true
  session: FakeSession | null = null
  rooms: LobbyRoom[] = serverFrames.room_list.data
  readonly answers = new Map<Route, () => Response | Promise<Response>>()
  /** Every HTTP request in order: its route, followed by the room for a room ticket. */
  readonly calls: string[] = []
  readonly lobbyRequests: (EnterRequest | LeaveRequest)[] = []
  /** Answers the last one of them. */
  answerLobbyRequest: (response: Response) => void = () => {}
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
    const url = new URL(String(input), location.origin)
    const route = url.pathname.split('/').at(-1) as Route
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined
    const isRoomTicket = route === 'ticket' && (body as TicketRequest).target === 'room'
    this.calls.push(isRoomTicket ? `ticket ${(body as { roomId: string }).roomId}` : route)
    if (!this.isOnline) throw new TypeError('Failed to fetch')
    if (init?.method !== (route === 'rooms' ? 'GET' : 'POST')) {
      return errorResponse(405, 'METHOD_NOT_ALLOWED')
    }
    if (route === 'enter') this.lobbyRequests.push(enterRequestSchema.parse(body))
    if (route === 'leave') this.lobbyRequests.push(leaveRequestSchema.parse(body))

    const answer = this.answers.get(route) ?? (() => this.#answer(route, url, body))
    const { signal } = init ?? {}
    return Promise.race([
      answer(),
      new Promise<never>((_, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')))
      })
    ])
  }

  #answer(route: Route, url: URL, body: unknown): Response | Promise<Response> {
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
      case 'rooms':
        if (!this.session) return errorResponse(401, 'INVALID_SESSION')
        if (url.search !== `?protocolVersion=${PROTOCOL_VERSION}`) {
          return errorResponse(400, 'PROTOCOL_MISMATCH')
        }
        return Response.json({ playerId: this.session.playerId, rooms: this.rooms })
      case 'enter':
      case 'leave':
        if (this.lobbyRequests.at(-1)!.playerId !== this.session?.playerId) {
          return errorResponse(401, 'INVALID_SESSION')
        }
        return new Promise(resolve => (this.answerLobbyRequest = resolve))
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
