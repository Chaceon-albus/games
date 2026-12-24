import {
  CHAT_PACE,
  COMPLETED_REQUESTS_KEPT,
  DISCONNECT_GRACE_MS,
  PEER_RETRY_DELAY_MS,
  READY_PACE,
  RESERVATION_TTL_MS,
  RETRACT_COOLDOWN_MS,
  ROOM_ACTION_INTERVAL_MS,
  ROOM_IDLE_LIMIT_MS,
  SLOW_CHAT_PACE,
  SOCKET_SILENCE_TIMEOUT_MS,
  WAITING_AUDIT_INTERVAL_MS
} from '@shared/gomoku/limits'
import { CLOSE } from '@shared/gomoku/protocol'
import {
  abortAllDurableObjects,
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject
} from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  blockReports,
  captureErrors,
  failWrite,
  forceRoomCode,
  holdNextRedemption,
  holdNextReport,
  keepHeartbeats,
  loseNextReportAnswer,
  watchReports
} from '../../test/faults'
import {
  advance,
  BLACK_WINS,
  lobbyStub,
  newRequestId,
  openRoom,
  Player,
  playMoves,
  roomStub,
  settle,
  startMatch,
  TestSocket
} from '../../test/players'
import type { RoomDocument } from './document'

beforeEach(async () => {
  await reset()
  vi.setSystemTime(Date.now())
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const untilOffline = (socket: TestSocket, seat: 'host' | 'opponent') =>
  socket.untilState(`the ${seat} offline`, state => state[seat]?.isOffline === true)

async function runRoomAlarm(roomId: string): Promise<void> {
  expect(await runDurableObjectAlarm(roomStub(roomId))).toBe(true)
}

const hasStorage = (roomId: string) =>
  runInDurableObject(roomStub(roomId), async (_, { storage }) => {
    const tables = storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'room'").toArray()
    return tables.length > 0 || (await storage.getAlarm()) !== null
  })

/** Waits for the report that lists this many members. */
const reportOf = (reports: ReturnType<typeof watchReports>, memberCount: number) =>
  vi.waitFor(() => {
    const report = reports.mock.lastCall?.[0]
    expect(report?.members).toHaveLength(memberCount)
    return report!
  })

/** The identity of a visit, which no client ever sees. */
const visitOf = ({ playerId }: Player) =>
  runInDurableObject(lobbyStub(), (_, { storage }) => {
    const query = 'SELECT membership_id AS id FROM memberships WHERE player_id = ?'
    return storage.sql.exec<{ id: string }>(query, playerId).one().id
  })

const alarmTime = (roomId: string) =>
  runInDurableObject(roomStub(roomId), (_, { storage }) => storage.getAlarm())

/** What an object keeps with a socket. A test only passes it on. */
interface Attachment {
  connection: { playerId: string }
}

/**
 * Delivers a frame, an error and a close from a socket that looks to the room as it did when its
 * attachment was read. Returns what the room sends to it.
 */
async function deliverLate(roomId: string, attachment: Attachment, frame: object) {
  const sent: unknown[] = []
  const message = JSON.stringify({ requestId: newRequestId(), ...frame })
  for (const event of ['message', 'error', 'close'] as const) {
    let current: unknown = attachment
    const ws = {
      readyState: WebSocket.OPEN,
      deserializeAttachment: () => current,
      serializeAttachment: (next: unknown) => (current = next),
      send: (data: unknown) => sent.push(data),
      close: () => {}
    } as unknown as WebSocket
    await runInDurableObject(roomStub(roomId), async room => {
      if (event === 'message') await room.webSocketMessage(ws, message)
      else if (event === 'error') room.webSocketError(ws)
      else room.webSocketClose(ws)
    })
  }
  return sent
}

/** Lets the first writes of the room fail that save a document for which `matches` holds. */
const failSave = (roomId: string, matches: (document: RoomDocument) => boolean, times = 1) =>
  runInDurableObject(roomStub(roomId), (_, { storage }) => {
    const isMatch = (statement: string, [document]: readonly unknown[]) =>
      statement.includes('INTO room ') && matches(JSON.parse(document as string))
    return failWrite(storage, isMatch, times)
  })

const storedDocument = (roomId: string) =>
  runInDurableObject(roomStub(roomId), (_, { storage }) => {
    return storage.sql.exec<{ document: string }>('SELECT document FROM room').one().document
  })

describe('a match', () => {
  it('is played to the end and followed by a rematch with swapped colours', async () => {
    const table = await openRoom(['甲', '乙', '丙'])
    const [host, opponent, spectator] = table.sockets
    await startMatch(table)
    const [{ playerId: hostId }, { playerId: opponentId }] = table.players as [Player, Player]
    expect(spectator!.state).toMatchObject({
      status: 'playing',
      turn: 'black',
      hostColor: 'black',
      matchPlayers: { black: { id: hostId, name: '甲' }, white: { id: opponentId, name: '乙' } }
    })

    await playMoves(table, BLACK_WINS)
    expect(spectator!.state).toMatchObject({ status: 'waiting', winner: 'black' })
    expect(spectator!.state.history).toHaveLength(9)
    expect(spectator!.state.winningLine).toHaveLength(5)
    expect(host!.state.host?.isReady).toBe(false)

    const { matchId } = host!.state
    await startMatch(table)
    expect(opponent!.state).toMatchObject({ opponentColor: 'black', consecutiveGames: 2 })
    expect(opponent!.state.matchId).not.toBe(matchId)
    expect(spectator!.systemTexts).toEqual([
      '【丙】加入了房间。',
      '【甲】已准备',
      '【乙】已准备',
      '双方准备完毕，对局正式开始！',
      '【甲】执黑（先手），【乙】执白（后手）。',
      '对局结束！【甲】达成五子相连，获得胜利！🎉',
      '【甲】已准备',
      '【乙】已准备',
      '双方准备完毕，对局正式开始！',
      '【乙】执黑（先手），【甲】执白（后手）。'
    ])
  })

  it('ends with a resignation', async () => {
    const table = await openRoom(['甲', '乙'])
    await startMatch(table)
    expect(await table.sockets[1]!.act('resign')).toBe('ok')
    await settle(table.sockets)
    expect(table.sockets[0]!.state).toMatchObject({ winner: 'black', winningLine: [] })
  })

  it('lets a player take back a stone if the other agrees', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host, opponent] = table.sockets
    await startMatch(table)
    await playMoves(table, [[7, 7]])
    expect(await host!.act('request_retract')).toBe('ok')
    await settle(table.sockets)
    expect(host!.state).toMatchObject({ retractPending: true, retractRequestedBySelf: true })
    expect(opponent!.state).toMatchObject({
      retractPending: true,
      retractRequestedBySelf: false,
      retractRequesterName: '甲'
    })
    expect(await host!.act('retract_respond', { agree: true })).toBe('PERMISSION_DENIED')
    expect(await opponent!.act('retract_respond', { agree: true })).toBe('ok')
    await settle(table.sockets)
    expect(host!.state).toMatchObject({ history: [], turn: 'black', retractPending: false })

    await playMoves(table, [[7, 7]])
    expect(await host!.act('request_retract')).toBe('PERMISSION_DENIED')
    advance(RETRACT_COOLDOWN_MS)
    expect(await host!.act('request_retract')).toBe('ok')
  })
})

describe('snapshots', () => {
  it('tell each viewer who they are, even among equal nicknames', async () => {
    const { players, sockets } = await openRoom(['同名', '同名', '同名'])
    const roles = sockets.map(socket => socket.state.self)
    expect(roles).toEqual([
      { playerId: players[0]!.playerId, role: 'host', color: 'black' },
      { playerId: players[1]!.playerId, role: 'opponent', color: 'white' },
      { playerId: players[2]!.playerId, role: 'spectator' }
    ])
  })

  it('contain nothing that is private', async () => {
    const reports = watchReports()
    const table = await openRoom(['甲', '乙', '丙'])
    const { players, sockets } = table
    const { members } = await reportOf(reports, 3)
    await startMatch(table)
    await playMoves(table, [[7, 7]])
    expect(await sockets[0]!.act('request_retract')).toBe('ok')
    expect(await sockets[1]!.request('send_chat', { text: '你好' })).toBe('ok')
    await settle(sockets)

    const frames = sockets.flatMap(socket => socket.rawFrames).join('\n')
    const tokens = players.map(player => player.cookie.split('=')[1]!)
    const secrets = [...members, ...tokens, 'membershipId', 'generation', 'instanceId']
    for (const secret of secrets) expect(frames).not.toContain(secret)
    // Nothing at all beyond the protocol, not even under another name
    for (const { rawFrames, frames } of sockets) {
      expect(rawFrames.map(frame => JSON.parse(frame) as unknown)).toEqual(frames)
    }
  })
})

