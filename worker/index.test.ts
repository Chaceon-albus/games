import { MAX_HTTP_BODY_BYTES, ROOM_ACTION_INTERVAL_MS, TICKET_TTL_MS } from '@shared/gomoku/limits'
import { DEFAULT_ROOM_CONFIG, PROTOCOL_VERSION } from '@shared/gomoku/protocol'
import { reset } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import app from './index'
import { GomokuLobby } from './lobby/lobby'
import { blockRooms, captureErrors } from './test/faults'
import {
  advance,
  newRequestId,
  openRoom,
  ORIGIN,
  Player,
  playMoves,
  post,
  registration,
  startMatch
} from './test/players'

const POST_ROUTES = ['register', 'verify', 'ticket', 'enter', 'leave', 'logout']

beforeEach(() => reset())
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function get(path: string, init?: RequestInit) {
  return exports.default.fetch(new Request(`${ORIGIN}${path}`, init))
}

async function expectError(response: Response, status: number, code: string): Promise<void> {
  expect(response.status).toBe(status)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(await response.json()).toEqual({ error: { code, message: expect.any(String) } })
}

describe('API routes', () => {
  it('answers the health check', async () => {
    const response = await get('/api/v1/ping')
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual({ status: 'healthy', message: 'pong' })
  })

  it.each(['/api', '/api/v1/nope', '/api/v1/gomoku/nope', '/ws', '/ws/nope'])(
    'answers %s with a JSON 404, even to a page navigation',
    async path => {
      const response = await get(path, { headers: { 'Sec-Fetch-Mode': 'navigate' } })
      await expectError(response, 404, 'NOT_FOUND')
      if (path.startsWith('/api')) {
        await expectError(await get(path, { method: 'POST' }), 404, 'NOT_FOUND')
      }
    }
  )

  it.each([
    ['POST', '/api/v1/ping', 'GET, HEAD'],
    ['GET', '/api/v1/gomoku/register', 'POST'],
    ['DELETE', '/api/v1/gomoku/logout', 'POST'],
    ['POST', '/api/v1/gomoku/rooms', 'GET, HEAD'],
    ['POST', '/ws/gomoku', 'GET, HEAD']
  ])('refuses %s %s', async (method, path, allowed) => {
    const response = await get(path, { method })
    expect(response.headers.get('Allow')).toBe(allowed)
    await expectError(response, 405, 'METHOD_NOT_ALLOWED')
  })

  it.each(POST_ROUTES)('accept %s from the same origin only', async route => {
    const player = await Player.register('甲')
    const body = JSON.stringify(registration('乙'))
    const url = `${ORIGIN}/api/v1/gomoku/${route}`
    const foreign = ['https://evil.example', 'http://games.example', `${ORIGIN}:8443`, 'null', '']
    for (const origin of [undefined, ...foreign]) {
      const headers = new Headers({ Cookie: player.cookie })
      if (origin !== undefined) headers.set('Origin', origin)
      const request = new Request(url, { method: 'POST', headers, body })
      await expectError(await exports.default.fetch(request), 403, 'FORBIDDEN_ORIGIN')
    }
    expect(await player.verify()).toMatchObject({ valid: true })
  })

  it.each(POST_ROUTES)('limit the body of %s', async route => {
    const body = registration('x'.repeat(MAX_HTTP_BODY_BYTES))
    await expectError(await post(route, { body }), 413, 'INVALID_PAYLOAD')
  })

  it('limit a body whose length is not announced', async () => {
    const chunk = new TextEncoder().encode('x'.repeat(1024))
    let count = 0
    const body = new ReadableStream({
      pull(controller) {
        if (count++ > 8) controller.close()
        else controller.enqueue(chunk)
      }
    })
    const request = new Request(`${ORIGIN}/api/v1/gomoku/register`, {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body
    })
    await expectError(await exports.default.fetch(request), 413, 'INVALID_PAYLOAD')
  })

  it.each([
    ['register', undefined],
    ['register', '{'],
    ['register', {}],
    ['register', { protocolVersion: PROTOCOL_VERSION }],
    ['register', { protocolVersion: PROTOCOL_VERSION, nickname: 7 }],
    ['register', { protocolVersion: String(PROTOCOL_VERSION), nickname: '乙' }],
    ['ticket', undefined],
    ['ticket', { target: 'somewhere' }],
    ['ticket', { target: 'room' }],
    ['ticket', { target: 'room', roomId: '12345' }],
    ['enter', undefined],
    ['enter', { action: 'leave_room' }],
    ['enter', { action: 'join_room', data: { roomId: '12345' } }],
    ['enter', { action: 'join_room', data: { roomId: '123456' }, playerId: undefined }],
    ['enter', { action: 'join_room', data: { roomId: '123456' }, requestId: 'x' }],
    ['enter', { action: 'create_room', data: { name: ' ', config: DEFAULT_ROOM_CONFIG } }],
    ['enter', { action: 'create_room', data: { name: '房间', config: { disableChat: true } } }],
    ['leave', undefined],
    ['leave', { playerId: '甲' }],
    ['leave', { requestId: undefined }]
  ])('refuse a malformed body for %s: %j', async (route, body) => {
    const { playerId, cookie } = await Player.register('甲')
    const isVisit = typeof body === 'object' && (route === 'enter' || route === 'leave')
    const base = { action: 'leave_room', requestId: newRequestId(), playerId }
    const sent = isVisit ? { ...base, ...body } : body
    await expectError(await post(route, { body: sent, cookie }), 400, 'INVALID_PAYLOAD')
  })

  it('answer with 503 when the lobby cannot be reached, and keep the cookie', async () => {
    captureErrors()
    const player = await Player.register('甲')
    const { cookie } = player
    const unreachable = async () => {
      throw new Error('The lobby is out of reach')
    }
    vi.spyOn(GomokuLobby.prototype, 'register').mockImplementation(unreachable)
    vi.spyOn(GomokuLobby.prototype, 'verify').mockImplementation(unreachable)
    vi.spyOn(GomokuLobby.prototype, 'issueTicket').mockImplementation(unreachable)
    vi.spyOn(GomokuLobby.prototype, 'logout').mockImplementation(unreachable)
    vi.spyOn(GomokuLobby.prototype, 'enter').mockImplementation(unreachable)
    vi.spyOn(GomokuLobby.prototype, 'leave').mockImplementation(unreachable)
    vi.spyOn(GomokuLobby.prototype, 'listRooms').mockImplementation(unreachable)
    const visit = { requestId: newRequestId(), playerId: player.playerId }
    const bodies: Record<string, object> = {
      register: registration('乙'),
      ticket: { target: 'lobby' },
      enter: { ...visit, action: 'join_room', data: { roomId: '123456' } },
      leave: { ...visit, action: 'leave_room' }
    }
    const responses = POST_ROUTES.map(route => post(route, { body: bodies[route], cookie }))
    for (const response of await Promise.all([...responses, player.requestRooms()])) {
      expect(response.headers.get('Set-Cookie')).toBeNull()
      await expectError(response, 503, 'INTERNAL_ERROR')
    }
  })
})

