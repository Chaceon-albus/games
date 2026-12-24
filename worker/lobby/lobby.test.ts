import {
  BOARD_SIZE,
  DISCONNECT_GRACE_MS,
  MAX_PLAYERS_PER_ROOM,
  MAX_ROOMS,
  MAX_SPECTATORS_PER_ROOM,
  PEER_RETRY_DELAY_MS,
  RESERVATION_TTL_MS,
  ROOM_ACTION_INTERVAL_MS,
  ROOM_CHECK_IN_INTERVAL_MS,
  ROOM_IDLE_LIMIT_MS,
  SESSION_TTL_MS,
  TICKET_TTL_MS
} from '@shared/gomoku/limits'
import { CLOSE, DEFAULT_ROOM_CONFIG } from '@shared/gomoku/protocol'
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject
} from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RoomReport } from '../contract'
import {
  blockReports,
  blockRooms,
  captureErrors,
  failWrite,
  holdNextCheckIn,
  holdNextReconciliation,
  holdNextRelease,
  holdNextRedemption,
  watchReports
} from '../test/faults'
import {
  advance,
  lobbyStub,
  newRequestId,
  openRoom,
  Player,
  playMoves,
  post,
  registration,
  roomStub,
  settle,
  startMatch,
  TestSocket,
  type Table
} from '../test/players'

