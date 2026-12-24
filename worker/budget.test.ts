// The free plan allows 100,000 written and 5,000,000 read rows a day. Index entries and alarms count
// as written rows as well. These tests hold the frequent actions to what they cost today.
import {
  HEARTBEAT_INTERVAL_MS,
  RESERVATION_TTL_MS,
  SOCKET_SILENCE_TIMEOUT_MS,
  WAITING_AUDIT_INTERVAL_MS
} from '@shared/gomoku/limits'
import { reset, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RoomDocument } from './games/gomoku/document'
import {
  advance,
  lobbyStub,
  openRoom,
  Player,
  playMoves,
  roomStub,
  settle,
  startMatch
} from './test/players'

beforeEach(() => reset())
afterEach(() => {
  vi.useRealTimers()
})

type Stub = ReturnType<typeof lobbyStub> | ReturnType<typeof roomStub>

/** Counts the rows an object touches from now on. Each function returns those since its last call. */
async function countRows(stub: Stub) {
  const cursors: { rowsRead: number; rowsWritten: number }[] = []
  let alarms = 0
  await runInDurableObject(stub, (_, { storage }) => {
    const { sql } = storage
    const exec = sql.exec.bind(sql)
    const setAlarm = storage.setAlarm.bind(storage)
    sql.exec = <T extends Record<string, SqlStorageValue>>(
      query: string,
      ...bindings: SqlStorageValue[]
    ) => {
      const cursor = exec<T>(query, ...bindings)
      cursors.push(cursor)
      return cursor
    }
    storage.setAlarm = (...args) => {
      alarms++
      return setAlarm(...args)
    }
  })
  const sinceLast = (total: () => number) => {
    let reported = 0
    return () => {
      const added = total() - reported
      reported += added
      return added
    }
  }
  return {
    read: sinceLast(() => cursors.reduce((sum, cursor) => sum + cursor.rowsRead, 0)),
    written: sinceLast(() => alarms + cursors.reduce((sum, cursor) => sum + cursor.rowsWritten, 0))
  }
}

/** For writes that follow a report, which nobody waits for. */
async function untilWritten(count: () => number, expected: number): Promise<void> {
  let total = 0
  await vi.waitFor(() => {
    total += count()
    expect(total).toBe(expected)
  })
}

it('charges one row for every request that succeeds in a match, and none for others', async () => {
  const table = await openRoom(['甲', '乙', '丙'])
  const [host, opponent, spectator] = table.sockets
  await startMatch(table)
  await vi.waitFor(async () => {
    expect(await table.players[0]!.rooms()).toMatchObject([{ status: 'playing' }])
  })
  const lobby = await countRows(lobbyStub())
  const room = await countRows(roomStub(table.roomId))
  await playMoves(table, [
    [7, 7],
    [8, 8],
    [7, 8],
    [8, 7]
  ])
  expect(room.written()).toBe(4)

  // It changes nothing, but sent again later it still must not.
  expect(await host!.request('toggle_ready', { ready: true })).toBe('ok')
  expect(room.written()).toBe(1)

  expect(await host!.request('send_chat', { text: '你好' })).toBe('ok')
  expect(await host!.place(7, 7)).toBe('PERMISSION_DENIED')
  expect(await opponent!.place(0, 0)).toBe('PERMISSION_DENIED')
  expect(await spectator!.act('resign')).toBe('PERMISSION_DENIED')
  await settle(table.sockets)
  expect(room.written()).toBe(0)
  expect(lobby.written()).toBe(0)
})

it('charges a player a handful of rows for a visit', async () => {
  await Player.register('甲')
  const lobby = await countRows(lobbyStub())
  const player = await Player.register('乙')
  // The session and its two indexes
  expect(lobby.written()).toBe(3)

  const { roomId, sockets } = await openRoom(['丙'])
  await vi.waitFor(async () => expect(await player.rooms()).toHaveLength(1))
  await vi.waitFor(() => expect(lobby.written()).toBe(0))
  const { ticket } = await player.reserve(roomId)
  // The membership, the request and the ticket. The alarm for the first member serves this one, too.
  expect(lobby.written()).toBe(3)
  const room = await countRows(roomStub(roomId))
  const visit = await player.enterRoom(roomId, ticket)
  await settle([...sockets, visit])
  // The end of the ticket, the longer reservation, its confirmation and the summary
  await untilWritten(lobby.written, 4)
  // The new member, and that the lobby knows
  await untilWritten(room.written, 2)
  expect(await visit.request('leave_room')).toBe('ok')
  expect(room.written()).toBe(2)
  // The membership and the summary
  expect(lobby.written()).toBe(2)
})