describe('the session', () => {
  it('lives in a cookie that no script and no other site can use', async () => {
    const response = await post('register', { body: registration(' 小\u202e明 ') })
    expect(response.status).toBe(200)
    const cookie = response.headers.get('Set-Cookie')!
    expect(cookie).toMatch(/^gomoku_session=[A-Za-z0-9_-]{43};/)
    expect(cookie.split('; ').slice(1).toSorted()).toEqual([
      'HttpOnly',
      'Max-Age=34560000',
      'Path=/api/v1/gomoku',
      'SameSite=Strict',
      'Secure'
    ])
    const body = await response.json()
    expect(body).toEqual({
      playerId: expect.stringMatching(/^player_[0-9a-f]{24}$/),
      nickname: '小明'
    })
  })

  it.each([
    ['http://localhost:5173', 'development', false],
    ['https://games.example', 'development', true],
    ['http://games.example', 'preview', true],
    ['http://games.example', 'production', true]
  ] as const)('is marked secure or not on %s in %s: %s', async (origin, environment, isSecure) => {
    const response = await app.request(
      `${origin}/api/v1/gomoku/register`,
      { method: 'POST', headers: { Origin: origin }, body: JSON.stringify(registration('甲')) },
      { ...env, ENVIRONMENT: environment }
    )
    expect(response.headers.get('Set-Cookie')!.includes('; Secure')).toBe(isSecure)
  })

  it('needs a nickname', async () => {
    const response = await post('register', { body: registration(' \u202e ') })
    expect(response.headers.get('Set-Cookie')).toBeNull()
    await expectError(response, 400, 'INVALID_NICKNAME')
  })

  it('is replaced by registering again', async () => {
    const first = await Player.register('甲')
    const second = await Player.register('乙', first.cookie)
    expect(await first.verify()).toEqual({ valid: false })
    expect(await second.verify()).toEqual({
      valid: true,
      playerId: second.playerId,
      nickname: '乙',
      roomId: null
    })
  })

  it.each([
    ['the previous application', { nickname: '乙' }, 'INVALID_PAYLOAD'],
    ['another release', { protocolVersion: 1, nickname: '乙' }, 'PROTOCOL_MISMATCH']
  ])('is not replaced by a page of %s, nor is its match void', async (_, body, code) => {
    const table = await openRoom(['甲', '丙'])
    await startMatch(table)
    const player = table.players[0]!
    const response = await post('register', { body, cookie: player.cookie })
    expect(response.headers.get('Set-Cookie')).toBeNull()
    await expectError(response, 400, code)
    expect(await player.roomId()).toBe(table.roomId)
    await playMoves(table, [
      [7, 7],
      [8, 8]
    ])
    expect(table.sockets.map(socket => socket.closed)).toEqual([null, null])
  })

  it('is verified without ever touching the cookie', async () => {
    const player = await Player.register('甲')
    await player.logout()
    const { cookie } = await Player.register('乙')
    const unknown = `gomoku_session=${'x'.repeat(43)}`
    for (const candidate of [cookie, player.cookie, unknown, 'gomoku_session=bad', undefined]) {
      const response = await post('verify', { cookie: candidate })
      expect(response.status).toBe(200)
      expect(response.headers.get('Set-Cookie')).toBeNull()
      expect(await response.json()).toMatchObject({ valid: candidate === cookie })
    }
  })

  it('ends with a logout, which can be repeated', async () => {
    const player = await Player.register('甲')
    for (let round = 0; round < 2; round++) {
      const response = await player.logout()
      expect(response.status).toBe(204)
      expect(response.headers.get('Set-Cookie')).toMatch(/^gomoku_session=; Max-Age=0; Path=/)
      expect(await player.verify()).toEqual({ valid: false })
    }
    expect((await post('logout')).status).toBe(204)
  })

  it('is needed for a ticket', async () => {
    const player = await Player.register('甲')
    const response = await player.requestTicket({ target: 'lobby' })
    expect(await response.json()).toEqual({
      ticket: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      expiresInMs: TICKET_TTL_MS
    })
    expect(response.headers.get('Set-Cookie')).toBeNull()
    const body = { target: 'lobby' }
    await expectError(await post('ticket', { body }), 401, 'INVALID_SESSION')
    await player.logout()
    const { cookie } = player
    await expectError(await post('ticket', { body, cookie }), 401, 'INVALID_SESSION')
    const room = await (
      await Player.register('乙')
    ).requestTicket({ target: 'room', roomId: '123456' })
    await expectError(room, 409, 'NOT_ROOM_MEMBER')
  })

  it('is needed for the list of rooms, and so is the version of this server', async () => {
    const player = await Player.register('甲')
    const response = await player.requestRooms()
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Set-Cookie')).toBeNull()
    expect(await response.json()).toEqual({ playerId: player.playerId, rooms: [] })

    for (const version of [PROTOCOL_VERSION - 1, PROTOCOL_VERSION + 1, '', 'x']) {
      await expectError(await player.requestRooms(version), 400, 'PROTOCOL_MISMATCH')
    }
    const path = `/api/v1/gomoku/rooms?protocolVersion=${PROTOCOL_VERSION}`
    await expectError(await get(path), 401, 'INVALID_SESSION')
    await player.logout()
    await expectError(await player.requestRooms(), 401, 'INVALID_SESSION')
  })

  it('is needed to enter a room and to leave it', async () => {
    captureErrors()
    vi.setSystemTime(Date.now())
    const player = await Player.register('甲')
    const { playerId, cookie } = player
    const requestId = newRequestId()
    const data = { name: '房间', config: DEFAULT_ROOM_CONFIG }
    const create = { action: 'create_room', requestId, data, playerId }
    const leave = { action: 'leave_room', requestId, playerId }
    await expectError(await post('enter', { body: create }), 401, 'INVALID_SESSION')
    await expectError(await post('leave', { body: leave }), 401, 'INVALID_SESSION')

    const entered = await post('enter', { body: create, cookie })
    expect(await entered.json()).toEqual({
      roomId: await player.roomId(),
      ticket: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      expiresInMs: TICKET_TTL_MS
    })
    const again = { ...create, requestId: newRequestId() }
    await expectError(await post('enter', { body: again, cookie }), 429, 'RATE_LIMITED')
    advance(ROOM_ACTION_INTERVAL_MS)
    await expectError(await post('enter', { body: again, cookie }), 409, 'ALREADY_IN_ROOM')

    const leaving = { ...leave, requestId: newRequestId() }
    const unblock = blockRooms()
    await expectError(await post('leave', { body: leaving, cookie }), 503, 'ROOM_UNAVAILABLE')
    unblock()
    const left = await post('leave', { body: leaving, cookie })
    expect([left.status, await left.text()]).toEqual([204, ''])
    expect([entered, left].map(({ headers }) => headers.get('Set-Cookie'))).toEqual([null, null])
  })

  it('never shows its token in a response body', async () => {
    const player = await Player.register('甲')
    const token = player.cookie.split('=')[1]!
    for (const route of ['verify', 'ticket']) {
      const response = await post(route, { body: { target: 'lobby' }, cookie: player.cookie })
      expect(await response.text()).not.toContain(token)
    }
    expect(await (await player.requestRooms()).text()).not.toContain(token)
    expect(JSON.stringify(await player.reserveNew())).not.toContain(token)
  })
})