beforeEach(async () => {
  await reset()
  vi.setSystemTime(Date.now())
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const newRoom = { name: '测试房间', config: DEFAULT_ROOM_CONFIG }

async function runLobbyAlarm(): Promise<void> {
  expect(await runDurableObjectAlarm(lobbyStub())).toBe(true)
}

const query = <T extends Record<string, SqlStorageValue>>(
  sql: string,
  ...bindings: SqlStorageValue[]
) =>
  runInDurableObject(lobbyStub(), (_, { storage }) =>
    storage.sql.exec<T>(sql, ...bindings).toArray()
  )

const countRooms = async () => (await query('SELECT * FROM rooms')).length

/** What only the lobby and the room know about a player's visit. */
async function visitOf({ playerId }: Player) {
  const [visit] = await query<{ membershipId: string; instanceId: number; state: string }>(
    `SELECT membership_id AS membershipId, instance_id AS instanceId, state
     FROM memberships WHERE player_id = ?`,
    playerId
  )
  return visit ?? null
}

describe('the room list', () => {
  it('shows a room once its creator has arrived, and tells everyone in the lobby', async () => {
    const watcher = await (await Player.register('旁观者')).enterLobby()
    const host = await Player.register('甲')
    const roomId = await host.createRoom()
    expect(await watcher.request('list_rooms')).toBe('ok')
    expect(watcher.roomLists).toEqual([[], []])

    const room = await host.enterRoom(roomId)
    await watcher.until('the new room', () => watcher.roomLists.length === 3)
    expect(watcher.roomLists.at(-1)).toEqual([
      {
        id: roomId,
        name: '测试房间',
        status: 'waiting',
        playerCount: 1,
        maxPlayers: 2,
        spectatorCount: 0,
        maxSpectators: 256,
        creatorName: '甲'
      }
    ])
    expect(await room.request('leave_room')).toBe('ok')
    await watcher.until('the empty list', () => watcher.roomLists.length === 4)
    expect(watcher.roomLists.at(-1)).toEqual([])
  })

  it('follows the status of a match, but not its moves', async () => {
    const table = await openRoom(['甲', '乙'])
    const watcher = await (await Player.register('旁观者')).enterLobby()
    await startMatch(table)
    await watcher.until('the match', () => watcher.roomLists.at(-1)?.[0]?.status === 'playing')
    const seen = watcher.frames.length
    await playMoves(table, [
      [7, 7],
      [8, 8]
    ])
    expect(await table.sockets[0]!.act('resign')).toBe('ok')
    await watcher.until('the end', () => watcher.roomLists.at(-1)?.[0]?.status === 'waiting')
    expect(watcher.frames).toHaveLength(seen + 1)
  })
})

describe('belonging to a room', () => {
  it('is possible for one room at a time', async () => {
    const { roomId } = await openRoom(['甲'])
    const player = await Player.register('乙')
    const own = await player.createRoom()
    const lobby = await player.enterLobby()
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await lobby.request('create_room', newRoom)).toBe('ALREADY_IN_ROOM')
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await lobby.request('join_room', { roomId })).toBe('ALREADY_IN_ROOM')
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await lobby.request('join_room', { roomId: own })).toBe('ok')
    expect(await player.roomId()).toBe(own)
  })

  it('cannot be had twice by asking for two rooms at once', async () => {
    captureErrors()
    const [first, second] = [await openRoom(['甲']), await openRoom(['乙'])]
    const third = await openRoom(['丙', '丁'])
    const player = third.players[1]!
    const lobby = await player.enterLobby()
    const unblock = blockRooms()
    expect(await lobby.request('leave_room')).toBe('ROOM_UNAVAILABLE')
    unblock()

    // The first request waits for the previous room, and the second one gets ahead of it.
    const release = holdNextRelease()
    advance(ROOM_ACTION_INTERVAL_MS)
    const waiting = lobby.request('join_room', { roomId: first.roomId })
    await release.untilHeld()
    await vi.waitFor(async () => expect(await visitOf(player)).toBeNull())
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await lobby.request('join_room', { roomId: second.roomId })).toBe('ok')
    const visit = await visitOf(player)
    release.release()
    expect(await waiting).toBe('ALREADY_IN_ROOM')
    expect(await visitOf(player)).toEqual(visit)
    expect(await player.roomId()).toBe(second.roomId)
  })

  it('is spaced by the action as well as by the request', async () => {
    const lobby = await (await Player.register('甲')).enterLobby()
    const requestId = newRequestId()
    const join = { roomId: '111111' }
    expect(await lobby.request('join_room', join, requestId)).toBe('ROOM_NOT_FOUND')
    expect(await lobby.request('join_room', join, requestId)).toBe('ROOM_NOT_FOUND')
    expect(await lobby.request('create_room', newRoom, requestId)).toBe('RATE_LIMITED')
    expect(await countRooms()).toBe(0)
  })

  it('is not granted to a socket that was replaced while it had to wait', async () => {
    captureErrors()
    const { players } = await openRoom(['甲', '乙'])
    const player = players[1]!
    const old = await player.enterLobby()
    const unblock = blockRooms()
    expect(await old.request('leave_room')).toBe('ROOM_UNAVAILABLE')
    unblock()
    advance(ROOM_ACTION_INTERVAL_MS)
    const release = holdNextRelease()
    old.post('create_room', newRoom)
    await release.untilHeld()

    const lobby = await player.enterLobby()
    expect(await old.untilClosed()).toEqual(CLOSE.SESSION_REPLACED)
    release.release()
    await vi.waitFor(async () => expect(await visitOf(player)).toBeNull())
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await lobby.request('create_room', newRoom)).toBe('ok')
    expect(await countRooms()).toBe(2)
  })

  it('takes a room that exists and that its creator has reached', async () => {
    const unlisted = await (await Player.register('甲')).createRoom()
    const lobby = await (await Player.register('乙')).enterLobby()
    expect(await lobby.request('join_room', { roomId: unlisted })).toBe('ROOM_NOT_FOUND')
    advance(ROOM_ACTION_INTERVAL_MS)
    const other = unlisted === '111111' ? '222222' : '111111'
    expect(await lobby.request('join_room', { roomId: other })).toBe('ROOM_NOT_FOUND')
  })

  it('is not oversubscribed by simultaneous joins', async () => {
    const { roomId, players } = await openRoom(['甲'])
    const visit = await vi.waitFor(async () => {
      const visit = await visitOf(players[0]!)
      expect(visit?.state).toBe('confirmed')
      return visit!
    })
    await runInDurableObject(lobbyStub(), (_, { storage }) => {
      for (let index = 0; index < MAX_PLAYERS_PER_ROOM + MAX_SPECTATORS_PER_ROOM - 2; index++) {
        storage.sql.exec(
          "INSERT INTO memberships VALUES (?, ?, ?, 'reserved', ?)",
          `player-${index}`,
          `visit-${index}`,
          visit.instanceId,
          Date.now() + RESERVATION_TTL_MS
        )
      }
    })
    const lobbies = [
      await (await Player.register('乙')).enterLobby(),
      await (await Player.register('丙')).enterLobby()
    ]
    const outcomes = await Promise.all(lobbies.map(lobby => lobby.request('join_room', { roomId })))
    expect(outcomes.toSorted()).toEqual(['ROOM_CAPACITY_REACHED', 'ok'])
  })

  it('is limited to the maximum number of rooms', async () => {
    await runInDurableObject(lobbyStub(), (_, { storage }) => {
      for (let index = 0; index < MAX_ROOMS - 1; index++) {
        storage.sql.exec(
          `INSERT INTO rooms (room_id, name, config, status, player_count, spectator_count,
             creator_name, report_sequence, reported_at, listed)
           VALUES (?, '', '{}', 'waiting', 1, 0, '', 0, 0, 0)`,
          `room-${index}`
        )
      }
    })
    await (await Player.register('甲')).createRoom()
    const lobby = await (await Player.register('乙')).enterLobby()
    expect(await lobby.request('create_room', newRoom)).toBe('ROOM_LIMIT_REACHED')
  })

  it('needs a valid name and valid settings', async () => {
    const lobby = await (await Player.register('甲')).enterLobby()
    const { config } = newRoom
    expect(await lobby.request('create_room', { name: '  ', config })).toBe('INVALID_ROOM_CONFIG')
    const partial = { name: '房间', config: { disableChat: true } }
    expect(await lobby.request('create_room', partial)).toBe('INVALID_ROOM_CONFIG')
    expect(await lobby.request('join_room', { roomId: '12' })).toBe('INVALID_PAYLOAD')
  })

  it('is granted once when the reply got lost', async () => {
    const player = await Player.register('甲')
    const requestId = newRequestId()
    const lobby = await player.enterLobby()
    expect(await lobby.request('create_room', newRoom, requestId)).toBe('ok')
    await evictDurableObject(lobbyStub(), { webSockets: 'close' })

    const again = await player.enterLobby()
    expect(await again.request('create_room', newRoom, requestId)).toBe('ok')
    expect(again.outcomes(requestId)[0]).toMatchObject({ data: { roomId: await player.roomId() } })
    expect(await countRooms()).toBe(1)
  })
})