describe('requests', () => {
  it('are answered again without a second effect when the reply got lost', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host, opponent] = table.sockets
    await startMatch(table)
    const move = {
      matchId: host!.state.matchId,
      expectedRevision: host!.state.revision,
      row: 7,
      col: 7
    }
    const requestId = newRequestId()
    expect(await host!.request('place_stone', move, requestId)).toBe('ok')
    await settle(table.sockets)
    expect(await opponent!.place(8, 8)).toBe('ok')
    await settle(table.sockets)
    const { revision } = host!.state

    // By now the revision is outdated, but the replay is recognised first. The record survives a
    // new socket and a restart as well.
    expect(await host!.request('place_stone', move, requestId)).toBe('ok')
    await evictDurableObject(roomStub(table.roomId))
    const again = await table.players[0]!.enterRoom(table.roomId)
    expect(await again.request('place_stone', move, requestId)).toBe('ok')
    expect(again.state.history).toHaveLength(2)
    expect(again.state.revision).toBe(revision)
  })

  it('that change nothing are acknowledged without a broadcast', async () => {
    const { sockets } = await openRoom(['甲', '乙'])
    const [host, opponent] = sockets
    expect(await host!.request('toggle_ready', { ready: true })).toBe('ok')
    await settle(sockets)
    const seen = opponent!.frames.length
    expect(await host!.request('toggle_ready', { ready: true })).toBe('ok')
    expect(await opponent!.request('toggle_ready', { ready: false })).toBe('ok')
    expect(opponent!.frames.length).toBe(seen + 1)
  })

  it('that changed nothing change nothing either when they come again', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host, opponent] = table.sockets
    const [readiness, settings] = [newRequestId(), newRequestId()]
    const config = { disableChat: false }
    expect(await host!.request('toggle_ready', { ready: true })).toBe('ok')
    expect(await host!.request('toggle_ready', { ready: true }, readiness)).toBe('ok')
    expect(await host!.request('configure_room', { config }, settings)).toBe('ok')
    expect(await host!.request('configure_room', { config: { disableChat: true } })).toBe('ok')

    // The host never saw those replies, and is not ready any more after losing the connection.
    host!.close()
    await untilOffline(opponent!, 'host')
    expect(await opponent!.request('toggle_ready', { ready: true })).toBe('ok')
    const back = await table.players[0]!.enterRoom(table.roomId)
    expect(await back.request('toggle_ready', { ready: true }, readiness)).toBe('ok')
    expect(await back.request('configure_room', { config }, settings)).toBe('ok')
    expect(back.state).toMatchObject({
      status: 'waiting',
      host: { isReady: false },
      config: { disableChat: true }
    })
  })

  it('see the new snapshot before the acknowledgement', async () => {
    const { sockets } = await openRoom(['甲', '乙'])
    const [host] = sockets
    expect(await host!.request('toggle_ready', { ready: true })).toBe('ok')
    expect(host!.state.host!.isReady).toBe(true)
    expect(host!.frames.slice(-3).map(frame => frame.type)).toEqual([
      'room_state',
      'chat_message',
      'action_ack'
    ])
  })

  it('about an outdated position are refused with a fresh snapshot', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host, opponent] = table.sockets
    await startMatch(table)
    const { matchId, revision } = host!.state
    await playMoves(table, [
      [7, 7],
      [8, 8]
    ])
    const seen = host!.frames.length
    const old = { matchId, expectedRevision: revision }
    expect(await host!.request('place_stone', { ...old, row: 0, col: 0 })).toBe('STALE_STATE')
    await host!.until('the fresh snapshot', () => host!.frames.length === seen + 2)
    expect(host!.frames.at(-1)).toMatchObject({
      type: 'room_state',
      data: { revision: host!.state.revision }
    })
    expect(await host!.request('resign', old)).toBe('STALE_STATE')
    expect(await host!.request('request_retract', old)).toBe('STALE_STATE')
    expect(await opponent!.request('retract_respond', { ...old, agree: true })).toBe('STALE_STATE')
    const future = { matchId, expectedRevision: host!.state.revision + 1, row: 0, col: 0 }
    expect(await host!.request('place_stone', future)).toBe('STALE_STATE')
    expect(host!.state).toMatchObject({ status: 'playing' })
    expect(host!.state.history).toHaveLength(2)
  })

  it('about the previous match do not touch the rematch', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host, opponent] = table.sockets
    await startMatch(table)
    const { matchId } = opponent!.state
    expect(await host!.act('resign')).toBe('ok')
    await startMatch(table)
    const late = { matchId, expectedRevision: opponent!.state.revision }
    expect(await opponent!.request('place_stone', { ...late, row: 7, col: 7 })).toBe('STALE_STATE')
    expect(await opponent!.request('resign', late)).toBe('STALE_STATE')
    expect(opponent!.state).toMatchObject({ status: 'playing', history: [] })
  })

  it('to place a stone succeed although a spectator joined in between', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host] = table.sockets
    await startMatch(table)
    const { matchId, revision } = host!.state
    const spectator = await (await Player.register('丙')).join(table.roomId)
    await settle([...table.sockets, spectator])
    expect(host!.state.revision).toBeGreaterThan(revision)
    const move = { matchId, expectedRevision: revision, row: 7, col: 7 }
    expect(await host!.request('place_stone', move)).toBe('ok')
  })

  it('for one open seat are granted to exactly one spectator', async () => {
    const { sockets } = await openRoom(['甲', '乙', '丙', '丁'])
    const [host, opponent, first, second] = sockets
    expect(await first!.request('claim_seat')).toBe('PERMISSION_DENIED')
    expect(await opponent!.request('leave_room')).toBe('ok')
    await host!.untilState('an open seat', state => state.opponent === null)
    advance(ROOM_ACTION_INTERVAL_MS)
    const outcomes = await Promise.all([
      first!.request('claim_seat'),
      second!.request('claim_seat')
    ])
    expect(outcomes.toSorted()).toEqual(['PERMISSION_DENIED', 'ok'])
    await settle([host!, first!, second!])
    expect(host!.state.spectators).toHaveLength(1)
  })

  it('to change the settings are for the host', async () => {
    const { sockets } = await openRoom(['甲', '乙', '丙'])
    const [host, opponent, spectator] = sockets
    const config = { autoJoinSpectator: true }
    expect(await opponent!.request('configure_room', { config })).toBe('PERMISSION_DENIED')
    expect(await host!.request('configure_room', { config: {} })).toBe('INVALID_ROOM_CONFIG')
    expect(await host!.request('configure_room', { config })).toBe('ok')
    expect(await opponent!.request('leave_room')).toBe('ok')
    await spectator!.untilState('a promotion', state => state.self.role === 'opponent')
    expect(spectator!.systemTexts).toContain('【丙】已自动补位成为对局玩家。')
  })
})

