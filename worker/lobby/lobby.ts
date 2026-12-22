import { DurableObject } from 'cloudflare:workers'
import { HEARTBEAT_PING, HEARTBEAT_PONG } from '@shared/gomoku/protocol'

export class GomokuLobby extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(HEARTBEAT_PING, HEARTBEAT_PONG))
  }

  // TODO: Authentication and every lobby action. No route leads here until they exist.
  override fetch(): Response {
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    return new Response(null, { status: 101, webSocket: client })
  }
}
