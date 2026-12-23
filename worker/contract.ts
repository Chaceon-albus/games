// What the lobby and the rooms tell each other. Calls go both ways, so neither side may answer a call
// from the other by first calling back.
//
// Both name a visit by its membershipId and never by the player: a player can leave a room and
// return within milliseconds, and a late message about the first visit must not touch the second.
import type { RoomConfig, RoomStatus } from '@shared/gomoku/protocol'
import { exports } from 'cloudflare:workers'
import type { Refusal } from './refusal'

export interface PlayerProfile {
  playerId: string
  nickname: string
}

/** One visit to one room. A newer room with the same code has a higher instanceId. */
export interface Visit {
  instanceId: number
  membershipId: string
}

export interface MemberRelease extends Visit {
  /** Whether the player signed out, rather than only leaving the room. */
  isSignedOut: boolean
}

export interface Redemption {
  ok: true
  player: PlayerProfile
  membershipId: string
  state: 'reserved' | 'confirmed'
  room: {
    instanceId: number
    name: string
    config: RoomConfig
    /** The last report the lobby has applied. A room that lost its state has to count on from it. */
    reportSequence: number
  }
}

export type RedemptionRefusal = Refusal<'INVALID_TICKET' | 'NOT_ROOM_MEMBER'>

export interface RoomSummary {
  name: string
  status: RoomStatus
  playerCount: number
  spectatorCount: number
  creatorName: string
}

/** The whole public state of a room rather than a change to it, so a repeated report is harmless. */
export interface RoomReport {
  roomId: string
  instanceId: number
  /** Increases whenever anything else in the report changes. */
  sequence: number
  closed: boolean
  summary: RoomSummary
  /** The membershipIds of everyone who holds a place, including members in their grace period. */
  members: string[]
  /** The membershipIds that left or were refused since the last acknowledged report. */
  released: string[]
}

export interface RoomReportResult {
  /** False when the lobby does not know this room instance, which must then close itself. */
  accepted: boolean
  /** The membershipIds that have no place in the room any more. */
  evicted: string[]
}

export function getLobby() {
  return exports.GomokuLobby.getByName('lobby')
}

export function getRoom(roomId: string) {
  return exports.GomokuRoom.getByName(roomId)
}
