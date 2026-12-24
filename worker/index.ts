import {
  MAX_HTTP_BODY_BYTES,
  SESSION_COOKIE_MAX_AGE_SECONDS,
  TICKET_TTL_MS
} from '@shared/gomoku/limits'
import {
  PROTOCOL_VERSION,
  registerRequestSchema,
  roomIdSchema,
  ticketRequestSchema,
  type ErrorCode,
  type ErrorResponse,
  type PingResponse,
  type RegisterResponse,
  type TicketResponse,
  type VerifyResponse
} from '@shared/gomoku/protocol'
import { normalizeNickname } from '@shared/gomoku/text'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { methodNotAllowed } from 'hono/method-not-allowed'
import { timingSafeEqual } from 'hono/utils/buffer'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { getLobby, getRoom } from './contract'
import { isCredential } from './credentials'

export { GomokuRoom } from './games/gomoku/room'
export { GomokuLobby } from './lobby/lobby'

// `cloudflare.config.ts` can only declare secrets that have to be there, and this one is optional.
type AppEnv = { Bindings: Env & { ORIGIN_SECRET?: string } }

const SESSION_COOKIE = 'gomoku_session'
const SESSION_COOKIE_PATH = '/api/v1/gomoku'

const app = new Hono<AppEnv>()

function errorResponse(
  c: Context<AppEnv>,
  status: ContentfulStatusCode,
  code: ErrorCode,
  message: string
): Response {
  c.header('Cache-Control', 'no-store')
  return c.json<ErrorResponse>({ error: { code, message } }, status)
}

// Middleware

app.use('/api/*', async (c, next) => {
  if (await isRateLimited(c, c.env.API_LIMITER)) {
    return errorResponse(c, 429, 'RATE_LIMITED', 'Too many requests')
  }
  await next()
  c.header('Cache-Control', 'no-store')
})

app.use(
  methodNotAllowed({
    app,
    onMethodNotAllowed: (c, methods) => {
      c.header('Allow', methods.join(', '))
      return errorResponse(c, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
    }
  })
)

const requireSameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!(await isSameOrigin(c))) return errorResponse(c, 403, 'FORBIDDEN_ORIGIN', 'Foreign origin')
  await next()
}

const limitBody = bodyLimit({
  maxSize: MAX_HTTP_BODY_BYTES,
  onError: c => errorResponse(c, 413, 'INVALID_PAYLOAD', 'The body is too large')
})

// API
//
// Tabs share the session cookie, so only the two routes that a player calls on purpose change it. A
// late reply of any other could wipe a session that another tab has just started.

app.get('/api/v1/ping', c => c.json<PingResponse>({ status: 'healthy', message: 'pong' }))

app.post('/api/v1/gomoku/register', requireSameOrigin, limitBody, async c => {
  const body = registerRequestSchema.safeParse(await readJson(c))
  if (!body.success) return errorResponse(c, 400, 'INVALID_PAYLOAD', 'Invalid body')
  // Pages of the previous application and of older releases share this URL and the cookie. Without
  // this check, one that is still open would end the session of a new tab, and void its match.
  if (body.data.protocolVersion !== PROTOCOL_VERSION) {
    const message = `This server speaks protocol version ${PROTOCOL_VERSION}`
    return errorResponse(c, 400, 'PROTOCOL_MISMATCH', message)
  }
  const nickname = normalizeNickname(body.data.nickname)
  if (!nickname) return errorResponse(c, 400, 'INVALID_NICKNAME', 'The nickname is empty')
  const session = await askLobby(async lobby => lobby.register(nickname, readSession(c)))
  setCookie(c, SESSION_COOKIE, session.token, {
    ...cookieScope(c),
    maxAge: SESSION_COOKIE_MAX_AGE_SECONDS
  })
  return c.json<RegisterResponse>({ playerId: session.playerId, nickname: session.nickname })
})

app.post('/api/v1/gomoku/verify', requireSameOrigin, limitBody, async c => {
  const token = readSession(c)
  if (!token) return c.json<VerifyResponse>({ valid: false })
  return c.json<VerifyResponse>(await askLobby(async lobby => lobby.verify(token)))
})

app.post('/api/v1/gomoku/ticket', requireSameOrigin, limitBody, async c => {
  const body = ticketRequestSchema.safeParse(await readJson(c))
  if (!body.success) return errorResponse(c, 400, 'INVALID_PAYLOAD', 'Invalid body')
  const token = readSession(c)
  if (!token) return errorResponse(c, 401, 'INVALID_SESSION', 'No valid session')
  const result = await askLobby(async lobby => lobby.issueTicket(token, body.data))
  if (!result.ok) {
    const status = result.code === 'INVALID_SESSION' ? 401 : 409
    return errorResponse(c, status, result.code, result.message)
  }
  return c.json<TicketResponse>({ ticket: result.ticket, expiresInMs: TICKET_TTL_MS })
})

app.post('/api/v1/gomoku/logout', requireSameOrigin, limitBody, async c => {
  const token = readSession(c)
  // If this fails, the cookie stays, so that the player can try again.
  if (token) await askLobby(async lobby => lobby.logout(token))
  deleteCookie(c, SESSION_COOKIE, cookieScope(c))
  return c.body(null, 204)
})

