import type {
  ChatMessage,
  ClientAction,
  Coord,
  ErrorCode,
  LobbyRoom,
  RoomConfig,
  RoomStateView,
  StoneColor
} from '@shared/gomoku/protocol'
import type { MatchResult } from './view'

export type Phase = 'starting' | 'signed-out' | 'lobby' | 'room'

export type ConnectionStatus =
  | 'idle' // signed out or disposed
  | 'connecting' // on the way to the first list of the lobby or the first snapshot of the room
  | 'synced' // up to date, actions allowed
  | 'waiting' // dropped, next attempt at retryAt
  | 'resting' // given up in the background, goes on as soon as the page is on screen
  | 'replaced' // another page took over, stopped until resume()
  | 'outdated' // protocol mismatch, stopped until the page reloads

export interface ConnectionState {
  status: ConnectionStatus
  attempt: number // consecutive failed attempts, 0 while healthy
  retryAt: number | null // epoch ms
}

export interface GomokuState {
  phase: Phase
  connection: ConnectionState
  player: { playerId: string; nickname: string } | null
  rooms: LobbyRoom[] | null // null until the first list arrives
  enteringRoomId: string | null // the player has a place there, but its first snapshot is not in yet
  room: RoomStateView | null // last snapshot, kept while reconnecting unless another tab was here
  chat: ChatMessage[] // capped at 200
  pendingMove: Coord | null // optimistic stone, not yet confirmed
  pendingActions: ReadonlySet<ClientAction>
  retractReadyAt: number | null // epoch ms, end of the local retract cooldown
  chatBusyUntil: number | null // epoch ms, see shared/gomoku/pace.ts
}

// CANCELLED: leaveRoom() has called off this createRoom() or joinRoom(), nothing went wrong.
// AWAY: the place in the room was given up because the page was in the background for too long.
// ROOM_IDLE: the room has closed because nobody had played in it for too long.
export type ClientErrorCode =
  ErrorCode | 'TIMEOUT' | 'NOT_CONNECTED' | 'NETWORK_ERROR' | 'CANCELLED' | 'AWAY' | 'ROOM_IDLE'
export type ActionResult = { ok: true } | { ok: false; code: ClientErrorCode }

// One-shot events for sounds, toasts and motion. Never emitted while restoring a snapshot.
export type GomokuEvent =
  | { type: 'stone_placed'; bySelf: boolean }
  | { type: 'match_started'; selfColor: StoneColor | null }
  | { type: 'match_ended'; result: MatchResult }
  | { type: 'match_voided' } // a seated player left or timed out, the board was cleared without a result
  | { type: 'retract_requested'; requesterName: string } // the opponent is asking this player
  | { type: 'retract_answered'; agreed: boolean } // answer to this player's own request
  // This spectator became a player. Their colour is unknown in random mode, and while a finished match
  // is still on the board.
  | { type: 'seat_taken'; color: StoneColor | null }
  | { type: 'became_host' }
  | { type: 'room_lost'; code: ClientErrorCode | null } // sent back to the lobby without asking to leave
  | { type: 'signed_out' } // the session ended without the player asking for it

export interface GomokuClient {
  getState(): GomokuState
  subscribe(listener: () => void): () => void
  onEvent(listener: (event: GomokuEvent) => void): () => void
  start(): void // idempotent, survives React StrictMode's mount, unmount, mount
  dispose(): void
  resume(): void // reconnect now; after 'replaced' this takes the session back

  register(nickname: string): Promise<ActionResult>
  signOut(): Promise<ActionResult> // stays signed in when the server could not be reached

  createRoom(name: string, config?: Partial<RoomConfig>): Promise<ActionResult>
  joinRoom(roomId: string): Promise<ActionResult>
  leaveRoom(): Promise<ActionResult> // also cancels a join that is still in progress
  refreshRooms(): Promise<ActionResult>

  setReady(ready: boolean): Promise<ActionResult>
  placeStone(coord: Coord): Promise<ActionResult>
  requestRetract(): Promise<ActionResult>
  respondRetract(agree: boolean): Promise<ActionResult>
  resign(): Promise<ActionResult>
  configureRoom(changes: Partial<RoomConfig>): Promise<ActionResult>
  claimSeat(): Promise<ActionResult>
  sendChat(text: string): Promise<ActionResult>
}
