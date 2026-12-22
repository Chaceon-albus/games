import { AUTHENTICATION_TIMEOUT_MS, MAX_FRAME_BYTES } from '@shared/gomoku/limits'
import {
  authenticateFrameSchema,
  CLOSE,
  HEARTBEAT_PING,
  HEARTBEAT_PONG,
  PROTOCOL_VERSION,
  requestEnvelopeSchema,
  type LobbyClientFrame,
  type RequestAction,
  type RequestEnvelope,
  type RoomClientFrame,
  type ServerFrame
} from '@shared/gomoku/protocol'
import { DurableObject } from 'cloudflare:workers'
import { RateLimiter } from './rate-limiter'
import { refuse, type Refusal } from './refusal'

type RequestFrame = LobbyClientFrame | RoomClientFrame

/** One of CLOSE, or a standard code where the client should treat it as a lost connection. */
export interface Close {
  readonly code: number
  readonly reason: string
}

/** What an authenticated socket stands for. */
export interface Connection {
  readonly playerId: string
}

/** The outcome of a request. `followUp` runs after the reply was sent. */
export type Reply = (
  { readonly ok: true; readonly roomId?: string } | Pick<Refusal, 'ok' | 'code' | 'message'>
) & { readonly followUp?: () => void }

// Sockets can stay connected through a code update while their object hibernates, so this has to
// change together with the shape of the attachment. A new protocol version needs no change here,
// because the attachment names the one that was agreed on.
const ATTACHMENT_VERSION = 3

/** Kept with the socket by the runtime, so it survives hibernation. */
type Attachment<C extends Connection> =
  | { phase: 'new' | 'authenticating'; connectionId: string }
  | { phase: 'ready'; connectionId: string; connection: C; lastFrameAt: number }
  | { phase: 'closed' }

const encoder = new TextEncoder()

/**
 * A Durable Object that serves hibernatable WebSockets: it authenticates the first frame, limits,
 * validates and answers every later one, and reports each lost connection exactly once.
 */
export abstract class SocketObject<
  C extends Connection,
  F extends RequestFrame
