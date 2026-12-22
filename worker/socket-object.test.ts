import {
  AUTHENTICATION_TIMEOUT_MS,
  FRAME_BUCKET_CAPACITY,
  FRAME_BUCKET_REFILL_PER_SECOND,
  MAX_CONSECUTIVE_REJECTIONS,
  MAX_FRAME_BYTES
} from '@shared/gomoku/limits'
import { CLOSE, HEARTBEAT_PING, HEARTBEAT_PONG, PROTOCOL_VERSION } from '@shared/gomoku/protocol'
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { captureErrors, holdNextRedemption } from './test/faults'
import {
  lobbyStub,
  newRequestId,
  openRoom,
  ORIGIN,
  Player,
  roomStub,
  TestSocket
} from './test/players'

beforeEach(() => reset())
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('authentication', () => {
  it.each<[string, string]>([
    ['another action', JSON.stringify({ action: 'list_rooms', requestId: 'request-1' })],
    ['no JSON', 'hello'],
    ['a malformed ticket', JSON.stringify({ action: 'authenticate', data: { ticket: 'x' } })]
  ])('has to be the first frame, not %s', async (_, message) => {
    const socket = await TestSocket.open()
    socket.sendRaw(message)
    expect(await socket.untilClosed()).toEqual(CLOSE.UNAUTHORIZED)
    expect(socket.frames).toMatchObject([
      { type: 'error_message', data: { code: 'INVALID_PAYLOAD', action: 'authenticate' } }
    ])
  })

  it.each([PROTOCOL_VERSION - 1, PROTOCOL_VERSION + 1])(
    'names the reason to a client of protocol version %i, and leaves its ticket alone',
    async version => {
      const player = await Player.register('甲')
      const ticket = await player.ticket()
      const outdated = await TestSocket.open()
      outdated.authenticate(ticket, version)
      expect(await outdated.untilClosed()).toEqual(CLOSE.PROTOCOL_MISMATCH)
      expect(outdated.frames).toMatchObject([{ data: { code: 'PROTOCOL_MISMATCH' } }])

      const socket = await TestSocket.open()
      socket.authenticate(ticket)
      await socket.until('the greeting', () => socket.authenticated)
      expect(socket.authenticated).toMatchObject({
        protocolVersion: PROTOCOL_VERSION,
        playerId: player.playerId,
        nickname: '甲',
        room: null
      })
    }
  )

  it('has a deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const player = await Player.register('甲')
    const silent = await TestSocket.open()
    const lively = await player.enterLobby()
    const pass = (ms: number) =>
      runInDurableObject(lobbyStub(), () => {
        vi.advanceTimersByTime(ms)
      })
    await pass(AUTHENTICATION_TIMEOUT_MS - 1)
    expect(silent.closed).toBeNull()
    await pass(1)
    expect(await silent.untilClosed()).toEqual(CLOSE.UNAUTHORIZED)
    expect(await lively.request('list_rooms')).toBe('ok')
  })

  it('must not be followed by anything before it has succeeded', async () => {
    const { roomId, players, sockets } = await openRoom(['甲'])
    const redemption = holdNextRedemption()
    const hasty = await players[0]!.connect(roomId)
    await redemption.untilHeld()
    hasty.post('toggle_ready', { ready: true })
    expect(await hasty.untilClosed()).toEqual(CLOSE.UNAUTHORIZED)
    redemption.release()
    expect(await sockets[0]!.request('toggle_ready', { ready: false })).toBe('ok')
    expect(hasty.frames).toEqual([])
  })

  it('comes to nothing if the socket closes meanwhile', async () => {
    const { roomId, sockets } = await openRoom(['甲'])
    const player = await Player.register('乙')
    await player.reserve(roomId)
    const redemption = holdNextRedemption()
    const socket = await player.connect(roomId)
    await redemption.untilHeld()
    socket.close()
    await socket.untilClosed()
    redemption.release()
    expect(await sockets[0]!.request('toggle_ready', { ready: true })).toBe('ok')
    expect(sockets[0]!.state.opponent).toBeNull()
    expect((await player.enterRoom(roomId)).state.self.role).toBe('opponent')
  })

  it('reports a failure of the server as such', async () => {
    captureErrors()
    const player = await Player.register('甲')
    const ticket = await player.ticket()
    const socket = await TestSocket.open()
    vi.spyOn(crypto.subtle, 'digest').mockRejectedValueOnce(new Error('No entropy'))
    socket.authenticate(ticket)
    expect(await socket.untilClosed()).toEqual(CLOSE.UNAUTHORIZED)
    expect(socket.frames).toMatchObject([{ data: { code: 'INTERNAL_ERROR' } }])
  })

  it('leaves one lobby socket per player, the newest', async () => {
    const player = await Player.register('甲')
    const first = await player.enterLobby()
    const second = await player.enterLobby()
    expect(await first.untilClosed()).toEqual(CLOSE.SESSION_REPLACED)
    expect(await second.request('list_rooms')).toBe('ok')
  })
})