describe('a reservation', () => {
  it('that nobody uses ends after a minute, and takes a room without members with it', async () => {
    const player = await Player.register('甲')
    await player.createRoom()
    advance(RESERVATION_TTL_MS - 1)
    await runLobbyAlarm()
    expect(await player.roomId()).not.toBeNull()
    advance(1)
    await runLobbyAlarm()
    expect(await player.roomId()).toBeNull()
    expect(await countRooms()).toBe(0)
  })

  it('that nobody uses leaves the room to the others', async () => {
    const { roomId, players, sockets } = await openRoom(['甲'])
    const player = await Player.register('乙')
    await player.reserve(roomId)
    advance(RESERVATION_TTL_MS)
    await runLobbyAlarm()
    expect(await player.roomId()).toBeNull()
    expect(await players[0]!.roomId()).toBe(roomId)
    expect(sockets[0]!.state.opponent).toBeNull()
  })

  it('is confirmed on request if the room has let the player in but could not say so', async () => {
    captureErrors()
    const player = await Player.register('甲')
    const roomId = await player.createRoom()
    const unblock = blockReports()
    const socket = await player.enterRoom(roomId)
    expect(await visitOf(player)).toMatchObject({ state: 'reserved' })
    advance(RESERVATION_TTL_MS)
    await runLobbyAlarm()
    expect(await visitOf(player)).toMatchObject({ state: 'confirmed' })
    unblock()
    expect(await socket.request('toggle_ready', { ready: true })).toBe('ok')
  })

  it('stays while its room cannot be asked', async () => {
    captureErrors()
    const player = await Player.register('甲')
    const roomId = await player.createRoom()
    const unblock = blockRooms()
    advance(RESERVATION_TTL_MS)
    await runLobbyAlarm()
    expect(await player.roomId()).toBe(roomId)
    unblock()
    advance(PEER_RETRY_DELAY_MS)
    await runLobbyAlarm()
    expect(await player.roomId()).toBeNull()
  })

  it('that was renewed while the room was being asked survives the answer', async () => {
    const { roomId } = await openRoom(['甲'])
    const player = await Player.register('乙')
    await player.reserve(roomId)
    advance(RESERVATION_TTL_MS)
    const reconciliation = holdNextReconciliation()
    const alarm = runDurableObjectAlarm(lobbyStub())
    await reconciliation.untilHeld()
    await player.reserve(roomId)
    reconciliation.release()
    await alarm
    expect(await player.roomId()).toBe(roomId)
    expect((await player.enterRoom(roomId)).state.self.role).toBe('opponent')
  })
})

describe('leaving through the lobby', () => {
  it('ends a visit that never began', async () => {
    const player = await Player.register('甲')
    await player.createRoom()
    const lobby = await player.enterLobby()
    const requestId = newRequestId()
    expect(await lobby.request('leave_room', undefined, requestId)).toBe('ok')
    expect(await player.roomId()).toBeNull()
    expect(await countRooms()).toBe(0)
    expect(await lobby.request('leave_room', undefined, requestId)).toBe('ok')
    expect(await lobby.request('leave_room')).toBe('NOT_ROOM_MEMBER')
  })

  it('takes the player out of the room as well', async () => {
    const { players, sockets } = await openRoom(['甲', '乙'])
    const lobby = await players[1]!.enterLobby()
    expect(await lobby.request('leave_room')).toBe('ok')
    expect(await sockets[1]!.untilClosed()).toEqual(CLOSE.LEFT_ROOM)
    await sockets[0]!.untilState('an open seat', state => state.opponent === null)
  })

  it('does not end a later visit when the request comes again', async () => {
    const { roomId, players } = await openRoom(['甲', '乙'])
    const player = players[1]!
    const lobby = await player.enterLobby()
    const release = holdNextRelease()
    const requestId = lobby.post('leave_room')
    await release.untilHeld()
    // The room reports the departure before its answer to the lobby arrives.
    await vi.waitFor(async () => expect(await visitOf(player)).toBeNull())

    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await lobby.request('join_room', { roomId })).toBe('ok')
    const socket = await player.enterRoom(roomId)
    expect(await lobby.request('leave_room', undefined, requestId)).toBe('ok')
    release.release()
    await lobby.until('the first reply as well', () => lobby.outcomes(requestId).length === 2)
    expect(await player.roomId()).toBe(roomId)
    expect(await socket.request('toggle_ready', { ready: true })).toBe('ok')
  })

  it('holds the player back until the room can be told', async () => {
    captureErrors()
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    const [, player] = players
    const unblock = blockRooms()
    const lobby = await player!.enterLobby()
    expect(await lobby.request('leave_room')).toBe('ROOM_UNAVAILABLE')
    expect(await player!.roomId()).toBeNull()
    expect((await player!.requestTicket({ target: 'room', roomId })).status).toBe(409)
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await lobby.request('create_room', newRoom)).toBe('ROOM_UNAVAILABLE')
    expect(sockets[1]!.closed).toBeNull()

    unblock()
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await lobby.request('create_room', newRoom)).toBe('ok')
    expect(await sockets[1]!.untilClosed()).toEqual(CLOSE.LEFT_ROOM)
  })

  it('is finished by the alarm if need be', async () => {
    captureErrors()
    const { players, sockets } = await openRoom(['甲', '乙'])
    const unblock = blockRooms()
    const lobby = await players[1]!.enterLobby()
    expect(await lobby.request('leave_room')).toBe('ROOM_UNAVAILABLE')
    unblock()
    advance(PEER_RETRY_DELAY_MS)
    await runLobbyAlarm()
    expect(await sockets[1]!.untilClosed()).toEqual(CLOSE.LEFT_ROOM)
    expect(await visitOf(players[1]!)).toBeNull()
  })
})

