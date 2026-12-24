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
import { CLOSE, DEFAULT_ROOM_CONFIG, type EnterResponse } from '@shared/gomoku/protocol'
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
  errorCode,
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
import { LobbyStore } from './store'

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

describe('the list of rooms', () => {
  it('shows a room from the arrival of its creator until everybody has left', async () => {
    const watcher = await Player.register('旁观者')
    const host = await Player.register('甲')
    const { roomId, ticket } = await host.reserveNew()
    expect(await watcher.rooms()).toEqual([])

    const room = await host.enterRoom(roomId, ticket)
    const listed = {
      id: roomId,
      name: '测试房间',
      status: 'waiting',
      playerCount: 1,
      maxPlayers: 2,
      spectatorCount: 0,
      maxSpectators: 256,
      creatorName: '甲'
    }
    await vi.waitFor(async () => expect(await watcher.rooms()).toEqual([listed]))
    await evictDurableObject(lobbyStub())
    expect(await watcher.rooms()).toEqual([listed])
    expect(await room.request('leave_room')).toBe('ok')
    await vi.waitFor(async () => expect(await watcher.rooms()).toEqual([]))
  })

  it('shows whether a match is on', async () => {
    const table = await openRoom(['甲', '乙'])
    const [player] = table.players
    const untilListed = (status: string) =>
      vi.waitFor(async () => expect(await player!.rooms()).toMatchObject([{ status }]))
    await untilListed('waiting')
    await startMatch(table)
    await untilListed('playing')
    expect(await table.sockets[0]!.act('resign')).toBe('ok')
    await untilListed('waiting')
  })
})