> extends DurableObject<Env> {
  protected readonly limiter = new RateLimiter()
  // By connectionId. A pending timer keeps the object in memory, so a timer can only get lost
  // together with its socket.
  private readonly authenticationTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private needsCheck = true

  protected abstract readonly requestSchema: {
    safeParse(value: unknown): { success: true; data: F } | { success: false }
  }
  /** The action whose malformed data means an invalid room configuration. */
  protected abstract readonly configAction: RequestAction

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(HEARTBEAT_PING, HEARTBEAT_PONG))
  }

  /** Redeems a ticket and then either establishes or rejects the socket. */
  protected abstract authenticate(
    ws: WebSocket,
    connectionId: string,
    ticket: string
  ): Promise<void>

  /** False for a socket that another one has superseded. All its frames are ignored. */
  protected abstract isCurrent(connection: C): boolean

  protected abstract handleRequest(ws: WebSocket, connection: C, frame: F): Reply | Promise<Reply>

  /**
   * Finds what went unnoticed while the object was gone, or what a failure left undone. Runs before
   * the first event and before the next one after every failure.
   */
  protected abstract checkState(): void

  /** Has to run at the beginning of every event. If it throws, that has to end in `fail`. */
  protected prepare(): void {
    if (!this.needsCheck) return
    this.needsCheck = false
    for (const ws of this.ctx.getWebSockets()) {
      // Left over from another version of this code. The client reconnects.
      if (!this.attachmentOf(ws)) closeQuietly(ws, CLOSE.UNAUTHORIZED)
    }
    this.checkState()
  }

  /** Runs a call from outside. The caller hears of a failure, and so does the next event here. */
  protected async perform<T>(activity: string, run: () => T | Promise<T>): Promise<T> {
    try {
      this.prepare()
      return await run()
    } catch (error) {
      this.fail(activity, error)
      throw error
    }
  }

  protected fail(activity: string, error: unknown): void {
    console.error(`${this.constructor.name}: ${activity} failed`, error)
    this.needsCheck = true
    this.recover()
  }

  /** Discards in-memory state that a failure may have left inconsistent. */
  protected recover(): void {}

  /** Runs once when an established connection has ended, whichever side ended it. */
  protected handleDisconnect(_connection: C): void {}

  // Events

  /** Accepts a socket. The Worker has already checked the origin and that this is an upgrade. */
  override fetch(_request: Request): Promise<Response> {
    return this.perform('Connecting', () => {
      const { 0: client, 1: server } = new WebSocketPair()
      this.ctx.acceptWebSocket(server)
      const connectionId = crypto.randomUUID()
      this.attach(server, { phase: 'new', connectionId })
      this.authenticationTimers.set(
        connectionId,
        setTimeout(() => this.disconnect(server, CLOSE.UNAUTHORIZED), AUTHENTICATION_TIMEOUT_MS)
      )
      return new Response(null, { status: 101, webSocket: client })
    })
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return this.disconnect(ws, CLOSE.UNSUPPORTED_DATA)
    // No string has fewer bytes than characters, which spares encoding a huge one.
    if (message.length > MAX_FRAME_BYTES || encoder.encode(message).length > MAX_FRAME_BYTES) {
      return this.disconnect(ws, CLOSE.MESSAGE_TOO_BIG)
    }
    const attachment = this.attachmentOf(ws)
    if (attachment?.phase === 'new') {
      await this.handleFirstFrame(ws, attachment.connectionId, message)
    } else if (attachment?.phase === 'ready') {
      this.attach(ws, { ...attachment, lastFrameAt: Date.now() })
      await this.handleFrame(ws, attachment.connection, message)
    } else {
      // Nothing may be sent while the authentication is under way.
      this.disconnect(ws, CLOSE.UNAUTHORIZED)
    }
  }

  override webSocketClose(ws: WebSocket): void {
    // The runtime completes the closing handshake only once this side has closed as well. The code
    // carries no information, since the peer was the one to close.
    this.disconnect(ws, { code: 1000, reason: '' })
  }

  override webSocketError(ws: WebSocket): void {
    this.disconnect(ws, { code: 1011, reason: 'socket_error' })
  }

  private async handleFirstFrame(
    ws: WebSocket,
    connectionId: string,
    message: string
  ): Promise<void> {
    const frame = authenticateFrameSchema.safeParse(parseJson(message))
    if (!frame.success) {
      const refusal = refuse('INVALID_PAYLOAD', 'The first frame must be a valid authenticate')
      return this.reject(ws, CLOSE.UNAUTHORIZED, refusal)
    }
    const { protocolVersion, ticket } = frame.data.data
    if (protocolVersion !== PROTOCOL_VERSION) {
      const message = `This server speaks protocol version ${PROTOCOL_VERSION}`
      return this.reject(ws, CLOSE.PROTOCOL_MISMATCH, refuse('PROTOCOL_MISMATCH', message))
    }
    this.attach(ws, { phase: 'authenticating', connectionId })
    try {
      await this.perform('Authentication', () => this.authenticate(ws, connectionId, ticket))
    } catch {
      this.reject(ws, CLOSE.UNAUTHORIZED, refuse('INTERNAL_ERROR', 'Authentication failed'))
    }
  }

  private async handleFrame(ws: WebSocket, connection: C, message: string): Promise<void> {
    const json = parseJson(message)
    const envelope = requestEnvelopeSchema.safeParse(json).data
    let reply: Reply | null
    try {
      reply = await this.perform('Request', () => {
        if (!this.isCurrent(connection)) return null
        if (!this.limiter.allowFrame(connection.playerId, Date.now())) {
          return refuse('RATE_LIMITED', 'Too many frames')
        }
        const frame = this.requestSchema.safeParse(json)
        if (!frame.success) return this.refuseMalformed(envelope)
        return this.handleRequest(ws, connection, frame.data)
      })
    } catch {
      reply = refuse('INTERNAL_ERROR', 'The request failed')
    }
    if (!reply) return
    this.sendReply(ws, envelope, reply)
    reply.followUp?.()
    const isRateRejection = !reply.ok && reply.code === 'RATE_LIMITED'
    if (this.limiter.detectFlood(connection.playerId, isRateRejection)) {
      this.disconnect(ws, CLOSE.POLICY_VIOLATION)
    }
  }

  private refuseMalformed(envelope: RequestEnvelope | undefined): Reply {
    return envelope?.action === this.configAction
      ? refuse('INVALID_ROOM_CONFIG', 'Invalid room name or settings')
      : refuse('INVALID_PAYLOAD', 'Invalid frame')
  }

  // For subclasses

  /** True as long as the socket still waits for the outcome of its authentication. */
  protected isAuthenticating(ws: WebSocket): boolean {
    return ws.readyState === WebSocket.OPEN && this.attachmentOf(ws)?.phase === 'authenticating'
  }

  /** Whether a socket may still act. During an `await` it can have been replaced or lost. */
  protected isEstablished(ws: WebSocket): boolean {
    return ws.readyState === WebSocket.OPEN && this.attachmentOf(ws)?.phase === 'ready'
  }

  protected establish(ws: WebSocket, connectionId: string, connection: C): void {
    this.clearAuthenticationTimer(connectionId)
    this.attach(ws, { phase: 'ready', connectionId, connection, lastFrameAt: Date.now() })
  }

  /** Refuses a socket that has not been established. */
  protected reject(ws: WebSocket, close: Close, { code, message }: Refusal): void {
    send(ws, { type: 'error_message', data: { code, message, action: 'authenticate' } })
    this.disconnect(ws, close)
  }

  /**
   * Closes a socket, unless that has happened already. Its connection counts as ended at once,
   * because the close event may come much later or never.
   */
  protected disconnect(ws: WebSocket, close: Close): void {
    const attachment = this.attachmentOf(ws)
    if (attachment) this.attach(ws, { phase: 'closed' })
    closeQuietly(ws, close)
    if (attachment?.phase === 'new' || attachment?.phase === 'authenticating') {
      this.clearAuthenticationTimer(attachment.connectionId)
    }
    try {
      this.prepare()
      if (attachment?.phase === 'ready') this.handleDisconnect(attachment.connection)
    } catch (error) {
      this.fail('Disconnect', error)
      // Others are waiting for this player, and the next event may be minutes away. The check after a
      // failure finds the lost connection, so run it now. Only once, because a write that keeps
      // failing usually means that the daily quota is used up.
      try {
        this.prepare()
      } catch (error) {
        this.fail('Second try of a disconnect', error)
      }
    }
  }

  /** The established sockets that are still open. This includes superseded ones. */
  protected openSockets(): { ws: WebSocket; connection: C; lastSeenAt: number }[] {
    return this.ctx.getWebSockets().flatMap(ws => {
      const attachment = this.attachmentOf(ws)
      if (attachment?.phase !== 'ready' || ws.readyState !== WebSocket.OPEN) return []
      const lastPing = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0
      const { connection, lastFrameAt } = attachment
      return [{ ws, connection, lastSeenAt: Math.max(lastFrameAt, lastPing) }]
    })
  }

  // Internals

  private clearAuthenticationTimer(connectionId: string): void {
    clearTimeout(this.authenticationTimers.get(connectionId) ?? null)
    this.authenticationTimers.delete(connectionId)
  }

  private attach(ws: WebSocket, attachment: Attachment<C>): void {
    ws.serializeAttachment({
      version: ATTACHMENT_VERSION,
      protocolVersion: PROTOCOL_VERSION,
      ...attachment
    })
  }

  /**
   * Null for a socket whose attachment is gone or was written by another version of this code, or
   * whose client speaks another version of the protocol.
   */
  private attachmentOf(ws: WebSocket): Attachment<C> | null {
    const attachment = ws.deserializeAttachment() as
      (Attachment<C> & { version: number; protocolVersion: number }) | null
    if (attachment?.version !== ATTACHMENT_VERSION) return null
    return attachment.protocolVersion === PROTOCOL_VERSION ? attachment : null
  }

  private sendReply(ws: WebSocket, envelope: RequestEnvelope | undefined, reply: Reply): void {
    if (!reply.ok) {
      const { code, message } = reply
      send(ws, { type: 'error_message', data: { code, message, ...envelope } })
    } else if (envelope?.action) {
      // Every frame that can succeed has both.
      const { requestId, action } = envelope
      send(ws, { type: 'action_ack', data: { requestId, action, roomId: reply.roomId } })
    }
  }
}

export function send(ws: WebSocket, frame: ServerFrame | string): void {
  try {
    ws.send(typeof frame === 'string' ? frame : JSON.stringify(frame))
  } catch {
    // The peer has left. Its close event, or the next audit, takes care of the connection.
  }
}

function closeQuietly(ws: WebSocket, { code, reason }: Close): void {
  try {
    ws.close(code, reason)
  } catch {
    // The connection is gone already.
  }
}

function parseJson(message: string): unknown {
  try {
    return JSON.parse(message)
  } catch {
    // The error would quote the message, which may contain a credential.
    return undefined
  }
}