describe('signing out', () => {
  it('ends the session, its sockets and its place in a match', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host, opponent] = table.players
    const lobby = await host!.enterLobby()
    const ticket = await host!.ticket()
    await startMatch(table)
    expect((await host!.logout()).status).toBe(204)
    expect(await lobby.untilClosed()).toEqual(CLOSE.SESSION_REVOKED)
    expect(await table.sockets[0]!.untilClosed()).toEqual(CLOSE.SESSION_REVOKED)
    expect(await host!.verify()).toEqual({ valid: false })
    await table.sockets[1]!.untilState('the host seat', state => state.self.role === 'host')
    expect(table.sockets[1]!.state).toMatchObject({ status: 'waiting', winner: '' })
    expect(await opponent!.roomId()).toBe(table.roomId)

    const late = await TestSocket.open()
    late.authenticate(ticket)
    expect(await late.untilClosed()).toEqual(CLOSE.UNAUTHORIZED)
    for (const name of ['sessions', 'tickets', 'completed_requests', 'memberships']) {
      expect(await query(`SELECT * FROM ${name} WHERE player_id = ?`, host!.playerId)).toEqual([])
    }
  })

  it.each(['leave_room', 'create_room', 'join_room'] as const)(
    'leaves nothing behind when %s was still waiting for the room',
    async action => {
      captureErrors()
      const { roomId, players } = await openRoom(['甲', '乙'])
      const player = players[1]!
      const lobby = await player.enterLobby()
      if (action !== 'leave_room') {
        const unblock = blockRooms()
        expect(await lobby.request('leave_room')).toBe('ROOM_UNAVAILABLE')
        unblock()
        advance(ROOM_ACTION_INTERVAL_MS)
      }
      const release = holdNextRelease()
      const data = { leave_room: undefined, create_room: newRoom, join_room: { roomId } }[action]
      lobby.post(action, data)
      await release.untilHeld()
      expect((await player.logout()).status).toBe(204)
      release.release()
      await new Promise(resolve => setTimeout(resolve, 50))
      for (const name of ['sessions', 'completed_requests', 'memberships']) {
        expect(await query(`SELECT * FROM ${name} WHERE player_id = ?`, player.playerId)).toEqual(
          []
        )
      }
      expect(await countRooms()).toBe(1)
    }
  )

  it('works while the room is out of reach, which hears of it later', async () => {
    captureErrors()
    const { players, sockets } = await openRoom(['甲', '乙'])
    const unblock = blockRooms()
    expect((await players[1]!.logout()).status).toBe(204)
    expect(await players[1]!.verify()).toEqual({ valid: false })
    unblock()
    advance(PEER_RETRY_DELAY_MS)
    await runLobbyAlarm()
    expect(await sockets[1]!.untilClosed()).toEqual(CLOSE.SESSION_REVOKED)
  })

  it('happens to the previous session of a browser that registers again', async () => {
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    const next = await Player.register('新名字', players[1]!.cookie)
    expect(next.playerId).not.toBe(players[1]!.playerId)
    expect(await sockets[1]!.untilClosed()).toEqual(CLOSE.SESSION_REVOKED)
    expect(await players[1]!.verify()).toEqual({ valid: false })
    expect(await next.verify()).toMatchObject({ valid: true, nickname: '新名字', roomId: null })
    expect(await players[0]!.roomId()).toBe(roomId)
  })

  it('succeeds even if the end of the visit cannot be written down yet', async () => {
    captureErrors()
    const { players, sockets } = await openRoom(['甲', '乙'])
    const player = players[1]!
    const unblock = blockReports()
    const fault = await runInDurableObject(lobbyStub(), (_, { storage }) => {
      return failWrite(storage, statement => statement.includes('DELETE FROM memberships'))
    })
    expect((await player.logout()).status).toBe(204)
    expect(fault.hasFired).toBe(true)
    expect(await sockets[1]!.untilClosed()).toEqual(CLOSE.SESSION_REVOKED)
    expect(await visitOf(player)).toMatchObject({ state: 'releasing' })
    advance(PEER_RETRY_DELAY_MS)
    await runLobbyAlarm()
    expect(await visitOf(player)).toBeNull()
    unblock()
  })

  it('and signing in again fail or succeed together', async () => {
    captureErrors()
    const { players, sockets } = await openRoom(['甲', '乙'])
    const player = players[1]!
    const fault = await runInDurableObject(lobbyStub(), (_, { storage }) => {
      return failWrite(storage, statement => statement.includes('DELETE FROM tickets'))
    })
    const response = await post('register', { body: registration('新'), cookie: player.cookie })
    expect([fault.hasFired, response.status]).toEqual([true, 503])
    expect(await query('SELECT * FROM sessions')).toHaveLength(2)
    expect(await player.verify()).toMatchObject({ valid: true })
    expect(await sockets[1]!.request('toggle_ready', { ready: true })).toBe('ok')
  })
})