describe('belonging to a room', () => {
  it('is possible for one room at a time', async () => {
    const { roomId } = await openRoom(['甲'])
    const player = await Player.register('乙')
    const own = await player.createRoom()
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await player.enter(newRoom)).toBe('ALREADY_IN_ROOM')
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await player.enter({ roomId })).toBe('ALREADY_IN_ROOM')
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await player.enter({ roomId: own })).toMatchObject({ roomId: own })
    expect(await player.roomId()).toBe(own)
  })

  it('cannot be had twice by asking for two rooms at once', async () => {
    captureErrors()
    const [first, second] = [await openRoom(['甲']), await openRoom(['乙'])]
    const third = await openRoom(['丙', '丁'])
    const player = third.players[1]!
    const unblock = blockRooms()
    expect(await player.leave()).toBe('ROOM_UNAVAILABLE')
    unblock()

    // The first request waits for the previous room, and the second one gets ahead of it.
    const release = holdNextRelease()
    advance(ROOM_ACTION_INTERVAL_MS)
    const waiting = player.enter({ roomId: first.roomId })
    await release.untilHeld()
    await vi.waitFor(async () => expect(await visitOf(player)).toBeNull())
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await player.enter({ roomId: second.roomId })).toMatchObject({ roomId: second.roomId })
    const visit = await visitOf(player)
    release.release()
    expect(await waiting).toBe('ALREADY_IN_ROOM')
    expect(await visitOf(player)).toEqual(visit)
    expect(await player.roomId()).toBe(second.roomId)
  })

  it('is spaced by the action as well as by the request', async () => {
    const player = await Player.register('甲')
    const requestId = newRequestId()
    expect(await player.enter({ roomId: '111111' }, requestId)).toBe('ROOM_NOT_FOUND')
    expect(await player.enter({ roomId: '111111' }, requestId)).toBe('ROOM_NOT_FOUND')
    expect(await player.enter(newRoom, requestId)).toBe('RATE_LIMITED')
    expect(await countRooms()).toBe(0)
  })

  it('takes a room that exists and that its creator has reached', async () => {
    const unlisted = await (await Player.register('甲')).createRoom()
    const player = await Player.register('乙')
    expect(await player.enter({ roomId: unlisted })).toBe('ROOM_NOT_FOUND')
    advance(ROOM_ACTION_INTERVAL_MS)
    const other = unlisted === '111111' ? '222222' : '111111'
    expect(await player.enter({ roomId: other })).toBe('ROOM_NOT_FOUND')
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
    const last = [await Player.register('乙'), await Player.register('丙')]
    const answers = await Promise.all(last.map(player => player.enter({ roomId })))
    expect(answers).toContain('ROOM_CAPACITY_REACHED')
    expect(answers).toContainEqual(expect.objectContaining({ roomId }))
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
    expect(await (await Player.register('乙')).enter(newRoom)).toBe('ROOM_LIMIT_REACHED')
  })

  it('comes with the ticket to the room', async () => {
    const { roomId } = await openRoom(['甲'])
    const player = await Player.register('乙')
    const { ticket } = await player.reserve(roomId)
    const socket = await player.enterRoom(roomId, ticket)
    expect(socket.state.self).toMatchObject({ playerId: player.playerId, role: 'opponent' })
  })

  it('is granted once when the reply got lost, with a new ticket', async () => {
    const player = await Player.register('甲')
    const requestId = newRequestId()
    const lost = (await player.enter(newRoom, requestId)) as EnterResponse
    await evictDurableObject(lobbyStub())

    const { roomId, ticket } = (await player.enter(newRoom, requestId)) as EnterResponse
    expect(roomId).toBe(lost.roomId)
    expect(await player.roomId()).toBe(roomId)
    expect(await countRooms()).toBe(1)
    const late = await player.connect(roomId, lost.ticket)
    expect(await late.untilClosed()).toEqual(CLOSE.UNAUTHORIZED)
    expect((await player.enterRoom(roomId, ticket)).state.self.role).toBe('host')
  })

  it('does not begin again when the request comes after the end of the visit', async () => {
    const player = await Player.register('甲')
    const requestId = newRequestId()
    expect(await player.enter(newRoom, requestId)).toMatchObject({ roomId: expect.any(String) })
    expect(await player.leave()).toBe('ok')
    expect(await player.enter(newRoom, requestId)).toBe('NOT_ROOM_MEMBER')
    expect(await player.roomId()).toBeNull()
    expect(await countRooms()).toBe(0)
  })

  it('changes only for the player who is named, not for another one of the browser', async () => {
    const { roomId, players } = await openRoom(['甲', '乙'])
    const other = await Player.register('丙')
    // The tab with the first two shares its cookie with a tab in which somebody else has signed in.
    const stale = (route: string, frame: object) => {
      const body = { playerId: players[1]!.playerId, requestId: newRequestId(), ...frame }
      return post(route, { body, cookie: other.cookie })
    }
    const answers = [
      await stale('enter', { action: 'create_room', data: newRoom }),
      await stale('enter', { action: 'join_room', data: { roomId } }),
      await stale('leave', { action: 'leave_room' })
    ]
    for (const answer of answers) {
      expect([answer.status, await errorCode(answer)]).toEqual([401, 'INVALID_SESSION'])
    }
    expect(await players[1]!.roomId()).toBe(roomId)
    expect(await other.roomId()).toBeNull()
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
    const requestId = newRequestId()
    expect(await player.leave(requestId)).toBe('ok')
    expect(await player.roomId()).toBeNull()
    expect(await countRooms()).toBe(0)
    expect(await player.leave(requestId)).toBe('ok')
    expect(await player.leave()).toBe('NOT_ROOM_MEMBER')
  })

  it('takes the player out of the room as well', async () => {
    const { players, sockets } = await openRoom(['甲', '乙'])
    expect(await players[1]!.leave()).toBe('ok')
    expect(await sockets[1]!.untilClosed()).toEqual(CLOSE.LEFT_ROOM)
    await sockets[0]!.untilState('an open seat', state => state.opponent === null)
  })

  it('does not end a later visit when the request comes again', async () => {
    const { roomId, players } = await openRoom(['甲', '乙'])
    const player = players[1]!
    const release = holdNextRelease()
    const requestId = newRequestId()
    const first = player.leave(requestId)
    await release.untilHeld()
    // The room reports the departure before its answer to the lobby arrives.
    await vi.waitFor(async () => expect(await visitOf(player)).toBeNull())

    advance(ROOM_ACTION_INTERVAL_MS)
    const socket = await player.join(roomId)
    expect(await player.leave(requestId)).toBe('ok')
    release.release()
    expect(await first).toBe('ok')
    expect(await player.roomId()).toBe(roomId)
    expect(await socket.request('toggle_ready', { ready: true })).toBe('ok')
  })

  it('holds the player back until the room can be told', async () => {
    captureErrors()
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    const player = players[1]!
    const unblock = blockRooms()
    expect(await player.leave()).toBe('ROOM_UNAVAILABLE')
    expect(await player.roomId()).toBeNull()
    expect((await player.requestTicket({ target: 'room', roomId })).status).toBe(409)
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await player.enter(newRoom)).toBe('ROOM_UNAVAILABLE')
    expect(sockets[1]!.closed).toBeNull()

    unblock()
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await player.enter(newRoom)).toMatchObject({ roomId: expect.any(String) })
    expect(await sockets[1]!.untilClosed()).toEqual(CLOSE.LEFT_ROOM)
  })

  it('is finished by the alarm if need be', async () => {
    captureErrors()
    const { players, sockets } = await openRoom(['甲', '乙'])
    const unblock = blockRooms()
    expect(await players[1]!.leave()).toBe('ROOM_UNAVAILABLE')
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
    const ticket = await host!.ticket(table.roomId)
    await startMatch(table)
    expect((await host!.logout()).status).toBe(204)
    expect(await table.sockets[0]!.untilClosed()).toEqual(CLOSE.SESSION_REVOKED)
    expect(await host!.verify()).toEqual({ valid: false })
    expect((await host!.requestRooms()).status).toBe(401)
    await table.sockets[1]!.untilState('the host seat', state => state.self.role === 'host')
    expect(table.sockets[1]!.state).toMatchObject({ status: 'waiting', winner: '' })
    expect(await opponent!.roomId()).toBe(table.roomId)

    const late = await host!.connect(table.roomId, ticket)
    expect(await late.untilClosed()).toEqual(CLOSE.UNAUTHORIZED)
    for (const name of ['sessions', 'tickets', 'completed_requests', 'memberships']) {
      expect(await query(`SELECT * FROM ${name} WHERE player_id = ?`, host!.playerId)).toEqual([])
    }
  })

  it.each(['leaving', 'creating', 'joining'] as const)(
    'leaves nothing behind when %s was still waiting for the room',
    async activity => {
      captureErrors()
      const { roomId, players } = await openRoom(['甲', '乙'])
      const player = players[1]!
      if (activity !== 'leaving') {
        const unblock = blockRooms()
        expect(await player.leave()).toBe('ROOM_UNAVAILABLE')
        unblock()
        advance(ROOM_ACTION_INTERVAL_MS)
      }
      const release = holdNextRelease()
      const waiting = {
        leaving: () => player.leave(),
        creating: () => player.enter(newRoom),
        joining: () => player.enter({ roomId })
      }[activity]()
      await release.untilHeld()
      expect((await player.logout()).status).toBe(204)
      release.release()
      expect(await waiting).toBe(activity === 'leaving' ? 'ok' : 'INVALID_SESSION')
      for (const name of ['sessions', 'tickets', 'completed_requests', 'memberships']) {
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
    advance(SESSION_TTL_MS - 1)
    expect(await player.verify()).toMatchObject({ valid: true })
    advance(SESSION_TTL_MS)
    // Whether or not the alarm has swept it already
    for (const count of [1, 0]) {
      expect(await player.verify()).toEqual({ valid: false })
      expect((await player.requestTicket({ target: 'lobby' })).status).toBe(401)
      expect((await player.requestRooms()).status).toBe(401)
      expect(await player.enter(newRoom)).toBe('INVALID_SESSION')
      expect(await player.leave()).toBe('INVALID_SESSION')
      expect(await query('SELECT * FROM sessions')).toHaveLength(count)
      await runDurableObjectAlarm(lobbyStub())
    }
    expect(await countRooms()).toBe(0)
  })

  it('can still be signed out when they have expired', async () => {
    const player = await Player.register('甲')
    advance(SESSION_TTL_MS)
    expect((await player.logout()).status).toBe(204)
    expect(await query('SELECT * FROM sessions')).toEqual([])
  })

  it('are kept alive by looking at the list of rooms', async () => {
    const player = await Player.register('甲')
    for (let day = 0; day < 10; day++) {
      advance(SESSION_TTL_MS / 7)
      expect(await player.rooms()).toEqual([])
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
    const player = players[1]!
    const ticketOfThatVisit = await player.ticket(roomId)
    // A new ticket voids the others of the player, so the visits must not ask for one.
    const keepTicket = vi.spyOn(LobbyStore.prototype, 'addTicket').mockImplementation(() => {})
    expect(await player.leave()).toBe('ok')
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await player.enter({ roomId })).toMatchObject({ roomId })
    keepTicket.mockRestore()
    const socket = await player.connect(roomId, ticketOfThatVisit)
    expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(await player.roomId()).toBe(roomId)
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
    const listed = async () => (await players[0]!.rooms()).map(room => room.creatorName)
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
    const { roomId, membershipId, host, report } = await reporter()
    const player = await Player.register('乙')
    expect(await report(9)).toEqual({ accepted: true, evicted: [] })
    await player.reserve(roomId)
    const visit = (await visitOf(player))!
    const members = [membershipId, visit.membershipId]
    expect(await report(9, { members })).toEqual({ accepted: true, evicted: [] })
    expect(await visitOf(player)).toMatchObject({ state: 'confirmed' })

    const watcher = await host.enterLobby()
    expect(await report(9, { members })).toEqual({ accepted: true, evicted: [] })
    expect(await watcher.request('list_rooms')).toBe('ok')
    // The first list, and the one that was asked for
    expect(watcher.roomLists).toHaveLength(2)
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
    expect(await host.leave()).toBe('ROOM_UNAVAILABLE')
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
    expect(await player.enter({ roomId })).toMatchObject({ roomId })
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
    const fault = await runInDurableObject(lobbyStub(), (_, { storage }) => {
      return failWrite(storage, statement => statement.includes('INTO completed_requests'))
    })
    const requestId = newRequestId()
    expect(await players[1]!.leave(requestId)).toBe('INTERNAL_ERROR')
    expect(fault.hasFired).toBe(true)
    expect(await visitOf(players[1]!)).toMatchObject({ state: 'confirmed' })
    const unblock = blockRooms()
    expect(await players[1]!.leave(requestId)).toBe('ROOM_UNAVAILABLE')
    unblock()
    const alarm = runInDurableObject(lobbyStub(), (_, { storage }) => storage.getAlarm())
    expect(await alarm).toBe(Date.now() + PEER_RETRY_DELAY_MS)
  })
})