describe('chat', () => {
  it('reaches everyone, but only players may write', async () => {
    const { players, sockets } = await openRoom(['甲', '乙', '丙'])
    const [host, opponent, spectator] = sockets
    const requestId = newRequestId()
    expect(await host!.request('send_chat', { text: ' 你好 ' }, requestId)).toBe('ok')
    const isChat = (socket: TestSocket) => socket.messages.find(message => !message.isSystem)
    for (const socket of sockets) {
      expect(await socket.until('the message', () => isChat(socket))).toMatchObject({
        id: `${players[0]!.playerId}:${requestId}`,
        senderId: players[0]!.playerId,
        senderName: '甲',
        text: '你好'
      })
    }
    expect(await spectator!.request('send_chat', { text: '加油' })).toBe('SPECTATOR_CHAT_FORBIDDEN')
    expect(await host!.request('configure_room', { config: { disableChat: true } })).toBe('ok')
    expect(await opponent!.request('send_chat', { text: '喂' })).toBe('CHAT_DISABLED')
  })

  it('takes a few messages at once and then one per interval, not counting a resend', async () => {
    const { sockets } = await openRoom(['甲', '乙'])
    const [host, opponent] = sockets
    const say = (text: string, requestId?: string) =>
      host!.request('send_chat', { text }, requestId)
    const requestId = newRequestId()
    expect(await say('0', requestId)).toBe('ok')
    expect(await say('0', requestId)).toBe('ok')
    for (let n = 1; n < CHAT_PACE.burst; n++) expect(await say(`${n}`)).toBe('ok')
    expect(await say('太多')).toBe('RATE_LIMITED')
    // Everybody has a count of their own.
    expect(await opponent!.request('send_chat', { text: '慢点' })).toBe('ok')
    advance(CHAT_PACE.intervalMs)
    expect(await say('最后')).toBe('ok')
    expect(await say('太多')).toBe('RATE_LIMITED')

    const texts = () =>
      opponent!.messages.filter(message => !message.isSystem).map(message => message.text)
    await opponent!.until('the last message', () => texts().at(-1) === '最后')
    const burst = Array.from({ length: CHAT_PACE.burst }, (_, n) => `${n}`)
    expect(texts()).toEqual([...burst, '慢点', '最后'])
  })

  it('goes on slowly for everybody as long as the host wants it to', async () => {
    const { sockets } = await openRoom(['甲', '乙'])
    const [host, opponent] = sockets
    expect(await host!.request('configure_room', { config: { slowChat: true } })).toBe('ok')
    await opponent!.untilState('the slow chat', state => state.config.slowChat === true)
    for (const socket of sockets) {
      expect(await socket.request('send_chat', { text: '一' })).toBe('ok')
      expect(await socket.request('send_chat', { text: '二' })).toBe('RATE_LIMITED')
    }
    advance(SLOW_CHAT_PACE.intervalMs - 1)
    expect(await opponent!.request('send_chat', { text: '二' })).toBe('RATE_LIMITED')
    advance(1)
    expect(await opponent!.request('send_chat', { text: '二' })).toBe('ok')

    expect(await host!.request('configure_room', { config: { slowChat: false } })).toBe('ok')
    expect(await opponent!.request('send_chat', { text: '三' })).toBe('ok')
  })

  it('announces only so many changes of readiness', async () => {
    const { sockets } = await openRoom(['甲', '乙'])
    const [host, opponent] = sockets
    let isReady = false
    const lastId = newRequestId()
    const change = (requestId = newRequestId()) =>
      host!.request('toggle_ready', { ready: !isReady }, requestId)
    for (let n = 1; n <= READY_PACE.burst; n++) {
      expect(await change(n === READY_PACE.burst ? lastId : undefined)).toBe('ok')
      isReady = !isReady
    }
    expect(await change()).toBe('RATE_LIMITED')

    // Another change cannot pass for the last one, once the room has forgotten that one.
    for (let n = 0; n < COMPLETED_REQUESTS_KEPT; n++) {
      expect(await host!.request('configure_room', { config: { disableChat: true } })).toBe('ok')
    }
    expect(await change(lastId)).toBe('RATE_LIMITED')
    expect(host!.state.host!.isReady).toBe(isReady)

    advance(READY_PACE.intervalMs)
    expect(await change()).toBe('ok')
    // A reply arrives after everything that was sent before it.
    expect(await opponent!.request('send_chat', { text: '好' })).toBe('CHAT_DISABLED')
    const announcements = opponent!.systemTexts.filter(text => text.endsWith('准备'))
    expect(announcements).toHaveLength(READY_PACE.burst + 1)
  })

  it('that was refused at first reaches everyone when it is sent again', async () => {
    const { sockets } = await openRoom(['甲', '乙'], { disableChat: true })
    const [host, opponent] = sockets
    const requestId = newRequestId()
    expect(await host!.request('send_chat', { text: '喂' }, requestId)).toBe('CHAT_DISABLED')
    expect(await host!.request('configure_room', { config: { disableChat: false } })).toBe('ok')
    expect(await host!.request('send_chat', { text: '喂' }, requestId)).toBe('ok')
    await opponent!.until('the message', () => opponent!.messages.some(({ text }) => text === '喂'))
  })

  it('that has arrived is confirmed even if chat has been switched off since', async () => {
    const { sockets } = await openRoom(['甲', '乙'])
    const [host, opponent] = sockets
    const requestId = newRequestId()
    const say = (id?: string) => opponent!.request('send_chat', { text: '喂' }, id)
    expect(await say(requestId)).toBe('ok')
    expect(await host!.request('configure_room', { config: { disableChat: true } })).toBe('ok')
    expect(await say(requestId)).toBe('ok')
    expect(await say()).toBe('CHAT_DISABLED')
    // This reply arrives after everything that was sent before it.
    expect(await host!.request('configure_room', { config: { disableChat: false } })).toBe('ok')
    const count = (socket: TestSocket) => socket.messages.filter(({ isSystem }) => !isSystem).length
    expect([count(host!), count(opponent!)]).toEqual([1, 2])
  })
})

describe('leaving', () => {
  it('takes effect at once, in the room and in the lobby', async () => {
    const { roomId, players, sockets } = await openRoom(['甲', '乙', '丙'])
    const [host, opponent] = sockets
    expect(await host!.request('leave_room')).toBe('ok')
    // The lobby already knows when the reply arrives.
    expect(await players[0]!.roomId()).toBeNull()
    expect(await host!.untilClosed()).toEqual(CLOSE.LEFT_ROOM)
    await opponent!.untilState('a new host', state => state.self.role === 'host')
    expect(opponent!.systemTexts.slice(-2)).toEqual([
      '【甲】离开了房间。',
      '提示：房主已离开，【乙】成为了新房主！👑'
    ])
    expect(await players[1]!.roomId()).toBe(roomId)
  })

  it('answers the last player before the room disappears without a trace', async () => {
    const { roomId, players, sockets } = await openRoom(['甲'])
    expect(await hasStorage(roomId)).toBe(true)
    expect(await sockets[0]!.request('leave_room')).toBe('ok')
    expect(await sockets[0]!.untilClosed()).toEqual(CLOSE.LEFT_ROOM)
    expect(await hasStorage(roomId)).toBe(false)
    const lobby = await players[0]!.enterLobby()
    expect(lobby.roomLists).toEqual([[]])
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await lobby.request('join_room', { roomId })).toBe('ROOM_NOT_FOUND')
  })

  it('works while the lobby is out of reach, which hears of it later', async () => {
    captureErrors()
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    const unblock = blockReports()
    expect(await sockets[1]!.request('leave_room')).toBe('ok')
    expect(await players[1]!.roomId()).toBe(roomId)
    unblock()

    // Until then the lobby still sends the player there, where the visit is over.
    const refused = await players[1]!.connect(roomId)
    expect(await refused.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(refused.frames).toMatchObject([{ data: { code: 'NOT_ROOM_MEMBER' } }])
    expect(await players[1]!.roomId()).toBeNull()
  })

  it('reports again from the alarm', async () => {
    captureErrors()
    const { roomId, players, sockets } = await openRoom(['甲'])
    const unblock = blockReports()
    expect(await sockets[0]!.request('leave_room')).toBe('ok')
    expect(await alarmTime(roomId)).toBe(Date.now() + PEER_RETRY_DELAY_MS)
    expect(await players[0]!.roomId()).toBe(roomId)

    advance(PEER_RETRY_DELAY_MS)
    await runRoomAlarm(roomId)
    expect(await hasStorage(roomId)).toBe(true)
    unblock()
    advance(PEER_RETRY_DELAY_MS)
    await runRoomAlarm(roomId)
    expect(await hasStorage(roomId)).toBe(false)
    expect(await players[0]!.roomId()).toBeNull()
  })
})