it('charges nothing for the list of rooms, however often somebody looks at it', async () => {
  await openRoom(['甲'])
  const player = await Player.register('乙')
  await vi.waitFor(async () => expect(await player.rooms()).toHaveLength(1))
  const { read, written } = await countRows(lobbyStub())
  for (let count = 0; count < 10; count++) await player.rooms()
  expect(written()).toBe(0)
  // One for the session each time
  expect(read()).toBe(10)
})

// Every open page of a room does this every two to three minutes, see CONNECTION_RENEWAL_MS.
it('charges three rows for renewing the connection to a room', async () => {
  const table = await openRoom(['甲', '乙'])
  await startMatch(table)
  const [host, opponent] = table.sockets
  const lobby = await countRows(lobbyStub())
  const room = await countRows(roomStub(table.roomId))
  const renewed = await table.players[0]!.enterRoom(table.roomId)
  await host!.untilClosed()
  await settle([renewed, opponent!])
  // The ticket comes and goes.
  await untilWritten(lobby.written, 2)
  await untilWritten(room.written, 1)
})

// The README derives from this what a room costs in a day without any action. That is why the times
// are plain numbers here.
it('charges one row for an audit that finds everybody in place', async () => {
  vi.setSystemTime(Date.now())
  const table = await openRoom(['甲', '乙'])
  const stub = roomStub(table.roomId)
  const lobby = await countRows(lobbyStub())
  const room = await countRows(stub)
  /** A sign of life from both. Like a heartbeat, chat writes nothing. */
  const showLife = async () => {
    for (const socket of table.sockets) {
      expect(await socket.request('send_chat', { text: '在' })).toBe('ok')
    }
  }
  /** Runs the audit that is due, and returns the seconds until the next one. */
  const audit = async () => {
    // A report to the lobby that is still under way would be counted as well.
    await vi.waitFor(async () => {
      const report = await runInDurableObject(stub, (_, { storage }) => {
        const query = "SELECT document ->> 'report' AS report FROM room"
        return storage.sql.exec<{ report: string }>(query).one().report
      })
      const { sequence, acknowledged } = JSON.parse(report) as RoomDocument['report']
      expect(acknowledged).toBe(sequence)
    })
    room.written()
    lobby.written()
    expect(await runDurableObjectAlarm(stub)).toBe(true)
    expect([room.written(), lobby.written()]).toEqual([1, 0])
    const next = await runInDurableObject(stub, (_, { storage }) => storage.getAlarm())
    return (next! - Date.now()) / 1_000
  }

  advance(WAITING_AUDIT_INTERVAL_MS)
  await showLife()
  expect(await audit()).toBe(300)

  await startMatch(table)
  advance(SOCKET_SILENCE_TIMEOUT_MS)
  await showLife()
  expect(await audit()).toBe(150)
  // Somebody who is there is silent for the time between two heartbeats at most.
  advance(SOCKET_SILENCE_TIMEOUT_MS - HEARTBEAT_INTERVAL_MS)
  await showLife()
  advance(HEARTBEAT_INTERVAL_MS)
  expect(await audit()).toBe(125)
  expect(table.sockets[0]!.state).toMatchObject({
    status: 'playing',
    opponent: { isOffline: false }
  })
})

it('reads no more sessions in an alarm when there are more of them', async () => {
  vi.setSystemTime(Date.now())
  const { roomId } = await openRoom(['甲'])
  const player = await Player.register('乙')
  const readByAlarm = async (sessions: number) => {
    await runInDurableObject(lobbyStub(), (_, { storage }) => {
      const query = `INSERT INTO sessions (token_hash, player_id, nickname, last_seen_at)
                     VALUES (?1, ?1, '', ?2)`
      for (let index = 0; index < sessions; index++) {
        storage.sql.exec(query, crypto.randomUUID(), Date.now())
      }
    })
    // Every join is followed by an alarm.
    await player.reserve(roomId)
    advance(RESERVATION_TTL_MS)
    const { read } = await countRows(lobbyStub())
    expect(await runDurableObjectAlarm(lobbyStub())).toBe(true)
    return read()
  }
  const few = await readByAlarm(10)
  expect(few).toBeLessThan(40)
  expect(await readByAlarm(2_000)).toBe(few)
})