describe('sessions', () => {
  /** As if the last request to the lobby had been that much earlier. */
  const age = ({ playerId }: Player, ms: number) =>
    query('UPDATE sessions SET last_seen_at = last_seen_at - ? WHERE player_id = ?', ms, playerId)

  it('expire after a week without use', async () => {
    const player = await Player.register('甲')
    const lobby = await player.enterLobby()
    advance(SESSION_TTL_MS - 1)
    expect(await player.verify()).toMatchObject({ valid: true })
    advance(SESSION_TTL_MS)
    expect(await player.verify()).toEqual({ valid: false })
    expect((await player.requestTicket({ target: 'lobby' })).status).toBe(401)
    await runLobbyAlarm()
    expect(await lobby.untilClosed()).toEqual(CLOSE.SESSION_REVOKED)
    expect(await query('SELECT * FROM sessions')).toEqual([])
  })

  describe('that have expired but have not been swept yet', () => {
    async function expiredPlayer() {
      const player = await Player.register('甲')
      const lobby = await player.enterLobby()
      const ticket = await player.ticket()
      await age(player, SESSION_TTL_MS)
      return { player, lobby, ticket }
    }

    it.each([
      ['list_rooms', undefined],
      ['create_room', newRoom],
      ['join_room', { roomId: '111111' }]
    ] as const)('grant no %s to an open socket', async (action, data) => {
      const { player, lobby } = await expiredPlayer()
      expect(await lobby.request(action, data)).toBe('INVALID_SESSION')
      expect(await lobby.untilClosed()).toEqual(CLOSE.SESSION_REVOKED)
      expect(await player.verify()).toEqual({ valid: false })
      expect(await countRooms()).toBe(0)
    })

    it('grant no connection', async () => {
      const { ticket, lobby } = await expiredPlayer()
      const socket = await TestSocket.open()
      socket.authenticate(ticket)
      expect(await socket.untilClosed()).toEqual(CLOSE.UNAUTHORIZED)
      expect(lobby.closed).toBeNull()
    })

    it('can still be signed out', async () => {
      const { player, lobby } = await expiredPlayer()
      expect((await player.logout()).status).toBe(204)
      expect(await lobby.untilClosed()).toEqual(CLOSE.SESSION_REVOKED)
      expect(await query('SELECT * FROM sessions')).toEqual([])
    })
  })

  it('are kept alive by requests in the lobby', async () => {
    const player = await Player.register('甲')
    const lobby = await player.enterLobby()
    for (let day = 0; day < 10; day++) {
      advance(SESSION_TTL_MS / 7)
      expect(await lobby.request('list_rooms')).toBe('ok')
    }
    expect(await player.verify()).toMatchObject({ valid: true })
  })

  it('last as long as the player is in a room, and a week longer', async () => {
    const { players, sockets } = await openRoom(['甲', '乙'])
    await vi.waitFor(async () => {
      expect(await visitOf(players[0]!)).toMatchObject({ state: 'confirmed' })
    })
    await age(players[0]!, 2 * SESSION_TTL_MS)
    await runLobbyAlarm()
    expect(await sockets[0]!.request('leave_room')).toBe('ok')
    advance(SESSION_TTL_MS - 1)
    expect(await players[0]!.verify()).toMatchObject({ valid: true, roomId: null })
  })

  it('still grant everything to a player who has been in a room for weeks', async () => {
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    await age(players[0]!, 2 * SESSION_TTL_MS)
    const again = await players[0]!.enterRoom(roomId)
    expect(await sockets[0]!.untilClosed()).toEqual(CLOSE.SESSION_REPLACED)
    expect(again.authenticated).toMatchObject({ room: { role: 'host', resumed: true } })
  })
})

