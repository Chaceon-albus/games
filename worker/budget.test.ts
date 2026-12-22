// The free plan allows 100,000 written rows a day, and index entries and alarms count as well. These
// tests hold the frequent actions to what they cost today.
import { reset, runInDurableObject } from 'cloudflare:test'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  lobbyStub,
  openRoom,
  Player,
  playMoves,
  roomStub,
  settle,
  startMatch
} from './test/players'

beforeEach(() => reset())

/** Counts the rows an object writes from now on. The result returns those since its last call. */
async function countWrites(stub: ReturnType<typeof lobbyStub> | ReturnType<typeof roomStub>) {
  const cursors: { rowsWritten: number }[] = []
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
  let reported = 0
  return () => {
    const total = alarms + cursors.reduce((sum, cursor) => sum + cursor.rowsWritten, 0)
    const added = total - reported
    reported = total
    return added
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

it('charges one row for a move, and none for what changes nothing', async () => {
  const table = await openRoom(['甲', '乙', '丙'])
  const [host, opponent, spectator] = table.sockets
  await startMatch(table)
  const watcher = await (await Player.register('旁观者')).enterLobby()
  await watcher.until('the match', () => watcher.roomLists.at(-1)?.[0]?.status === 'playing')
  const [lobbyWrites, roomWrites] = [
    await countWrites(lobbyStub()),
    await countWrites(roomStub(table.roomId))
  ]
  await playMoves(table, [
    [7, 7],
    [8, 8],
    [7, 8],
    [8, 7]
  ])
  expect(roomWrites()).toBe(4)

  expect(await host!.request('toggle_ready', { ready: true })).toBe('ok')
  expect(await host!.request('send_chat', { text: '你好' })).toBe('ok')
  expect(await host!.place(7, 7)).toBe('PERMISSION_DENIED')
  expect(await opponent!.place(0, 0)).toBe('PERMISSION_DENIED')
  expect(await spectator!.act('resign')).toBe('PERMISSION_DENIED')
  await settle(table.sockets)
  expect(roomWrites()).toBe(0)
  expect(lobbyWrites()).toBe(0)
})

it('charges a player a handful of rows for a visit', async () => {
  await Player.register('甲')
  const lobbyWrites = await countWrites(lobbyStub())
  const player = await Player.register('乙')
  // The session and its index
  expect(lobbyWrites()).toBe(2)
  const lobby = await player.enterLobby()
  // The ticket comes and goes.
  expect(lobbyWrites()).toBe(2)
  lobby.close()

  const { roomId, sockets } = await openRoom(['丙'])
  await player.reserve(roomId)
  const roomWrites = await countWrites(roomStub(roomId))
  await vi.waitFor(() => expect(lobbyWrites()).toBe(0))
  const visit = await player.enterRoom(roomId)
  await settle([...sockets, visit])
  // The ticket, the longer reservation, its confirmation and the summary
  await untilWritten(lobbyWrites, 5)
  // The new member, and that the lobby knows
  await untilWritten(roomWrites, 2)
  expect(await visit.request('leave_room')).toBe('ok')
  expect(roomWrites()).toBe(2)
  // The membership and the summary
  expect(lobbyWrites()).toBe(2)
})