// Until nobody has such a page open any more. The rest of what they do is the same as above.
describe('pages of earlier releases, which have a socket in the lobby', () => {
  it('get the list, and hear of every change except the moves of a match', async () => {
    const watcher = await (await Player.register('旁观者')).enterLobby()
    expect(watcher.roomLists).toEqual([[]])
    const table = await openRoom(['甲', '乙'])
    const untilListed = (status: string, playerCount: number) =>
      watcher.until(`a room that is ${status}`, () => {
        const [room] = watcher.roomLists.at(-1)!
        return room?.status === status && room.playerCount === playerCount
      })
    await untilListed('waiting', 2)
    await startMatch(table)
    await untilListed('playing', 2)
    const seen = watcher.frames.length
    await playMoves(table, [
      [7, 7],
      [8, 8]
    ])
    expect(await table.sockets[0]!.act('resign')).toBe('ok')
    await untilListed('waiting', 2)
    expect(watcher.frames).toHaveLength(seen + 1)
    expect(await watcher.request('list_rooms')).toBe('ok')
    expect(watcher.roomLists.at(-1)).toEqual(await table.players[0]!.rooms())
  })

  it('create, join and leave rooms, each request once', async () => {
    const { roomId } = await openRoom(['甲'])
    const player = await Player.register('乙')
    const lobby = await player.enterLobby()
    await lobby.until('the room', () => lobby.roomLists.at(-1)!.length === 1)
    await evictDurableObject(lobbyStub())
    expect(await lobby.request('join_room', { roomId: '12' })).toBe('INVALID_PAYLOAD')
    expect(await lobby.request('create_room', { ...newRoom, name: '  ' })).toBe(
      'INVALID_ROOM_CONFIG'
    )
    expect(await lobby.request('join_room', { roomId })).toBe('ok')
    expect(await player.roomId()).toBe(roomId)
    expect(await lobby.request('create_room', newRoom)).toBe('RATE_LIMITED')
    expect(await lobby.request('leave_room')).toBe('ok')

    advance(ROOM_ACTION_INTERVAL_MS)
    const requestId = newRequestId()
    expect(await lobby.request('create_room', newRoom, requestId)).toBe('ok')
    await evictDurableObject(lobbyStub(), { webSockets: 'close' })
    const again = await player.enterLobby()
    expect(await again.request('create_room', newRoom, requestId)).toBe('ok')
    expect(again.outcomes(requestId)[0]).toMatchObject({ data: { roomId: await player.roomId() } })
    expect(await countRooms()).toBe(2)
  })

  it('are told that a newer page has taken over, although that one has no socket', async () => {
    const player = await Player.register('甲')
    const lobby = await player.enterLobby()
    const other = await (await Player.register('乙')).enterLobby()
    await player.rooms()
    expect(await lobby.untilClosed()).toEqual(CLOSE.SESSION_REPLACED)
    expect(await other.request('list_rooms')).toBe('ok')
  })

  it('get no room if another page has taken over while the request had to wait', async () => {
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

  it.each([
    ['list_rooms', undefined],
    ['create_room', newRoom],
    ['join_room', { roomId: '111111' }]
  ] as const)('are told by the answer to %s that the session has expired', async (action, data) => {
    const player = await Player.register('甲')
    const lobby = await player.enterLobby()
    advance(SESSION_TTL_MS)
    expect(await lobby.request(action, data)).toBe('INVALID_SESSION')
    expect(await lobby.untilClosed()).toEqual(CLOSE.SESSION_REVOKED)
    expect(await countRooms()).toBe(0)
  })

  it.each([
    ['is signed out', (player: Player) => player.logout()],
    [
      'is swept',
      () => {
        advance(SESSION_TTL_MS)
        return runLobbyAlarm()
      }
    ]
  ])('lose their socket when the session %s', async (_, end) => {
    const player = await Player.register('甲')
    const lobby = await player.enterLobby()
    await end(player)
    expect(await lobby.untilClosed()).toEqual(CLOSE.SESSION_REVOKED)
  })
})