describe('tickets', () => {
  const refusal = [{ type: 'error_message', data: { code: 'INVALID_TICKET' } }]

  async function present(ticket: string, roomId?: string): Promise<TestSocket> {
    const socket = await TestSocket.open(roomId)
    socket.authenticate(ticket)
    expect(await socket.untilClosed()).toEqual(CLOSE.UNAUTHORIZED)
    return socket
  }

  it('work once', async () => {
    const { roomId, players, sockets } = await openRoom(['甲'])
    const toLobby = await players[0]!.ticket()
    const lobby = await TestSocket.open()
    lobby.authenticate(toLobby)
    await lobby.until('the room list', () => lobby.roomLists.length > 0)
    expect((await present(toLobby)).frames).toMatchObject(refusal)
    expect(lobby.closed).toBeNull()

    const toRoom = await players[0]!.ticket(roomId)
    const room = await TestSocket.open(roomId)
    room.authenticate(toRoom)
    await room.until('the snapshot', () => room.snapshots.length > 0)
    expect((await present(toRoom, roomId)).frames).toMatchObject(refusal)
    expect(room.closed).toBeNull()
    expect(sockets[0]!.closed).toEqual(CLOSE.SESSION_REPLACED)
  })

  it('work for half a minute', async () => {
    const { roomId, players } = await openRoom(['甲'])
    for (const target of [undefined, roomId]) {
      const ticket = await players[0]!.ticket(target)
      advance(TICKET_TTL_MS)
      expect((await present(ticket, target)).frames).toMatchObject(refusal)
    }
  })

  it.each([
    ['lobby', 'lobby'],
    ['room', 'room'],
    ['lobby', 'room'],
    ['room', 'lobby']
  ])('to the %s are void once the player has one to the %s', async (older, newer) => {
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    const player = players[1]!
    const [oldTarget, target] = [older, newer].map(name => (name === 'room' ? roomId : undefined))
    // The client gives up on the first connection, whose frame gets through after all.
    const delayed = await player.ticket(oldTarget)
    const socket = await (target ? player.enterRoom(target) : player.enterLobby())
    expect((await present(delayed, oldTarget)).frames).toMatchObject(refusal)
    expect(await socket.request(target ? 'claim_seat' : 'list_rooms')).toBe(
      target ? 'PERMISSION_DENIED' : 'ok'
    )
    expect(socket.closed).toBeNull()
    await settle([sockets[0]!])
    expect(sockets[0]!.state.opponent).toMatchObject({ id: player.playerId, isOffline: false })
  })

  it('leave those of other players alone', async () => {
    const [first, second] = [await Player.register('甲'), await Player.register('乙')]
    const ticket = await first.ticket()
    await second.enterLobby()
    const socket = await TestSocket.open()
    socket.authenticate(ticket)
    await socket.until('the room list', () => socket.roomLists.length > 0)
  })

  it('work at their destination only', async () => {
    const [first, second] = [await openRoom(['甲']), await openRoom(['乙'])]
    const player = first.players[0]!
    expect((await present(await player.ticket(first.roomId))).frames).toMatchObject(refusal)
    expect((await present(await player.ticket(), first.roomId)).frames).toMatchObject(refusal)
    const misdirected = await present(await player.ticket(first.roomId), second.roomId)
    expect(misdirected.frames).toMatchObject(refusal)
    expect(second.sockets[0]!.state.opponent).toBeNull()
  })

  it('to a room are for its members', async () => {
    const { roomId } = await openRoom(['甲'])
    const response = await (await Player.register('乙')).requestTicket({ target: 'room', roomId })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'NOT_ROOM_MEMBER' } })
  })

  it('end with the visit they were issued for', async () => {
    const { roomId, players } = await openRoom(['甲', '乙'])
    const [, player] = players
    const lobby = await player!.enterLobby()
    const ticket = await player!.ticket(roomId)
    expect(await lobby.request('leave_room')).toBe('ok')
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await lobby.request('join_room', { roomId })).toBe('ok')
    const socket = await TestSocket.open(roomId)
    socket.authenticate(ticket)
    expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(await player!.roomId()).toBe(roomId)
  })

  it('and session tokens are stored as digests only', async () => {
    const player = await Player.register('甲')
    const ticket = await player.ticket()
    const stored = JSON.stringify([
      await query('SELECT * FROM sessions'),
      await query('SELECT * FROM tickets')
    ])
    expect(stored).toContain(player.playerId)
    expect(stored).not.toContain(ticket)
    expect(stored).not.toContain(player.cookie.split('=')[1])
  })
})

