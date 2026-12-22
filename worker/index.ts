import type { ErrorCode, ErrorResponse, PingResponse } from '@shared/gomoku/protocol'
import { Hono, type Context } from 'hono'
import { methodNotAllowed } from 'hono/method-not-allowed'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

export { GomokuRoom } from './games/gomoku/room'
export { GomokuLobby } from './lobby/lobby'

type AppEnv = { Bindings: Env }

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

app.use('/api/*', async (c, next) => {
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

app.get('/api/v1/ping', c => c.json<PingResponse>({ status: 'healthy', message: 'pong' }))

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
  return errorResponse(c, 500, 'INTERNAL_ERROR', 'Internal error')
})

function isPageNavigation({ method, headers }: Request): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false
  const mode = headers.get('Sec-Fetch-Mode')
  // Only a client that does not send fetch metadata is judged by what it accepts.
  return mode === null ? !!headers.get('Accept')?.includes('text/html') : mode === 'navigate'
}

export default app