// Sockets

// The client authenticates with its first frame, because a ticket in the URL would end up in logs.
app.get('/ws/gomoku', async c => {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    return errorResponse(c, 426, 'UPGRADE_REQUIRED', 'Expected a WebSocket upgrade')
  }
  if (!(await isSameOrigin(c))) return errorResponse(c, 403, 'FORBIDDEN_ORIGIN', 'Foreign origin')
  const roomId = c.req.query('roomId')
  if (roomId !== undefined && !roomIdSchema.safeParse(roomId).success) {
    return errorResponse(c, 400, 'INVALID_PAYLOAD', 'Invalid roomId')
  }
  if (await isRateLimited(c, c.env.SOCKET_LIMITER)) {
    return errorResponse(c, 429, 'RATE_LIMITED', 'Too many connections')
  }
  if (roomId === undefined) return askLobby(async lobby => lobby.fetch(c.req.raw))
  try {
    return await getRoom(roomId).fetch(c.req.raw)
  } catch (error) {
    console.error('Connecting to a room failed', error)
    return errorResponse(c, 503, 'ROOM_UNAVAILABLE', 'The room cannot be reached at the moment')
  }
})

// Everything else

// Runs for anything no route or asset matched. The asset router's own single-page fallback would
// also answer a missing script with the page shell and status 200, so the Worker serves the shell
// itself, to page navigations only.
app.notFound(c => {
  if (/^\/(api|ws)(\/|$)/.test(c.req.path)) {
    return errorResponse(c, 404, 'NOT_FOUND', 'Not found')
  }
  if (isPageNavigation(c.req.raw)) {
    return c.env.ASSETS.fetch(new Request(new URL('/', c.req.url), c.req.raw))
  }
  return c.text('Not found', 404)
})

app.onError((error, c) => {
  console.error(error)
  if (error instanceof LobbyUnreachableError) {
    return errorResponse(c, 503, 'INTERNAL_ERROR', error.message)
  }
  return errorResponse(c, 500, 'INTERNAL_ERROR', 'Internal error')
})

// Helpers

async function isRateLimited(c: Context<AppEnv>, limiter: RateLimit): Promise<boolean> {
  const { success } = await limiter.limit({ key: await clientAddress(c) })
  return !success
}

/** Whom a request counts for. */
async function clientAddress(c: Context<AppEnv>): Promise<string> {
  // Cloudflare always sets the address. Where it is missing, as in local development, everyone
  // shares one limit.
  const address = c.req.header('CF-Connecting-IP') ?? 'unknown'
  if (!(await isTrustedProxy(c))) return address
  // Each hop appends the address that has called it, so Cloudflare may have added the proxy itself.
  // The proxy has seen the last one before that. Players can make up all the others.
  const hops = (c.req.header('X-Forwarded-For') ?? '').split(',').map(hop => hop.trim())
  if (hops.at(-1) === address) hops.pop()
  return hops.at(-1) || address
}

/** Whether a page has sent the request to its own host. */
async function isSameOrigin(c: Context<AppEnv>): Promise<boolean> {
  const url = new URL(c.req.url)
  const host = (await isTrustedProxy(c)) ? c.req.header('X-Forwarded-Host') : url.host
  return !!host && c.req.header('Origin') === `${url.protocol}//${host}`
}

/**
 * Behind a reverse proxy, all requests seem to come from one address and go to another host. The
 * proxy names the real ones in `X-Forwarded-For` and `X-Forwarded-Host`. Anybody can send these
 * headers, so they only count together with the secret that the proxy shares with the Worker.
 */
async function isTrustedProxy(c: Context<AppEnv>): Promise<boolean> {
  const secret = c.env.ORIGIN_SECRET
  // The logs of Cloudflare hide the value, because the name of the header contains `secret`.
  const given = c.req.header('X-Origin-Secret')
  return !!secret && !!given && (await timingSafeEqual(given, secret))
}

async function readJson(c: Context<AppEnv>): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    return undefined
  }
}

function readSession(c: Context<AppEnv>): string | null {
  const token = getCookie(c, SESSION_COOKIE)
  return token && isCredential(token) ? token : null
}

function cookieScope(c: Context<AppEnv>) {
  const isPlainHttp = new URL(c.req.url).protocol === 'http:'
  return {
    path: SESSION_COOKIE_PATH,
    httpOnly: true,
    sameSite: 'Strict',
    secure: !(c.env.ENVIRONMENT === 'development' && isPlainHttp)
  } as const
}

class LobbyUnreachableError extends Error {}

/** Calls the lobby. If that fails, the request is answered with a 503. */
async function askLobby<T>(call: (lobby: ReturnType<typeof getLobby>) => Promise<T>): Promise<T> {
  try {
    return await call(getLobby())
  } catch (cause) {
    throw new LobbyUnreachableError('The lobby cannot be reached at the moment', { cause })
  }
}

function isPageNavigation({ method, headers }: Request): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false
  const mode = headers.get('Sec-Fetch-Mode')
  // Only a client that does not send fetch metadata is judged by what it accepts.
  return mode === null ? !!headers.get('Accept')?.includes('text/html') : mode === 'navigate'
}

export default app