describe('the socket route', () => {
  const upgrade = (query = '', headers: Record<string, string> = { Origin: ORIGIN }) =>
    get(`/ws/gomoku${query}`, { headers: { Upgrade: 'websocket', ...headers } })

  it('leads to the lobby or to a room', async () => {
    for (const query of ['', '?roomId=123456']) {
      const response = await upgrade(query)
      expect(response.status).toBe(101)
      response.webSocket!.accept()
      response.webSocket!.close()
    }
  })

  it('wants an upgrade from the same origin to an existing kind of room', async () => {
    await expectError(
      await get('/ws/gomoku', { headers: { Origin: ORIGIN } }),
      426,
      'UPGRADE_REQUIRED'
    )
    await expectError(await upgrade('', {}), 403, 'FORBIDDEN_ORIGIN')
    await expectError(
      await upgrade('', { Origin: 'https://evil.example' }),
      403,
      'FORBIDDEN_ORIGIN'
    )
    for (const roomId of ['', '12345', '1234567', 'abcdef', '%2e%2e']) {
      await expectError(await upgrade(`?roomId=${roomId}`), 400, 'INVALID_PAYLOAD')
    }
  })
})

describe('rate limits', () => {
  /** A binding that has run out for one address, and records whom it was asked about. */
  function exhausted(address: string) {
    const keys: string[] = []
    const limiter: RateLimit = {
      limit: async ({ key }) => {
        keys.push(key)
        return { success: key !== address }
      }
    }
    return { keys, limiter }
  }

  it.each(['/api/v1/ping', '/api/v1/gomoku/verify', '/api/nope'])('cover %s', async path => {
    const { keys, limiter } = exhausted('192.0.2.1')
    const request = (address?: string) =>
      app.request(
        `${ORIGIN}${path}`,
        { headers: address ? { 'CF-Connecting-IP': address } : {} },
        { ...env, API_LIMITER: limiter }
      )
    await expectError(await request('192.0.2.1'), 429, 'RATE_LIMITED')
    expect((await request('192.0.2.2')).status).not.toBe(429)
    expect((await request()).status).not.toBe(429)
    expect(keys).toEqual(['192.0.2.1', '192.0.2.2', 'unknown'])
  })

  it('cover the list of rooms separately, so that looking at it keeps nobody from playing', async () => {
    const { cookie } = await Player.register('甲')
    const { keys, limiter } = exhausted('192.0.2.1')
    const request = (route: string, bindings: object) =>
      app.request(
        `${ORIGIN}/api/v1/gomoku/${route}`,
        { headers: { 'CF-Connecting-IP': '192.0.2.1', Cookie: cookie } },
        { ...env, ...bindings }
      )
    const rooms = `rooms?protocolVersion=${PROTOCOL_VERSION}`
    await expectError(await request(rooms, { ROOMS_LIMITER: limiter }), 429, 'RATE_LIMITED')
    expect((await request(rooms, { API_LIMITER: limiter })).status).toBe(200)
    expect((await request('ticket', { ROOMS_LIMITER: limiter })).status).toBe(405)
    expect(keys).toEqual(['192.0.2.1'])
  })

  it('cover socket upgrades separately', async () => {
    const { limiter } = exhausted('192.0.2.1')
    const response = await app.request(
      `${ORIGIN}/ws/gomoku`,
      { headers: { Upgrade: 'websocket', Origin: ORIGIN, 'CF-Connecting-IP': '192.0.2.1' } },
      { ...env, SOCKET_LIMITER: limiter }
    )
    await expectError(response, 429, 'RATE_LIMITED')
  })
})

