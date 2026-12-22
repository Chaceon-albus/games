// Rooms outlive a deployment, so every release has to open what the releases before it have stored.
import { CLOSE } from '@shared/gomoku/protocol'
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GomokuLobby } from '../../lobby/lobby'
import { refuse } from '../../refusal'
import { watchReports } from '../../test/faults'
import { roomStub, TestSocket } from '../../test/players'
import type { RoomDocument } from './document'

// So far ahead that no alarm goes off by itself.
const NOW = Date.UTC(2100, 0, 1)

/**
 * The same running match as every version has stored it, the last entry in the shape of today. When
 * that no longer satisfies RoomDocument, do not adapt it, because rooms like it are in storage.
 * Raise DOCUMENT_VERSION, let parseDocument convert the old shape, take `satisfies` off this entry
 * and add the match in the new shape as the next one.
 */
const storedRooms = [
  {
    version: 1,
    roomId: '012345',
    instanceId: 7,
    name: '小明的房间',
    game: {
      config: { autoJoinSpectator: true, disableChat: false, colorMode: 'alternating' },
      host: {
        membershipId: '0d9f4c1e-6f0a-4b57-9a3b-2f1f0c7d5e01',
        playerId: 'player_0123456789abcdef01234567',
        name: '小明',
        isReady: true,
        generation: 4,
        offlineUntil: null,
        lastRetractAt: null
      },
      opponent: {
        membershipId: '0d9f4c1e-6f0a-4b57-9a3b-2f1f0c7d5e02',
        playerId: 'player_89abcdef0123456789abcdef',
        name: '小刚',
        isReady: true,
        generation: 2,
        offlineUntil: NOW + 30_000,
        lastRetractAt: NOW - 40_000
      },
      spectators: [
        {
          membershipId: '0d9f4c1e-6f0a-4b57-9a3b-2f1f0c7d5e03',
          playerId: 'player_fedcba9876543210fedcba98',
          name: '小红',
          isReady: false,
          generation: 3,
          offlineUntil: null,
          lastRetractAt: null
        }
      ],
      hostColor: 'black',
      consecutiveGames: 1,
      match: {
        id: '1b4e28ba-2fa1-4d3b-a3f5-ef19b5a7633b',
        players: {
          black: { id: 'player_0123456789abcdef01234567', name: '小明' },
          white: { id: 'player_89abcdef0123456789abcdef', name: '小刚' }
        },
        history: [
          { row: 7, col: 7, player: 'black' },
          { row: 7, col: 8, player: 'white' }
        ],
        turn: 'black',
        winner: null,
        winningLine: [],
        retractRequest: { playerId: 'player_89abcdef0123456789abcdef', name: '小刚' }
      }
    },
    revision: 12,
    matchRevision: 11,
    nextGeneration: 5,
    completed: {
      '0d9f4c1e-6f0a-4b57-9a3b-2f1f0c7d5e01': [
        { action: 'toggle_ready', requestId: 'request-0001' },
        { action: 'place_stone', requestId: 'request-0002' }
      ],
      '0d9f4c1e-6f0a-4b57-9a3b-2f1f0c7d5e02': [
        { action: 'request_retract', requestId: 'request-0003' }
      ]
    },
    report: {
      sequence: 6,
      acknowledged: 5,
      released: ['0d9f4c1e-6f0a-4b57-9a3b-2f1f0c7d5e04']
    }
  } satisfies RoomDocument
]

beforeEach(async () => {
  await reset()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each(storedRooms)('a room stored by version $version goes on', async stored => {
  const { roomId, instanceId, name, game } = stored
  const { config, host, opponent, spectators, match } = game
  const members = [host, opponent, ...spectators]
  await runInDurableObject(roomStub(roomId), (_, { storage: { sql } }) => {
    sql.exec('CREATE TABLE room (id INTEGER PRIMARY KEY, document TEXT NOT NULL)')
    sql.exec('INSERT INTO room (id, document) VALUES (1, ?)', JSON.stringify(stored))
  })
  await evictDurableObject(roomStub(roomId))

  // The lobby knows the room as well. Here the ticket of a member is their padded membershipId.
  const ticketOf = ({ membershipId }: { membershipId: string }) => membershipId.padEnd(43, '0')
  vi.spyOn(GomokuLobby.prototype, 'redeemRoomTicket').mockImplementation(async ticket => {
    const member = members.find(candidate => ticketOf(candidate) === ticket)
    if (!member) return refuse('INVALID_TICKET', 'Unknown')
    const { playerId, name: nickname, membershipId } = member
    const room = { instanceId, name, config, reportSequence: stored.report.acknowledged }
    return { ok: true, player: { playerId, nickname }, membershipId, state: 'confirmed', room }
  })
  const reports = watchReports().mockResolvedValue({ accepted: true, evicted: [] })
  const enter = async (member: { membershipId: string }) => {
    const socket = await TestSocket.open(roomId)
    socket.authenticate(ticketOf(member))
    await socket.until('the first snapshot', () => socket.snapshots.length > 0)
    return socket
  }

  const watching = await enter(spectators[0]!)
  const playing = await enter(host)
  expect(playing.authenticated!.room).toEqual({ roomId, role: 'host', resumed: true })
  expect(playing.state).toMatchObject({
    name,
    config,
    status: 'playing',
    history: match.history,
    turn: 'black',
    opponent: { id: opponent.playerId, name: opponent.name, isOffline: true },
    spectators: [{ id: spectators[0]!.playerId, isOffline: false }],
    retractPending: true,
    retractRequesterName: opponent.name,
    self: { playerId: host.playerId, role: 'host', color: 'black' },
    matchId: match.id,
    matchPlayers: match.players
  })
  expect(reports.mock.calls[0]![0]).toMatchObject({
    instanceId,
    sequence: stored.report.sequence,
    members: members.map(member => member.membershipId),
    released: stored.report.released
  })

  // Sent again after a lost reply, a request from before the deployment does not count twice.
  expect(await playing.act('place_stone', { row: 0, col: 0 }, 'request-0002')).toBe('ok')
  expect(playing.state.history).toEqual(match.history)
  expect(await playing.place(8, 8)).toBe('ok')
  const state = await watching.untilState('the next move', ({ history }) => history.length === 3)
  expect(state).toMatchObject({ turn: 'white', retractPending: false })

  // The opponent has the rest of the minute, and no more.
  vi.setSystemTime(opponent.offlineUntil)
  const late = await TestSocket.open(roomId)
  late.authenticate(ticketOf(opponent))
  expect(await late.untilClosed()).toEqual(CLOSE.ROOM_UNAVAILABLE)
  expect(playing.state).toMatchObject({ status: 'waiting', matchId: null })
})