describe('room reports', () => {
  /** Reports as the room would, but with full control over what and when. */
  async function reporter() {
    const { roomId, players } = await openRoom(['甲'])
    await vi.waitFor(async () => {
      expect(await visitOf(players[0]!)).toMatchObject({ state: 'confirmed' })
    })
    const { instanceId, membershipId } = (await visitOf(players[0]!))!
    const report = (sequence: number, changes: Partial<RoomReport> = {}) =>
      lobbyStub().reportRoom({
        roomId,
        instanceId,
        sequence,
        closed: false,
        summary: {
          name: '测试房间',
          status: 'waiting',
          playerCount: 1,
          spectatorCount: 0,
          creatorName: `报告${sequence}`
        },
        members: [membershipId],
        released: [],
        ...changes
      })
    const listed = async () => {
      const lobby = await (await Player.register('旁观者')).enterLobby()
      return lobby.roomLists[0]!.map(room => room.creatorName)
    }
    return { roomId, instanceId, membershipId, host: players[0]!, report, listed }
  }

  it('that are late change nothing at all', async () => {
    const { roomId, report, listed } = await reporter()
    const player = await Player.register('乙')
    await player.reserve(roomId)
    const { membershipId } = (await visitOf(player))!
    expect(await report(9)).toEqual({ accepted: true, evicted: [] })
    const late = { members: [membershipId], released: [membershipId] }
    expect(await report(8, late)).toEqual({ accepted: true, evicted: [] })
    expect(await report(8, { closed: true })).toMatchObject({ accepted: true })
    expect(await visitOf(player)).toMatchObject({ membershipId, state: 'reserved' })
    expect(await listed()).toEqual(['报告9'])
  })

  it('that are repeated are applied again', async () => {
    const { roomId, membershipId, report } = await reporter()
    const player = await Player.register('乙')
    expect(await report(9)).toEqual({ accepted: true, evicted: [] })
    await player.reserve(roomId)
    const visit = (await visitOf(player))!
    const members = [membershipId, visit.membershipId]
    expect(await report(9, { members })).toEqual({ accepted: true, evicted: [] })
    expect(await visitOf(player)).toMatchObject({ state: 'confirmed' })
    expect(await report(9, { members })).toEqual({ accepted: true, evicted: [] })
  })

  it('never create a membership', async () => {
    const { host, membershipId, report } = await reporter()
    const stranger = crypto.randomUUID()
    expect(await report(9, { members: [membershipId, stranger] })).toEqual({
      accepted: true,
      evicted: [stranger]
    })
    const rows = await query('SELECT player_id AS id FROM memberships')
    expect(rows).toEqual([{ id: host.playerId }])
  })

  it('do not bring back a visit that the lobby is ending', async () => {
    captureErrors()
    const { host, membershipId, report } = await reporter()
    const unblock = blockRooms()
    const lobby = await host.enterLobby()
    expect(await lobby.request('leave_room')).toBe('ROOM_UNAVAILABLE')
    expect(await report(9)).toEqual({ accepted: true, evicted: [membershipId] })
    expect(await visitOf(host)).toMatchObject({ state: 'releasing' })
    expect(await host.roomId()).toBeNull()
    unblock()
  })

  it('end the visits they name, even those the lobby thought to be on their way', async () => {
    const { roomId, report } = await reporter()
    const [arrived, travelling] = [await Player.register('乙'), await Player.register('丙')]
    await arrived.reserve(roomId)
    await travelling.reserve(roomId)
    const { membershipId } = (await visitOf(arrived))!
    await report(9, { released: [membershipId] })
    expect(await arrived.roomId()).toBeNull()
    expect(await travelling.roomId()).toBe(roomId)
  })

  it('end the visit of a confirmed member they no longer list', async () => {
    const { host, roomId, report } = await reporter()
    const player = await Player.register('乙')
    await player.reserve(roomId)
    const { membershipId } = (await visitOf(player))!
    await report(9, { members: [membershipId] })
    expect(await host.roomId()).toBeNull()
    expect(await player.roomId()).toBe(roomId)
  })

  it('delete the room together with its last membership', async () => {
    const { membershipId, report } = await reporter()
    await report(9, { members: [], released: [membershipId] })
    expect(await countRooms()).toBe(0)
    expect(await report(10)).toEqual({ accepted: false, evicted: [] })
  })

  it('that close a room free everyone who was still on the way there', async () => {
    const { roomId, host, report } = await reporter()
    const player = await Player.register('乙')
    await player.reserve(roomId)
    await report(9, { closed: true, members: [] })
    expect(await player.roomId()).toBeNull()
    expect(await host.roomId()).toBeNull()
    expect(await countRooms()).toBe(0)
  })

  it('from another room with the same code are turned down', async () => {
    const { host, roomId, instanceId, report } = await reporter()
    const foreign = { instanceId: instanceId + 1, closed: true }
    expect(await report(99, foreign)).toEqual({ accepted: false, evicted: [] })
    expect(await host.roomId()).toBe(roomId)
  })
})