describe('a room in which nobody plays', () => {
  /** Lets time pass, with heartbeats from every page, and with every alarm of the room when it is due. */
  async function wait(roomId: string, ms: number): Promise<void> {
    await runInDurableObject(roomStub(roomId), (_, ctx) => keepHeartbeats(ctx))
    const end = Date.now() + ms
    for (;;) {
      const next = await alarmTime(roomId)
      if (next === null || next > end) return void vi.setSystemTime(end)
      vi.setSystemTime(next)
      await runRoomAlarm(roomId)
    }
  }

  it('closes after half an hour, although a player is ready', async () => {
    const { roomId, players, sockets } = await openRoom(['甲', '乙', '丙'])
    expect(await sockets[1]!.request('toggle_ready', { ready: true })).toBe('ok')
    await wait(roomId, ROOM_IDLE_LIMIT_MS - 1)
    expect(sockets.map(socket => socket.closed)).toEqual([null, null, null])
    // Nobody has to be awake for it.
    await evictDurableObject(roomStub(roomId))
    await wait(roomId, 1)
    for (const [index, socket] of sockets.entries()) {
      expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_IDLE)
      expect(await players[index]!.roomId()).toBeNull()
    }
    expect(await hasStorage(roomId)).toBe(false)
  })

  it('starts anew when somebody comes to the table, but not with anything else', async () => {
    const { roomId, players, sockets } = await openRoom(['甲'])
    await wait(roomId, ROOM_IDLE_LIMIT_MS - 1)
    const opponent = await (await Player.register('乙')).join(roomId)
    await wait(roomId, ROOM_IDLE_LIMIT_MS - 1)
    expect(opponent.closed).toBeNull()

    expect(await opponent.request('toggle_ready', { ready: true })).toBe('ok')
    expect(await opponent.request('send_chat', { text: '开始吗' })).toBe('ok')
    expect(await sockets[0]!.request('configure_room', { config: { disableChat: true } })).toBe(
      'ok'
    )
    const renewed = await players[0]!.enterRoom(roomId)
    const spectator = await (await Player.register('丙')).join(roomId)
    await wait(roomId, 1)
    for (const socket of [opponent, renewed, spectator]) {
      expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_IDLE)
    }
  })

  it('starts anew with a match, with everything that happens in it, and after it', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host, opponent] = table.sockets
    const steps = [
      () => startMatch(table),
      () => playMoves(table, [[7, 7]]),
      () => playMoves(table, [[8, 8]]),
      async () => expect(await host!.act('request_retract')).toBe('ok'),
      async () => {
        await opponent!.untilState('the request', state => state.retractPending)
        expect(await opponent!.act('retract_respond', { agree: true })).toBe('ok')
      },
      async () => expect(await opponent!.act('resign')).toBe('ok')
    ]
    for (const step of steps) {
      await wait(table.roomId, ROOM_IDLE_LIMIT_MS - 1)
      await step()
      await settle(table.sockets)
    }
    await wait(table.roomId, ROOM_IDLE_LIMIT_MS - 1)
    expect(host!.closed).toBeNull()
    await wait(table.roomId, 1)
    expect(await host!.untilClosed()).toEqual(CLOSE.ROOM_IDLE)
  })

  it('closes during a match as well, whatever else goes on there', async () => {
    const table = await openRoom(['甲', '乙'])
    const { roomId, players, sockets } = table
    const [host, opponent] = sockets
    await startMatch(table)
    await playMoves(table, [[7, 7]])
    await wait(roomId, ROOM_IDLE_LIMIT_MS - DISCONNECT_GRACE_MS)
    expect(await host!.request('send_chat', { text: '还在吗' })).toBe('ok')
    expect(await host!.request('configure_room', { config: { slowChat: true } })).toBe('ok')
    opponent!.close()
    await untilOffline(host!, 'opponent')
    const renewed = await players[1]!.enterRoom(roomId)
    const spectator = await (await Player.register('丙')).join(roomId)
    expect(spectator.state).toMatchObject({ status: 'playing', opponent: { isOffline: false } })
    await wait(roomId, DISCONNECT_GRACE_MS - 1)
    expect([host, renewed, spectator].map(socket => socket!.closed)).toEqual([null, null, null])
    await wait(roomId, 1)
    for (const socket of [host!, renewed, spectator]) {
      expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_IDLE)
    }
    for (const player of players) expect(await player.roomId()).toBeNull()
    expect(await hasStorage(roomId)).toBe(false)
  })

  it('takes no move after its time', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host] = table.sockets
    await startMatch(table)
    advance(ROOM_IDLE_LIMIT_MS)
    const { matchId, revision: expectedRevision } = host!.state
    const tooLate = host!.post('place_stone', { matchId, expectedRevision, row: 7, col: 7 })
    for (const socket of table.sockets) {
      expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_IDLE)
      expect(socket.state.history).toEqual([])
    }
    expect(host!.outcomes(tooLate)).toEqual([])
  })

  it('does not begin one after its time either, however late the alarm is', async () => {
    const { players, sockets } = await openRoom(['甲', '乙'])
    const [host, opponent] = sockets
    expect(await host!.request('toggle_ready', { ready: true })).toBe('ok')
    advance(ROOM_IDLE_LIMIT_MS)
    const report = holdNextReport()
    const tooLate = opponent!.post('toggle_ready', { ready: true })
    await report.untilHeld()
    // Whoever is sent away asks the lobby at once, so it has to know by then.
    expect(await players[0]!.roomId()).toBeNull()
    expect([host!.closed, opponent!.closed]).toEqual([null, null])
    report.release()
    for (const socket of sockets) {
      expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_IDLE)
      expect(socket.state).toMatchObject({ status: 'waiting', opponent: { isReady: false } })
    }
    expect(opponent!.outcomes(tooLate)).toEqual([])
  })

  it('closes for silent pages as well, and before anybody else gets a seat', async () => {
    const { roomId, sockets } = await openRoom(['甲', '乙', '丙'], { autoJoinSpectator: true })
    const [host, opponent, spectator] = sockets
    advance(ROOM_IDLE_LIMIT_MS - DISCONNECT_GRACE_MS / 2)
    opponent!.close()
    await untilOffline(host!, 'opponent')
    advance(DISCONNECT_GRACE_MS)
    await runRoomAlarm(roomId)
    for (const socket of [host!, spectator!]) {
      expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_IDLE)
    }
    expect(spectator!.state.self.role).toBe('spectator')
  })

  it.each([
    ['opened it', "json_remove(document, '$.idle')"],
    ['played in it since', "json_set(document, '$.idle.since', 0, '$.idle.revision', 1)"]
  ])('closes after the full time if a release without this rule has %s', async (_, document) => {
    const table = await openRoom(['甲', '乙'])
    const { roomId, sockets } = table
    await startMatch(table)
    // The answer to a report is saved as well.
    await vi.waitFor(async () => {
      const { report } = JSON.parse(await storedDocument(roomId)) as RoomDocument
      expect(report.acknowledged).toBe(report.sequence)
    })
    await runInDurableObject(roomStub(roomId), (_, { storage }) => {
      storage.sql.exec(`UPDATE room SET document = ${document}`)
    })
    await evictDurableObject(roomStub(roomId))
    // The next audit is the first event for this release.
    const openedAt = (await alarmTime(roomId))!
    await wait(roomId, openedAt - Date.now() + ROOM_IDLE_LIMIT_MS - 1)
    expect(sockets.map(socket => socket.closed)).toEqual([null, null])
    await wait(roomId, 1)
    for (const socket of sockets) expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_IDLE)
  })

  it('closes while the lobby is out of reach, which hears of it later', async () => {
    captureErrors()
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    const unblock = blockReports()
    await wait(roomId, ROOM_IDLE_LIMIT_MS)
    for (const socket of sockets) expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_IDLE)
    expect(await players[0]!.roomId()).toBe(roomId)
    unblock()
    await wait(roomId, PEER_RETRY_DELAY_MS)
    expect(await players[0]!.roomId()).toBeNull()
    expect(await hasStorage(roomId)).toBe(false)
  })
})

