import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import app from './index'
import { GomokuLobby } from './lobby/lobby'

const ORIGIN = 'https://games.example'

function get(path: string, init?: RequestInit) {
  return exports.default.fetch(new Request(`${ORIGIN}${path}`, init))
}

describe('API routes', () => {
  it('answers the health check', async () => {
    const response = await get('/api/v1/ping')
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual({ status: 'healthy', message: 'pong' })
  })

  it.each(['/api', '/api/v1/nope', '/ws', '/ws/nope'])(
    'answers %s with a JSON 404, even to a page navigation',
    async path => {
      const response = await get(path, { headers: { 'Sec-Fetch-Mode': 'navigate' } })
      expect(response.status).toBe(404)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })
    }
  )

  it('refuses a wrong method on a known route', async () => {
    const response = await get('/api/v1/ping', { method: 'POST' })
    expect(response.status).toBe(405)
    expect(response.headers.get('Allow')).toBe('GET, HEAD')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toMatchObject({ error: { code: 'METHOD_NOT_ALLOWED' } })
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

describe('Durable Objects', () => {
  it('are reachable and have SQLite storage', async () => {
    const lobby = env.GOMOKU_LOBBY.getByName('lobby')
    const answer = await runInDurableObject(lobby, (instance, state) => {
      expect(instance).toBeInstanceOf(GomokuLobby)
      return state.storage.sql.exec<{ answer: number }>('SELECT 42 AS answer').one().answer
    })
    expect(answer).toBe(42)
  })

  it('keep a WebSocket open and answer its heartbeat through hibernation', async () => {
    const lobby = env.GOMOKU_LOBBY.getByName('lobby')
    const { webSocket } = await lobby.fetch(ORIGIN, { headers: { Upgrade: 'websocket' } })
    const socket = webSocket!
    socket.accept()

    const ping = () =>
      new Promise(resolve => {
        socket.addEventListener('message', event => resolve(event.data), { once: true })
        socket.send('ping')
      })
    expect(await ping()).toBe('pong')
    await evictDurableObject(lobby)
    expect(await ping()).toBe('pong')
    socket.close()
  })
})