describe('a room that has gone silent', () => {
  /** Lets time pass in a match. The lobby hears nothing of its moves. */
  async function playFor(table: Table, ms: number): Promise<void> {
    const pause = ROOM_IDLE_LIMIT_MS - 1
    const count = Math.floor(ms / pause)
    for (let index = 0; index < count; index++) {
      advance(pause)
      // Every other column, so that nobody gets five in a row.
      await playMoves(table, [[index % BOARD_SIZE, (2 * index) % BOARD_SIZE]])
    }
    advance(ms - count * pause)
  }

  it('looks after itself again once the lobby asks', async () => {
    const table = await openRoom(['甲', '乙'])
    const { roomId, players } = table
    await startMatch(table)
    await vi.waitFor(async () => {
      expect(await visitOf(players[1]!)).toMatchObject({ state: 'confirmed' })
    })
    await playFor(table, ROOM_CHECK_IN_INTERVAL_MS)
    await runInDurableObject(roomStub(roomId), (_, { storage }) => storage.deleteAlarm())
    await evictDurableObject(roomStub(roomId), { webSockets: 'close' })

    await runLobbyAlarm()
    expect(await players[0]!.roomId()).toBe(roomId)
    advance(DISCONNECT_GRACE_MS)
    expect(await runDurableObjectAlarm(roomStub(roomId))).toBe(true)
    expect(await countRooms()).toBe(0)
    expect(await players[0]!.roomId()).toBeNull()
  })

  it('is deleted if it no longer exists', async () => {
    const { roomId, players } = await openRoom(['甲'])
    await vi.waitFor(async () => {
      expect(await visitOf(players[0]!)).toMatchObject({ state: 'confirmed' })
    })
    await runInDurableObject(roomStub(roomId), (_, { storage }) => storage.deleteAll())
    await evictDurableObject(roomStub(roomId), { webSockets: 'close' })
    advance(ROOM_CHECK_IN_INTERVAL_MS)
    await runLobbyAlarm()
    expect(await countRooms()).toBe(0)
    expect(await players[0]!.roomId()).toBeNull()
  })

  it('is left alone while its creator may be about to arrive', async () => {
    const player = await Player.register('甲')
    const roomId = await player.createRoom()
    // The alarm got lost, and the creator is back only when the room has been silent for hours.
    advance(ROOM_CHECK_IN_INTERVAL_MS)
    const lobby = await player.enterLobby()
    expect(await lobby.request('join_room', { roomId })).toBe('ok')
    const checkIn = holdNextCheckIn()
    const alarm = runDurableObjectAlarm(lobbyStub())
    await checkIn.untilHeld()
    // As long as the room has not admitted the creator, it cannot confirm the visit by a report.
    const redemption = holdNextRedemption()
    const socket = await player.connect(roomId)
    await redemption.untilHeld()
    expect(await visitOf(player)).toMatchObject({ state: 'reserved' })
    checkIn.release()
    expect(await alarm).toBe(true)
    expect(await player.roomId()).toBe(roomId)
    redemption.release()
    await socket.until('the first snapshot', () => socket.snapshots.length > 0)
    expect(await socket.request('toggle_ready', { ready: true })).toBe('ok')
    await vi.waitFor(async () => {
      expect(await visitOf(player)).toMatchObject({ state: 'confirmed' })
    })
  })

  it('is left alone as long as it reports', async () => {
    const reports = watchReports()
    const untilReported = (status: string) =>
      vi.waitFor(() => expect(reports.mock.lastCall![0].summary.status).toBe(status))
    const table = await openRoom(['甲', '乙'])
    await startMatch(table)
    await untilReported('playing')
    await playFor(table, ROOM_CHECK_IN_INTERVAL_MS - 1)
    expect(await table.sockets[0]!.act('resign')).toBe('ok')
    await untilReported('waiting')
    advance(1)
    const unblock = blockRooms()
    const errors = captureErrors()
    await runLobbyAlarm()
    expect(errors).not.toHaveBeenCalled()
    unblock()
  })
})

describe('recovery', () => {
  it('restores a lost alarm with the first event', async () => {
    const player = await Player.register('甲')
    await player.createRoom()
    await runInDurableObject(lobbyStub(), (_, { storage }) => storage.deleteAlarm())
    await evictDurableObject(lobbyStub())
    expect(await player.roomId()).not.toBeNull()
    advance(RESERVATION_TTL_MS)
    await runLobbyAlarm()
    expect(await player.roomId()).toBeNull()
  })

  it('sets an alarm again that could not be set, also if it hibernated since', async () => {
    captureErrors()
    const player = await Player.register('甲')
    const fault = await runInDurableObject(lobbyStub(), (_, { storage }) => {
      return failWrite(storage, statement => statement === 'setAlarm')
    })
    await player.createRoom()
    expect(fault.hasFired).toBe(true)
    await evictDurableObject(lobbyStub())
    expect(await player.roomId()).not.toBeNull()
    const alarm = runInDurableObject(lobbyStub(), (_, { storage }) => storage.getAlarm())
    expect(await alarm).toBe(Date.now() + RESERVATION_TTL_MS)
  })

  it('does not take an alarm for set that was rolled back with its transaction', async () => {
    captureErrors()
    const { players } = await openRoom(['甲', '乙'])
    const lobby = await players[1]!.enterLobby()
    const fault = await runInDurableObject(lobbyStub(), (_, { storage }) => {
      return failWrite(storage, statement => statement.includes('INTO completed_requests'))
    })
    const requestId = newRequestId()
    expect(await lobby.request('leave_room', undefined, requestId)).toBe('INTERNAL_ERROR')
    expect(fault.hasFired).toBe(true)
    expect(await visitOf(players[1]!)).toMatchObject({ state: 'confirmed' })
    const unblock = blockRooms()
    expect(await lobby.request('leave_room', undefined, requestId)).toBe('ROOM_UNAVAILABLE')
    unblock()
    const alarm = runInDurableObject(lobbyStub(), (_, { storage }) => storage.getAlarm())
    expect(await alarm).toBe(Date.now() + PEER_RETRY_DELAY_MS)
  })

  it('keeps sessions, rooms and lobby sockets through hibernation', async () => {
    const { roomId } = await openRoom(['甲'])
    const player = await Player.register('乙')
    const lobby = await player.enterLobby()
    await lobby.until('the room', () => lobby.roomLists.at(-1)!.length === 1)
    await evictDurableObject(lobbyStub())
    expect(await lobby.request('join_room', { roomId })).toBe('ok')
    expect(await player.roomId()).toBe(roomId)
  })
})