describe('admission', () => {
  it('writes nothing for a socket without a valid ticket', async () => {
    const player = await Player.register('甲')
    const socket = await TestSocket.open('123456')
    socket.authenticate(await player.ticket())
    expect(await socket.untilClosed()).toEqual(CLOSE.UNAUTHORIZED)
    expect(socket.frames).toMatchObject([{ data: { code: 'INVALID_TICKET' } }])
    expect(await hasStorage('123456')).toBe(false)
  })

  it('replaces the previous socket of the player, whose late end changes nothing', async () => {
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    const [first, opponent] = sockets
    // The reply comes after everything that was still on its way.
    expect(await opponent!.request('toggle_ready', { ready: false })).toBe('ok')
    const seen = opponent!.frames.length
    const second = await players[0]!.enterRoom(roomId)
    expect(await first!.untilClosed()).toEqual(CLOSE.SESSION_REPLACED)
    expect(second.authenticated!.room).toEqual({ roomId, role: 'host', resumed: true })
    expect(second.state).toEqual(first!.state)
    // Changing sockets is worth neither a message nor a snapshot to the others.
    expect(await opponent!.request('toggle_ready', { ready: false })).toBe('ok')
    expect(opponent!.frames.length).toBe(seen + 1)

    expect(await second.request('toggle_ready', { ready: true })).toBe('ok')
    await settle([second, opponent!])
    expect(opponent!.state.host).toMatchObject({ isOffline: false, isReady: true })
  })

  it('leaves a superseded socket no way to act, or to end the connection of its successor', async () => {
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    // Whatever was still on its way when the socket was replaced arrives with its old attachment.
    const late = await runInDurableObject(roomStub(roomId), (_, ctx) => {
      const attachments = ctx.getWebSockets().map(ws => ws.deserializeAttachment() as Attachment)
      return attachments.find(({ connection }) => connection.playerId === players[0]!.playerId)!
    })
    const host = await players[0]!.enterRoom(roomId)
    await settle([host, sockets[1]!])
    const { revision } = host.state
    const sent = await deliverLate(roomId, late, { action: 'toggle_ready', data: { ready: true } })
    expect(sent).toEqual([])
    expect(await sockets[1]!.request('toggle_ready', { ready: false })).toBe('ok')
    expect(sockets[1]!.state).toMatchObject({
      revision,
      host: { isReady: false, isOffline: false }
    })
    expect(await host.request('toggle_ready', { ready: true })).toBe('ok')
  })

  it('leaves a socket of an earlier room with the same code no way to act either', async () => {
    forceRoomCode('424242')
    const reports = watchReports()
    const { players, sockets } = await openRoom(['甲'])
    await reportOf(reports, 1)
    const late = await runInDurableObject(roomStub('424242'), (_, ctx) => {
      return ctx.getWebSockets()[0]!.deserializeAttachment() as Attachment
    })
    const report = holdNextReport()
    sockets[0]!.post('leave_room')
    await report.untilHeld()

    // The lobby has closed the room, so the player can open another one that gets the same code.
    const [player] = players
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await player!.createRoom()).toBe('424242')
    const next = await player!.enterRoom('424242')
    report.release()
    expect(await sockets[0]!.untilClosed()).toEqual(CLOSE.SESSION_REPLACED)
    const sent = await deliverLate('424242', late, { action: 'leave_room' })
    expect(sent).toEqual([])
    expect(await next.request('toggle_ready', { ready: false })).toBe('ok')
    expect(next.snapshots).toHaveLength(1)
    expect(await player!.roomId()).toBe('424242')
  })

  it('is refused if the visit ended while its ticket was being redeemed', async () => {
    const { roomId, sockets } = await openRoom(['甲', '乙'])
    const player = await Player.register('丙')
    await player.reserve(roomId)
    const redemption = holdNextRedemption()
    const socket = await player.connect(roomId)
    await redemption.untilHeld()

    const lobby = await player.enterLobby()
    expect(await lobby.request('leave_room')).toBe('ok')
    redemption.release()
    expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(socket.frames).toMatchObject([{ data: { code: 'NOT_ROOM_MEMBER' } }])
    expect(sockets[0]!.state.spectators).toEqual([])
    expect(await player.roomId()).toBeNull()
  })

  it('is not taken over by an older socket whose ticket took longer to redeem', async () => {
    const table = await openRoom(['甲', '乙'])
    const { roomId, players, sockets } = table
    const redemption = holdNextRedemption()
    const slow = await players[1]!.connect(roomId)
    await redemption.untilHeld()
    const quick = await players[1]!.enterRoom(roomId)
    sockets[1] = quick
    await startMatch(table)
    const before = await vi.waitFor(async () => {
      const document = await storedDocument(roomId)
      const { report } = JSON.parse(document) as RoomDocument
      expect(report.acknowledged).toBe(report.sequence)
      return document
    })

    redemption.release()
    expect(await slow.untilClosed()).toEqual(CLOSE.SESSION_REPLACED)
    expect(slow.rawFrames).toEqual([])
    expect(await storedDocument(roomId)).toBe(before)
    await playMoves(table, [
      [7, 7],
      [8, 8]
    ])
    expect(quick.closed).toBeNull()
  })

  it('goes to the newer of two sockets whose tickets are redeemed at the same time', async () => {
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    const redemptions = [holdNextRedemption(), holdNextRedemption()]
    const older = await players[1]!.connect(roomId)
    await redemptions[0]!.untilHeld()
    const newer = await players[1]!.connect(roomId)
    await redemptions[1]!.untilHeld()

    redemptions[0]!.release()
    await older.until('the first snapshot', () => older.snapshots.length > 0)
    expect(await sockets[1]!.untilClosed()).toEqual(CLOSE.SESSION_REPLACED)
    redemptions[1]!.release()
    expect(await older.untilClosed()).toEqual(CLOSE.SESSION_REPLACED)
    await newer.until('the first snapshot', () => newer.snapshots.length > 0)
    expect(await newer.request('toggle_ready', { ready: true })).toBe('ok')
  })

  it('is refused if the visit began and ended on another socket meanwhile', async () => {
    const { roomId, players, sockets } = await openRoom(['甲'])
    const player = await Player.register('乙')
    await player.reserve(roomId)
    const redemption = holdNextRedemption()
    const slow = await player.connect(roomId)
    await redemption.untilHeld()
    const quick = await player.enterRoom(roomId)
    expect(await quick.request('leave_room')).toBe('ok')

    // By now both sides have forgotten that visit, and the player plays a match on the next one.
    advance(ROOM_ACTION_INTERVAL_MS)
    const table = { roomId, players, sockets: [sockets[0]!, await player.join(roomId)] }
    await settle(table.sockets)
    await startMatch(table)
    redemption.release()
    expect(await slow.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(slow.frames).toMatchObject([{ data: { code: 'NOT_ROOM_MEMBER' } }])
    await playMoves(table, [
      [7, 7],
      [8, 8]
    ])
    expect(await player.roomId()).toBe(roomId)
  })

  it('is refused if the lobby hears of the end of the visit only while it redeems', async () => {
    captureErrors()
    const { roomId, sockets } = await openRoom(['甲'])
    const player = await Player.register('乙')
    await player.reserve(roomId)
    const unblock = blockReports()
    const first = await player.enterRoom(roomId)
    expect(await first.request('leave_room')).toBe('ok')
    unblock()

    const redemption = holdNextRedemption()
    const again = await player.connect(roomId)
    await redemption.untilHeld()
    advance(PEER_RETRY_DELAY_MS)
    expect(await sockets[0]!.request('toggle_ready', { ready: true })).toBe('ok')
    await vi.waitFor(async () => expect(await player.roomId()).toBeNull())
    redemption.release()
    expect(await again.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(again.frames).toMatchObject([{ data: { code: 'NOT_ROOM_MEMBER' } }])
    expect(sockets[0]!.state.opponent).toBeNull()
  })

  it('is refused if the grace period runs out at that very moment', async () => {
    captureErrors()
    const { roomId, sockets } = await openRoom(['甲'])
    const player = await Player.register('乙')
    await player.reserve(roomId)
    const unblock = blockReports()
    const first = await player.enterRoom(roomId)
    first.close()
    await untilOffline(sockets[0]!, 'opponent')
    advance(DISCONNECT_GRACE_MS - 1)
    const redemption = holdNextRedemption()
    const late = await player.connect(roomId)
    await redemption.untilHeld()
    advance(1)
    redemption.release()
    expect(await late.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(late.frames).toMatchObject([{ data: { code: 'NOT_ROOM_MEMBER' } }])
    expect(sockets[0]!.state.opponent).toBeNull()
    unblock()
  })

  it('is refused if the room has told the lobby meanwhile that nobody came', async () => {
    const reports = watchReports()
    const { roomId } = await openRoom(['甲', '乙'])
    const { instanceId } = await reportOf(reports, 2)
    const player = await Player.register('丙')
    await player.reserve(roomId)

    const redemption = holdNextRedemption()
    const socket = await player.connect(roomId)
    await redemption.untilHeld()
    const visit = { instanceId, membershipId: await visitOf(player) }
    expect(await roomStub(roomId).hasMember(visit)).toBe(false)
    redemption.release()
    expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(await roomStub(roomId).hasMember(visit)).toBe(false)
  })

  it('is refused for a visit that ended before the lobby heard that it had begun', async () => {
    captureErrors()
    const { roomId, players, sockets } = await openRoom(['甲'])
    const player = await Player.register('乙')
    await player.reserve(roomId)
    const unblock = blockReports()
    const first = await player.enterRoom(roomId)
    expect(await first.request('leave_room')).toBe('ok')

    // For the lobby it is still a reservation, so it hands out another ticket for the same visit.
    const again = await player.connect(roomId)
    expect(await again.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(again.frames).toMatchObject([{ data: { code: 'NOT_ROOM_MEMBER' } }])
    expect(sockets[0]!.state.opponent).toBeNull()

    unblock()
    advance(PEER_RETRY_DELAY_MS)
    await runRoomAlarm(roomId)
    expect(await player.roomId()).toBeNull()
    expect(await players[0]!.roomId()).toBe(roomId)
  })

  it('to an earlier room with the same code is refused', async () => {
    forceRoomCode('424242')
    const table = await openRoom(['甲', '乙'])
    const late = await Player.register('丙')
    await late.reserve('424242')
    const redemption = holdNextRedemption()
    const lateSocket = await late.connect('424242')
    await redemption.untilHeld()

    // Everyone leaves, and somebody else opens a new room that gets the same code.
    expect(await table.sockets[0]!.request('leave_room')).toBe('ok')
    expect(await table.sockets[1]!.request('leave_room')).toBe('ok')
    const next = await openRoom(['丁'])
    expect(next.roomId).toBe('424242')

    redemption.release()
    expect(await lateSocket.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(lateSocket.frames).toMatchObject([{ data: { code: 'ROOM_UNAVAILABLE' } }])
    expect(await next.sockets[0]!.request('toggle_ready', { ready: false })).toBe('ok')
    expect(next.sockets[0]!.snapshots).toHaveLength(1)
    expect(await next.players[0]!.roomId()).toBe('424242')
    expect(await late.roomId()).toBeNull()
  })

  it('does not bring back a room that closed meanwhile', async () => {
    const { roomId, sockets } = await openRoom(['甲'])
    const player = await Player.register('乙')
    await player.reserve(roomId)
    const redemption = holdNextRedemption()
    const socket = await player.connect(roomId)
    await redemption.untilHeld()
    expect(await sockets[0]!.request('leave_room')).toBe('ok')
    redemption.release()
    expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(socket.frames).toMatchObject([{ data: { code: 'ROOM_UNAVAILABLE' } }])
    expect(await hasStorage(roomId)).toBe(false)
  })

  it('is refused to a confirmed member the room does not know, and corrects the lobby', async () => {
    const reports = watchReports()
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    const { instanceId } = await reportOf(reports, 2)
    expect(await sockets[1]!.request('leave_room')).toBe('ok')
    const { playerId } = players[1]!
    await runInDurableObject(lobbyStub(), (_, { storage }) => {
      const query = "INSERT INTO memberships VALUES (?, 'lost-visit', ?, 'confirmed', NULL)"
      storage.sql.exec(query, playerId, instanceId)
    })
    const socket = await players[1]!.connect(roomId)
    expect(await socket.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(socket.frames).toMatchObject([{ data: { code: 'NOT_ROOM_MEMBER' } }])
    expect(await players[1]!.roomId()).toBeNull()
    expect(sockets[0]!.state.opponent).toBeNull()
  })

  it('still counts if the reservation would have run out while its ticket was redeemed', async () => {
    const { roomId } = await openRoom(['甲'])
    const player = await Player.register('乙')
    await player.reserve(roomId)
    advance(RESERVATION_TTL_MS - 1)
    const redemption = holdNextRedemption()
    const socket = await player.connect(roomId)
    await redemption.untilHeld()
    advance(1)
    expect(await runDurableObjectAlarm(lobbyStub())).toBe(true)
    redemption.release()
    await socket.until('the snapshot', () => socket.snapshots.length > 0)
    expect(await player.roomId()).toBe(roomId)
  })

  it('to a newer room with the same code discards what the earlier one left', async () => {
    captureErrors()
    forceRoomCode('424242')
    const { players, sockets } = await openRoom(['甲'])
    const unblock = blockReports()
    expect(await sockets[0]!.request('leave_room')).toBe('ok')
    const lobby = await players[0]!.enterLobby()
    expect(await lobby.request('leave_room')).toBe('ok')
    expect(await hasStorage('424242')).toBe(true)
    unblock()

    const next = await openRoom(['乙'])
    expect(next.roomId).toBe('424242')
    expect(next.sockets[0]!.state).toMatchObject({ host: { name: '乙' }, revision: 1 })
    advance(WAITING_AUDIT_INTERVAL_MS)
    next.sockets[0]!.post('toggle_ready', { ready: true })
    await next.sockets[0]!.untilState('readiness', state => state.host!.isReady)
    await runRoomAlarm('424242')
    expect(await next.players[0]!.roomId()).toBe('424242')
  })
})

describe('messages about an earlier visit', () => {
  it('do not touch the current one', async () => {
    const reports = watchReports()
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    const [, player] = players
    const before = await reportOf(reports, 2)
    const membershipId = before.members[1]!
    expect(await sockets[1]!.request('leave_room')).toBe('ok')
    advance(ROOM_ACTION_INTERVAL_MS)
    const socket = await player!.join(roomId)
    expect(socket.authenticated!.room).toMatchObject({ resumed: false, role: 'opponent' })

    const visit = { instanceId: before.instanceId, membershipId }
    await roomStub(roomId).releaseMember({ ...visit, isSignedOut: false })
    expect(await roomStub(roomId).hasMember(visit)).toBe(false)
    expect(await socket.request('toggle_ready', { ready: true })).toBe('ok')
    expect(await player!.roomId()).toBe(roomId)
  })

  it('include those from another instance of the room', async () => {
    const reports = watchReports()
    const { roomId, sockets } = await openRoom(['甲'])
    const { instanceId, members } = await reportOf(reports, 1)
    const visit = { instanceId: instanceId + 1, membershipId: members[0]! }
    await roomStub(roomId).releaseMember({ ...visit, isSignedOut: false })
    expect(await roomStub(roomId).hasMember(visit)).toBe(false)
    expect(await roomStub(roomId).checkIn({ instanceId: instanceId + 1 })).toBe(false)
    expect(await roomStub(roomId).checkIn({ instanceId })).toBe(true)
    expect(await sockets[0]!.request('toggle_ready', { ready: true })).toBe('ok')
  })
})

describe('a lost connection', () => {
  it('keeps the place and the match for a minute', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host, opponent] = table.sockets
    await startMatch(table)
    await playMoves(table, [[7, 7]])
    host!.close()
    await untilOffline(opponent!, 'host')
    expect(opponent!.state.status).toBe('playing')

    advance(DISCONNECT_GRACE_MS - 1)
    const back = await table.players[0]!.enterRoom(table.roomId)
    expect(back.authenticated!.room).toMatchObject({ resumed: true, role: 'host' })
    expect(back.state).toMatchObject({ status: 'playing', host: { isOffline: false } })
    expect(back.state.history).toHaveLength(1)
    await settle([back, opponent!])
    const news = '【甲】已重新连接。对局继续！'
    await opponent!.until('the news', () => opponent!.systemTexts.at(-1) === news)

    // The alarm for the deadline that was met finds nothing to do.
    advance(DISCONNECT_GRACE_MS)
    back.post('toggle_ready', { ready: true })
    await runRoomAlarm(table.roomId)
    expect(await opponent!.place(8, 8)).toBe('ok')
    expect(opponent!.state).toMatchObject({ status: 'playing', host: { isOffline: false } })
  })

  it('ends the visit and the match when the minute is over', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host, opponent] = table.sockets
    await startMatch(table)
    host!.close()
    await untilOffline(opponent!, 'host')
    advance(DISCONNECT_GRACE_MS)
    await runRoomAlarm(table.roomId)
    await opponent!.untilState('the host seat', state => state.self.role === 'host')
    expect(opponent!.state).toMatchObject({ status: 'waiting', winner: '', matchId: null })
    expect(opponent!.systemTexts).toContain('【甲】由于掉线超时被移出房间。')
    expect(await table.players[0]!.roomId()).toBeNull()
    const lobby = await table.players[0]!.enterLobby()
    expect(lobby.roomLists[0]).toMatchObject([{ id: table.roomId, playerCount: 1 }])
  })

  it('cannot be made good after the deadline, however late the alarm is', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host, opponent] = table.sockets
    await startMatch(table)
    host!.close()
    await untilOffline(opponent!, 'host')
    advance(DISCONNECT_GRACE_MS)

    const late = await table.players[0]!.connect(table.roomId)
    expect(await late.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(late.frames).toMatchObject([{ data: { code: 'NOT_ROOM_MEMBER' } }])
    expect(await table.players[0]!.roomId()).toBeNull()
    await opponent!.untilState('the host seat', state => state.self.role === 'host')
  })

  it('counts as past its deadline for a request of somebody else, too', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host, opponent] = table.sockets
    await startMatch(table)
    host!.close()
    await untilOffline(opponent!, 'host')
    advance(DISCONNECT_GRACE_MS)
    expect(await opponent!.act('resign')).toBe('STALE_STATE')
    expect(opponent!.state).toMatchObject({ matchId: null, winner: '', self: { role: 'host' } })
  })

  it('leaves a waiting room and its spectators in place', async () => {
    const { roomId, players, sockets } = await openRoom(['甲', '乙', '丙'])
    expect(await sockets[0]!.request('toggle_ready', { ready: true })).toBe('ok')
    sockets[0]!.close()
    sockets[2]!.close()
    await sockets[1]!.untilState(
      'two offline members',
      state => state.host!.isOffline && state.spectators[0]!.isOffline
    )
    expect(sockets[1]!.state.host!.isReady).toBe(false)
    const host = await players[0]!.enterRoom(roomId)
    const spectator = await players[2]!.enterRoom(roomId)
    expect(host.state.self.role).toBe('host')
    expect(spectator.state).toMatchObject({ self: { role: 'spectator' }, host: { name: '甲' } })
  })

  it('is noticed by the audit when no close event ever came', async () => {
    const table = await openRoom(['甲', '乙'])
    const [host, opponent] = table.sockets
    await startMatch(table)
    // The next audit is due when the quieter player would have been silent for too long.
    expect(await alarmTime(table.roomId)).toBe(Date.now() + SOCKET_SILENCE_TIMEOUT_MS)
    advance(SOCKET_SILENCE_TIMEOUT_MS - 1)
    expect(await host!.place(7, 7)).toBe('ok')
    advance(1)
    await runRoomAlarm(table.roomId)
    await untilOffline(host!, 'opponent')
    expect(host!.closed).toBeNull()
    expect(await opponent!.untilClosed()).toMatchObject({ code: 1001 })
  })

  it('is noticed by the audit when the room does not even have the socket any more', async () => {
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    await runInDurableObject(roomStub(roomId), (_, ctx) => {
      const isHost = (ws: WebSocket) =>
        (ws.deserializeAttachment() as Attachment).connection.playerId === players[0]!.playerId
      // Sockets without an attachment do not count.
      ctx.getWebSockets().find(isHost)!.serializeAttachment(null)
    })
    await runRoomAlarm(roomId)
    await untilOffline(sockets[1]!, 'host')
    expect(await alarmTime(roomId)).toBe(Date.now() + DISCONNECT_GRACE_MS)
  })
})