describe('frames', () => {
  it('have to be text of limited size', async () => {
    const player = await Player.register('甲')
    const binary = await player.enterLobby()
    binary.sendRaw(new Uint8Array([1, 2, 3]).buffer)
    expect(await binary.untilClosed()).toEqual(CLOSE.UNSUPPORTED_DATA)

    const large = await player.enterLobby()
    // Three bytes for each of these characters
    large.sendRaw('好'.repeat(Math.floor(MAX_FRAME_BYTES / 3)))
    large.sendRaw('x'.repeat(MAX_FRAME_BYTES))
    expect(await large.request('list_rooms')).toBe('ok')
    large.sendRaw('好'.repeat(Math.floor(MAX_FRAME_BYTES / 3) + 1))
    expect(await large.untilClosed()).toEqual(CLOSE.MESSAGE_TOO_BIG)
  })

  it('that make no sense are answered with whatever identifies them', async () => {
    const lobby = await (await Player.register('甲')).enterLobby()
    const requestId = newRequestId()
    lobby.sendRaw('{')
    lobby.sendRaw(JSON.stringify({ action: 'place_stone', requestId }))
    lobby.sendRaw(JSON.stringify({ action: 'fly', requestId }))
    await lobby.until('three errors', () => lobby.frames.length === 5)
    expect(lobby.frames.slice(2)).toEqual([
      { type: 'error_message', data: { code: 'INVALID_PAYLOAD', message: 'Invalid frame' } },
      {
        type: 'error_message',
        data: {
          code: 'INVALID_PAYLOAD',
          message: 'Invalid frame',
          requestId,
          action: 'place_stone'
        }
      },
      {
        type: 'error_message',
        data: { code: 'INVALID_PAYLOAD', message: 'Invalid frame', requestId }
      }
    ])
  })

  it('that keep coming too fast are refused, and finally end the connection', async () => {
    vi.setSystemTime(Date.now())
    const lobby = await (await Player.register('甲')).enterLobby()
    const total = FRAME_BUCKET_CAPACITY + MAX_CONSECUTIVE_REJECTIONS
    const ids = Array.from({ length: total }, () => lobby.post('list_rooms'))
    expect(await lobby.untilClosed()).toEqual(CLOSE.POLICY_VIOLATION)
    const outcomes = ids.map(id => lobby.outcomes(id)[0]!.type)
    expect(outcomes.filter(type => type === 'action_ack')).toHaveLength(FRAME_BUCKET_CAPACITY)
    expect(outcomes.filter(type => type === 'error_message')).toHaveLength(
      MAX_CONSECUTIVE_REJECTIONS
    )
  })

  it('that are answered in between start the count of refusals again', async () => {
    vi.setSystemTime(Date.now())
    const { sockets } = await openRoom(['甲'])
    const [host] = sockets
    const requestId = newRequestId()
    expect(await host!.request('toggle_ready', { ready: true }, requestId)).toBe('ok')
    // Uses up what is left of the bucket, and then all refusals but one.
    let refusals = 0
    while (refusals < MAX_CONSECUTIVE_REJECTIONS - 1) {
      if ((await host!.request('claim_seat')) === 'RATE_LIMITED') refusals++
      else refusals = 0
    }
    // Enough for one frame, which is a mere replay.
    vi.setSystemTime(Date.now() + 1_000 / FRAME_BUCKET_REFILL_PER_SECOND)
    expect(await host!.request('toggle_ready', { ready: true }, requestId)).toBe('ok')
    expect(await host!.request('toggle_ready', { ready: true })).toBe('RATE_LIMITED')
    expect(await host!.request('toggle_ready', { ready: true })).toBe('RATE_LIMITED')
    expect(host!.closed).toBeNull()
  })
})

describe('connections', () => {
  it('answer the heartbeat, also while the object hibernates', async () => {
    const response = await lobbyStub().fetch(ORIGIN, { headers: { Upgrade: 'websocket' } })
    const socket = response.webSocket!
    socket.accept()
    const nextMessage = () =>
      new Promise(resolve => {
        socket.addEventListener('message', ({ data }) => resolve(data), { once: true })
      })
    const greeting = nextMessage()
    const ticket = await (await Player.register('甲')).ticket()
    socket.send(
      JSON.stringify({
        action: 'authenticate',
        data: { protocolVersion: PROTOCOL_VERSION, ticket }
      })
    )
    await greeting
    await nextMessage()
    const heartbeat = async () => {
      const answer = nextMessage()
      socket.send(HEARTBEAT_PING)
      expect(await answer).toBe(HEARTBEAT_PONG)
    }
    await heartbeat()
    await evictDurableObject(lobbyStub())
    await heartbeat()
    // The second answer did not even wake it.
    await expect(evictDurableObject(lobbyStub())).rejects.toThrow('not currently running')
    socket.close()
  })

  it.each([
    ['lobby', 'version'],
    ['room', 'version'],
    ['lobby', 'protocolVersion'],
    ['room', 'protocolVersion']
  ])(
    'that a hibernating %s has kept from code with another %s have to start over',
    async (kind, version) => {
      const { roomId, players, sockets } = await openRoom(['甲'])
      const isLobby = kind === 'lobby'
      const socket = isLobby ? await players[0]!.enterLobby() : sockets[0]!
      const stub = isLobby ? lobbyStub() : roomStub(roomId)
      await runInDurableObject(stub, (_, ctx) => {
        for (const ws of ctx.getWebSockets()) {
          const attachment = ws.deserializeAttachment() as Record<string, unknown>
          expect(attachment[version]).toEqual(expect.any(Number))
          ws.serializeAttachment({ ...attachment, [version]: 1 })
        }
      })
      await evictDurableObject(stub)
      // Any event will do.
      if (isLobby) await players[0]!.verify()
      else await roomStub(roomId).checkIn({ instanceId: 1 })
      expect(await socket.untilClosed()).toEqual(CLOSE.UNAUTHORIZED)
      const again = isLobby ? await players[0]!.enterLobby() : await players[0]!.enterRoom(roomId)
      expect(again.closed).toBeNull()
    }
  )
})