describe('behind a reverse proxy', () => {
  const PLAYER = '192.0.2.1'
  const PROXY = '198.51.100.7'
  const SECRET = 'known to the proxy'
  const proxied = {
    Origin: 'https://play.example',
    'CF-Connecting-IP': PROXY,
    'X-Forwarded-For': PLAYER,
    'X-Forwarded-Host': 'play.example',
    'X-Origin-Secret': SECRET
  }
  type Changes = { [name in keyof typeof proxied]?: string | undefined }

  const UNPROVEN: [string, string | undefined, Changes][] = [
    ['the request has no secret', SECRET, { 'X-Origin-Secret': undefined }],
    ['the secret is wrong', SECRET, { 'X-Origin-Secret': `${SECRET}!` }],
    ['the Worker has no secret', undefined, {}],
    ['the Worker has an empty secret', '', { 'X-Origin-Secret': '' }]
  ]

  /** Registers a guest and opens a socket, with changes to what the proxy would send. */
  async function visit(changes: Changes, bindings: object): Promise<[Response, Response]> {
    const headers = new Headers()
    for (const [name, value] of Object.entries({ ...proxied, ...changes })) {
      if (value !== undefined) headers.set(name, value)
    }
    const allBindings = { ...env, ORIGIN_SECRET: SECRET, ...bindings }
    const register = await app.request(
      `${ORIGIN}/api/v1/gomoku/register`,
      { method: 'POST', headers, body: JSON.stringify(registration('甲')) },
      allBindings
    )
    headers.set('Upgrade', 'websocket')
    const upgrade = await app.request(`${ORIGIN}/ws/gomoku`, { headers }, allBindings)
    upgrade.webSocket?.accept()
    upgrade.webSocket?.close()
    return [register, upgrade]
  }

  /** The addresses that the two requests count for. */
  async function countedFor(changes: Changes, bindings: object = {}): Promise<string[]> {
    const keys: string[] = []
    const limiter: RateLimit = {
      limit: async ({ key }) => {
        keys.push(key)
        return { success: false }
      }
    }
    const limiters = { API_LIMITER: limiter, SOCKET_LIMITER: limiter }
    for (const response of await visit(changes, { ...bindings, ...limiters })) {
      await expectError(response, 429, 'RATE_LIMITED')
    }
    return keys
  }

  it.each([
    ['the player', PLAYER, PLAYER],
    ['the player with an IPv6 address', '2001:db8::1', '2001:db8::1'],
    ['the player who has made up another address', `10.0.0.1, ${PLAYER}`, PLAYER],
    ['the player if Cloudflare has added the proxy', `${PLAYER},${PROXY}`, PLAYER],
    ['the player if both have happened', `10.0.0.1, ${PLAYER}, ${PROXY}`, PLAYER],
    ['the proxy if it names nobody', undefined, PROXY],
    ['the proxy if the list is empty', '', PROXY],
    ['the proxy if it names only itself', PROXY, PROXY]
  ])('a request counts for %s', async (_, forwardedFor, address) => {
    expect(await countedFor({ 'X-Forwarded-For': forwardedFor })).toEqual([address, address])
  })

  it.each(UNPROVEN)('a request counts for the proxy if %s', async (_, ORIGIN_SECRET, changes) => {
    const keys = await countedFor({ Origin: ORIGIN, ...changes }, { ORIGIN_SECRET })
    expect(keys).toEqual([PROXY, PROXY])
  })

  it('pages of the host that the proxy names are accepted', async () => {
    const [register, upgrade] = await visit({}, {})
    expect(register.status).toBe(200)
    expect(upgrade.status).toBe(101)
  })

  it.each([
    'https://evil.example',
    'http://play.example',
    'https://play.example:8443',
    ORIGIN,
    undefined
  ])('the origin %s is refused', async origin => {
    for (const response of await visit({ Origin: origin }, {})) {
      await expectError(response, 403, 'FORBIDDEN_ORIGIN')
    }
  })

  it.each(['https://play.example', ORIGIN])(
    'the origin %s is refused if the proxy names no host',
    async origin => {
      for (const response of await visit({ Origin: origin, 'X-Forwarded-Host': undefined }, {})) {
        await expectError(response, 403, 'FORBIDDEN_ORIGIN')
      }
    }
  )

  it.each(UNPROVEN)('pages of another host are refused if %s', async (_, secret, changes) => {
    for (const response of await visit(changes, { ORIGIN_SECRET: secret })) {
      await expectError(response, 403, 'FORBIDDEN_ORIGIN')
    }
  })
})

describe('page shell', () => {
  // The test runtime has no built assets, so this stands in for the asset binding.
  const assets = { fetch: async (request: Request) => new Response(new URL(request.url).pathname) }
  const visit = (init: RequestInit) =>
    app.request(`${ORIGIN}/gomoku/`, init, { ...env, ASSETS: assets as unknown as Fetcher })

  it.each<[string, RequestInit]>([
    ['a page navigation', { headers: { 'Sec-Fetch-Mode': 'navigate' } }],
    ['a client without fetch metadata that accepts HTML', { headers: { Accept: 'text/html,*/*' } }]
  ])('is served to %s', async (_, init) => {
    const response = await visit(init)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('/')
  })

  it.each<[string, RequestInit]>([
    ['a script request', { headers: { 'Sec-Fetch-Mode': 'no-cors', Accept: '*/*' } }],
    ['a fetch that accepts HTML', { headers: { 'Sec-Fetch-Mode': 'cors', Accept: 'text/html' } }],
    ['a client that states nothing', {}],
    ['a form post', { method: 'POST', headers: { 'Sec-Fetch-Mode': 'navigate' } }]
  ])('is not served to %s', async (_, init) => {
    const response = await visit(init)
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('Not found')
  })
})