describe('recovery', () => {
  it('continues a match after hibernation as if nothing had happened', async () => {
    const table = await openRoom(['甲', '乙'])
    await startMatch(table)
    await playMoves(table, [[7, 7]])
    await evictDurableObject(roomStub(table.roomId))
    await playMoves(table, [
      [8, 8],
      [7, 8]
    ])
    expect(table.sockets[1]!.state.history).toHaveLength(3)
    expect(table.sockets[1]!.state.host!.isOffline).toBe(false)
  })

  it('starts the grace period of everyone who did not come back after a crash', async () => {
    const table = await openRoom(['甲', '乙'])
    await startMatch(table)
    await playMoves(table, [[7, 7]])
    await evictDurableObject(roomStub(table.roomId), { webSockets: 'close' })
    const host = await table.players[0]!.enterRoom(table.roomId)
    expect(host.state).toMatchObject({
      status: 'playing',
      host: { isOffline: false },
      opponent: { isOffline: true }
    })
    expect(host.state.history).toHaveLength(1)
    advance(DISCONNECT_GRACE_MS)
    await runRoomAlarm(table.roomId)
    await host.untilState('an open seat', state => state.opponent === null)
  })

  it('finds everything in storage after all objects were aborted', async () => {
    const table = await openRoom(['甲', '乙', '丙'])
    await startMatch(table)
    await playMoves(table, BLACK_WINS.slice(0, 8))
    await abortAllDurableObjects()
    const sockets: TestSocket[] = []
    for (const player of table.players) sockets.push(await player.enterRoom(table.roomId))
    await settle(sockets)
    expect(sockets[2]!.state.self.role).toBe('spectator')
    await playMoves({ ...table, sockets }, BLACK_WINS.slice(8))
    expect(sockets[2]!.state.winner).toBe('black')
  })

  it('restores a lost alarm with the first event', async () => {
    const { roomId, players, sockets } = await openRoom(['甲'])
    await runInDurableObject(roomStub(roomId), (_, { storage }) => storage.deleteAlarm())
    await evictDurableObject(roomStub(roomId))
    expect(await sockets[0]!.request('toggle_ready', { ready: false })).toBe('ok')
    expect(await alarmTime(roomId)).toBe(Date.now() + WAITING_AUDIT_INTERVAL_MS)
    expect(await players[0]!.roomId()).toBe(roomId)
  })

  it('tries at once a second time to save the end of a connection', async () => {
    captureErrors()
    const table = await openRoom(['甲', '乙'])
    const { roomId, players, sockets } = table
    await startMatch(table)
    const fault = await failSave(roomId, ({ game }) => game.host!.offlineUntil !== null)
    sockets[0]!.close()
    // Without any other event the opponent hears of it, and the minute starts now.
    await untilOffline(sockets[1]!, 'host')
    expect(fault.hasFired).toBe(true)
    expect(await alarmTime(roomId)).toBe(Date.now() + DISCONNECT_GRACE_MS)

    // After that minute the place is gone, even if the alarm is late.
    advance(DISCONNECT_GRACE_MS)
    const late = await players[0]!.connect(roomId)
    expect(await late.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(late.frames).toMatchObject([{ data: { code: 'NOT_ROOM_MEMBER' } }])
    await sockets[1]!.untilState('the host seat', state => state.self.role === 'host')
  })

  it('tries as often when the audit finds a silent host who is ready', async () => {
    captureErrors()
    const { roomId, sockets } = await openRoom(['甲', '乙'])
    const [host, opponent] = sockets
    expect(await host!.request('toggle_ready', { ready: true })).toBe('ok')
    advance(WAITING_AUDIT_INTERVAL_MS)
    expect(await opponent!.request('send_chat', { text: '在吗' })).toBe('ok')
    const fault = await failSave(roomId, ({ game }) => game.host!.offlineUntil !== null)
    await runRoomAlarm(roomId)
    expect(fault.hasFired).toBe(true)
    await untilOffline(opponent!, 'host')
    expect(await host!.untilClosed()).toMatchObject({ code: 1001 })
    expect(await alarmTime(roomId)).toBe(Date.now() + DISCONNECT_GRACE_MS)

    // No match starts against somebody who is not there.
    advance(ROOM_ACTION_INTERVAL_MS)
    expect(await opponent!.request('toggle_ready', { ready: true })).toBe('ok')
    expect(opponent!.state).toMatchObject({
      status: 'waiting',
      host: { isOffline: true, isReady: false }
    })
    advance(DISCONNECT_GRACE_MS - ROOM_ACTION_INTERVAL_MS)
    await runRoomAlarm(roomId)
    await opponent!.untilState('the host seat', state => state.self.role === 'host')
  })

  it('counts the minute of silent members of a match from the audit that found them', async () => {
    captureErrors()
    const table = await openRoom(['甲', '乙', '丙'])
    const { roomId, sockets } = table
    const [host, opponent, spectator] = sockets
    await startMatch(table)
    advance(SOCKET_SILENCE_TIMEOUT_MS - 1)
    expect(await host!.place(7, 7)).toBe('ok')
    advance(1)
    const fault = await failSave(roomId, ({ game }) => game.opponent!.offlineUntil !== null)
    await runRoomAlarm(roomId)
    expect(fault.hasFired).toBe(true)
    await host!.untilState('two silent members offline', state => {
      return state.opponent!.isOffline && state.spectators[0]!.isOffline
    })
    for (const socket of [opponent!, spectator!]) {
      expect(await socket.untilClosed()).toMatchObject({ code: 1001 })
    }
    expect(await alarmTime(roomId)).toBe(Date.now() + DISCONNECT_GRACE_MS)

    // After that minute their places are gone, even if the alarm is late.
    advance(DISCONNECT_GRACE_MS)
    expect(await host!.request('send_chat', { text: '喂' })).toBe('ok')
    expect(host!.state).toMatchObject({ opponent: null, spectators: [], matchId: null })
  })

  it('repeats an audit soon that cannot save what it has found', async () => {
    captureErrors()
    const { roomId, sockets } = await openRoom(['甲', '乙'])
    advance(WAITING_AUDIT_INTERVAL_MS)
    expect(await sockets[1]!.request('send_chat', { text: '在吗' })).toBe('ok')
    await failSave(roomId, ({ game }) => game.host!.offlineUntil !== null, Infinity)
    await runRoomAlarm(roomId)
    expect(await alarmTime(roomId)).toBe(Date.now() + PEER_RETRY_DELAY_MS)

    vi.restoreAllMocks()
    advance(PEER_RETRY_DELAY_MS)
    await runRoomAlarm(roomId)
    await untilOffline(sockets[1]!, 'host')
  })

  it('notices with the next event that the end of a connection could not be saved twice', async () => {
    captureErrors()
    const { roomId, sockets } = await openRoom(['甲', '乙'])
    const [host, opponent] = sockets
    expect(await host!.request('toggle_ready', { ready: true })).toBe('ok')
    const alarm = await alarmTime(roomId)
    const fault = await failSave(roomId, ({ game }) => game.host!.offlineUntil !== null, 2)
    host!.close()
    await host!.untilClosed()
    // There is no third try, and no alarm for one.
    expect(fault.hasFired).toBe(true)
    expect(await alarmTime(roomId)).toBe(alarm)
    expect(opponent!.state.host).toMatchObject({ isOffline: false, isReady: true })

    expect(await opponent!.request('toggle_ready', { ready: true })).toBe('ok')
    expect(opponent!.state).toMatchObject({
      status: 'waiting',
      host: { isOffline: true, isReady: false }
    })
    expect(await alarmTime(roomId)).toBe(Date.now() + DISCONNECT_GRACE_MS)
  })

  it('sets an alarm again that could not be set', async () => {
    captureErrors()
    const { roomId, sockets } = await openRoom(['甲', '乙'])
    const fault = await runInDurableObject(roomStub(roomId), (_, { storage }) => {
      return failWrite(storage, statement => statement === 'setAlarm')
    })
    sockets[0]!.close()
    await untilOffline(sockets[1]!, 'host')
    expect(fault.hasFired).toBe(true)
    expect(await sockets[1]!.request('send_chat', { text: '喂' })).toBe('ok')
    expect(await alarmTime(roomId)).toBe(Date.now() + DISCONNECT_GRACE_MS)
  })

  it('answers an unexpected error, keeps the stored state and logs no message content', async () => {
    const errors = captureErrors()
    const { roomId, sockets } = await openRoom(['甲', '乙'])
    const [host] = sockets
    const { revision } = host!.state
    vi.spyOn(crypto, 'randomUUID').mockImplementationOnce(() => {
      throw new Error('No entropy')
    })
    const requestId = newRequestId()
    expect(await host!.request('toggle_ready', { ready: true }, requestId)).toBe('INTERNAL_ERROR')
    expect(errors).toHaveBeenCalledOnce()
    expect(JSON.stringify(errors.mock.calls)).not.toContain(requestId)
    expect(await host!.request('toggle_ready', { ready: true }, requestId)).toBe('ok')
    expect(host!.state.revision).toBe(revision + 1)
    expect(await roomStub(roomId).checkIn({ instanceId: 0 })).toBe(false)
  })
})

describe('reports', () => {
  it('confirm an arrival even if the first answer got lost', async () => {
    captureErrors()
    const player = await Player.register('甲')
    const roomId = await player.createRoom()
    loseNextReportAnswer()
    const socket = await player.enterRoom(roomId)
    advance(PEER_RETRY_DELAY_MS)
    await runRoomAlarm(roomId)
    advance(DISCONNECT_GRACE_MS)
    expect(await runDurableObjectAlarm(lobbyStub())).toBe(true)
    expect(await player.roomId()).toBe(roomId)
    expect(await socket.request('toggle_ready', { ready: true })).toBe('ok')
  })

  it('that were answered late do not wipe a newer room with the same code', async () => {
    forceRoomCode('424242')
    const reports = watchReports()
    const { sockets } = await openRoom(['甲'])
    await reportOf(reports, 1)
    const report = holdNextReport()
    const left = sockets[0]!.request('leave_room')
    await report.untilHeld()

    // The lobby has already closed the room and may hand out its code again.
    const next = await openRoom(['乙'])
    expect(next.roomId).toBe('424242')
    report.release()
    expect(await left).toBe('ok')
    expect(await next.sockets[0]!.request('toggle_ready', { ready: true })).toBe('ok')
    await evictDurableObject(roomStub('424242'))
    expect(await next.sockets[0]!.request('toggle_ready', { ready: false })).toBe('ok')
    expect(await next.players[0]!.roomId()).toBe('424242')
  })

  it('name a visit that ended while an earlier report was still on its way', async () => {
    const reports = watchReports()
    const { roomId, sockets } = await openRoom(['甲', '乙'])
    await reportOf(reports, 2)
    const player = await Player.register('丙')
    await player.reserve(roomId)
    const report = holdNextReport()
    const opponentLeft = sockets[1]!.request('leave_room')
    await report.untilHeld()

    const socket = await player.enterRoom(roomId)
    const left = socket.request('leave_room')
    await sockets[0]!.untilState('an empty room', ({ opponent, spectators }) => {
      return opponent === null && spectators.length === 0
    })
    report.release()
    expect(await opponentLeft).toBe('ok')
    expect(await left).toBe('ok')
    // The lobby never heard of the arrival, only of the end.
    expect(await player.roomId()).toBeNull()
  })

  it('that the lobby refuses close the room', async () => {
    const { roomId, sockets } = await openRoom(['甲', '乙'])
    watchReports().mockResolvedValueOnce({ accepted: false, evicted: [] })
    expect(await sockets[0]!.request('leave_room')).toBe('ok')
    expect(await sockets[0]!.untilClosed()).toEqual(CLOSE.LEFT_ROOM)
    expect(await sockets[1]!.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    expect(await hasStorage(roomId)).toBe(false)
  })

  it('are repeated until an eviction they led to has been saved', async () => {
    captureErrors()
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    const [host, guest] = sockets
    await runInDurableObject(lobbyStub(), (_, { storage }) => {
      storage.sql.exec('DELETE FROM memberships WHERE player_id = ?', players[1]!.playerId)
    })
    const fault = await failSave(roomId, ({ game }) => game.opponent === null)
    const third = await (await Player.register('丙')).join(roomId)
    await vi.waitFor(() => expect(fault.hasFired).toBe(true))
    // No alarm lies in the past, and the first one after the delay gets it done.
    await vi.waitFor(async () => {
      expect(await alarmTime(roomId)).toBe(Date.now() + PEER_RETRY_DELAY_MS)
    })
    expect(await third.request('claim_seat')).toBe('PERMISSION_DENIED')
    expect(guest!.closed).toBeNull()
    advance(PEER_RETRY_DELAY_MS)
    await runRoomAlarm(roomId)
    expect(await guest!.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    await host!.untilState('an open seat', state => state.opponent === null)
    expect(await alarmTime(roomId)).toBe(Date.now() + WAITING_AUDIT_INTERVAL_MS)
  })

  it('that list somebody without a membership get them evicted', async () => {
    const { roomId, players, sockets } = await openRoom(['甲', '乙'])
    await runInDurableObject(lobbyStub(), (_, { storage }) => {
      storage.sql.exec('DELETE FROM memberships WHERE player_id = ?', players[1]!.playerId)
    })
    expect(await sockets[0]!.request('configure_room', { config: { disableChat: true } })).toBe(
      'ok'
    )
    expect(sockets[1]!.closed).toBeNull()
    const third = await (await Player.register('丙')).join(roomId)
    expect(await sockets[1]!.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
    await third.untilState('an open seat', state => state.opponent === null)
  })
})
