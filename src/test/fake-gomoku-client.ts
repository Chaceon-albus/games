import { DEFAULT_ROOM_CONFIG } from '@shared/gomoku/protocol'
import type {
  ChatMessage,
  ClientAction,
  Coord,
  PlayerView,
  RoomStateView
} from '@shared/gomoku/protocol'
import type {
  ActionResult,
  ConnectionState,
  GomokuClient,
  GomokuEvent,
  GomokuState
} from '@/games/gomoku/client/types'

type Actions = Omit<
  GomokuClient,
  'getState' | 'subscribe' | 'onEvent' | 'start' | 'dispose' | 'resume'
>

/**
 * A client without a server. Tests set the state, read what the interface asked for in `calls`, and
 * decide in `results` how an action ends.
 */
export class FakeGomokuClient implements GomokuClient {
  calls: [name: string, ...args: unknown[]][] = []
  results: { [Name in keyof Actions]?: ActionResult } = {}

  private state: GomokuState
  private listeners = new Set<() => void>()
  private handlers = new Set<(event: GomokuEvent) => void>()

  constructor(state: Partial<GomokuState> = {}) {
    this.state = { ...SIGNED_OUT, ...state }
  }

  getState() {
    return this.state
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  onEvent(handler: (event: GomokuEvent) => void) {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }

  set(changes: Partial<GomokuState>) {
    this.state = { ...this.state, ...changes }
    this.listeners.forEach(listener => listener())
  }
  setRoom(changes: Partial<RoomStateView>) {
    if (!this.state.room) throw new Error('This player is not in a room')
    this.set({ room: { ...this.state.room, ...changes } })
  }
  emit(event: GomokuEvent) {
    this.handlers.forEach(handler => handler(event))
  }

  start() {}
  dispose() {}
  resume() {
    this.calls.push(['resume'])
  }

  register = this.action('register')
  signOut = this.action('signOut')
  createRoom = this.action('createRoom')
  joinRoom = this.action('joinRoom')
  leaveRoom = this.action('leaveRoom')
  refreshRooms = this.action('refreshRooms')
  setReady = this.action('setReady')
  placeStone = this.action('placeStone')
  requestRetract = this.action('requestRetract')
  respondRetract = this.action('respondRetract')
  resign = this.action('resign')
  configureRoom = this.action('configureRoom')
  claimSeat = this.action('claimSeat')
  sendChat = this.action('sendChat')

  private action(name: keyof Actions) {
    return (...args: unknown[]): Promise<ActionResult> => {
      this.calls.push([name, ...args])
      return Promise.resolve(this.results[name] ?? { ok: true })
    }
  }
}

export const SYNCED: ConnectionState = { status: 'synced', attempt: 0, retryAt: null }

const SIGNED_OUT: GomokuState = {
  phase: 'signed-out',
  connection: { status: 'idle', attempt: 0, retryAt: null },
  player: null,
  rooms: null,
  enteringRoomId: null,
  room: null,
  chat: [],
  pendingMove: null,
  pendingActions: new Set<ClientAction>(),
  retractReadyAt: null,
  chatBusyUntil: null
}

export function player(name: string, changes: Partial<PlayerView> = {}): PlayerView {
  return { id: playerId(name), name, avatar: '', isReady: false, isOffline: false, ...changes }
}

export function playerId(name: string): string {
  const digits = Array.from(name, character => character.codePointAt(0)!.toString(16)).join('')
  return `player_${digits.padEnd(24, '0').slice(0, 24)}`
}

export const ME = player('小明')
export const RIVAL = player('小红')

/** A room in which this player has just arrived and waits for somebody. */
export function waitingRoom(changes: Partial<RoomStateView> = {}): RoomStateView {
  return {
    id: '012345',
    name: '小明的房间',
    status: 'waiting',
    host: ME,
    opponent: null,
    spectators: [],
    config: { ...DEFAULT_ROOM_CONFIG },
    history: [],
    turn: 'black',
    winner: '',
    winningLine: [],
    hostColor: 'black',
    opponentColor: 'white',
    consecutiveGames: 0,
    retractPending: false,
    retractRequesterName: '',
    retractRequestedBySelf: false,
    self: { playerId: ME.id, role: 'host', color: 'black' },
    revision: 1,
    matchId: null,
    matchPlayers: null,
    ...changes
  }
}

/** This player has black, the rival white. The points are played in turn, black first. */
export function matchRoom(points: Coord[], changes: Partial<RoomStateView> = {}): RoomStateView {
  return waitingRoom({
    status: 'playing',
    host: { ...ME, isReady: true },
    opponent: { ...RIVAL, isReady: true },
    history: points.map(({ row, col }, index) => ({
      row,
      col,
      player: index % 2 === 0 ? 'black' : 'white'
    })),
    turn: points.length % 2 === 0 ? 'black' : 'white',
    consecutiveGames: 1,
    matchId: '1b4e28ba-2fa1-4d3b-a3f5-ef19b5a7633b',
    matchPlayers: {
      black: { id: ME.id, name: ME.name },
      white: { id: RIVAL.id, name: RIVAL.name }
    },
    ...changes
  })
}

/** The state of a player who is connected and in this room. */
export function inRoom(
  room: RoomStateView,
  changes: Partial<GomokuState> = {}
): Partial<GomokuState> {
  return {
    phase: 'room',
    connection: SYNCED,
    player: { playerId: room.self.playerId, nickname: ME.name },
    room,
    ...changes
  }
}

let messageCount = 0

export function chatMessage(sender: PlayerView | null, text: string): ChatMessage {
  messageCount++
  return {
    id: `message ${messageCount}`,
    senderId: sender?.id,
    senderName: sender?.name ?? '系统',
    text,
    timestamp: '2026-12-22T08:30:00.000Z',
    isSystem: sender ? undefined : true
  }
}
