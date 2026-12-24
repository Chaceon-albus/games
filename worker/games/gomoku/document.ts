import { COMPLETED_REQUESTS_KEPT, ROOM_IDLE_LIMIT_MS } from '@shared/gomoku/limits'
import type { RoomAction, RoomConfig } from '@shared/gomoku/protocol'
import type { RoomReport, RoomSummary } from '../../contract'
import { createGame, isEmpty, isPlaying, membersOf, type GameState } from './rules'

const DOCUMENT_VERSION = 1

export interface CompletedRequest {
  readonly action: RoomAction
  readonly requestId: string
}

/** A request together with the visit that made it */
export type MemberRequest = CompletedRequest & { readonly membershipId: string }

/** Everything a room has to remember. It is stored as one value, so every change is atomic. */
export interface RoomDocument {
  readonly version: typeof DOCUMENT_VERSION
  readonly roomId: string
  readonly instanceId: number
  readonly name: string
  readonly game: GameState
  /** Grows by one with every change of the game state. */
  readonly revision: number
  /** The revision of the last change to the match itself, as opposed to presence or settings. */
  readonly matchRevision: number
  /**
   * Since when nobody has played, as of a revision. Releases without a limit do not know of it. So
   * after a rollback it can be missing, or belong to an earlier revision.
   */
  readonly idle?: { readonly since: number; readonly revision: number }
  readonly nextGeneration: number
  /** The last successful requests by membershipId, oldest first. */
  readonly completed: Readonly<Record<string, readonly CompletedRequest[]>>
  /** The lobby has yet to hear something while `acknowledged` is behind `sequence`. */
  readonly report: {
    readonly sequence: number
    readonly acknowledged: number
    /** Finished visits, kept until the lobby has acknowledged a report that names them. */
    readonly released: readonly string[]
  }
}

/** A room before its first member. */
export function createDocument(
  roomId: string,
  details: { instanceId: number; name: string; config: RoomConfig; reportSequence: number }
): RoomDocument {
  return {
    version: DOCUMENT_VERSION,
    roomId,
    instanceId: details.instanceId,
    name: details.name,
    game: createGame(details.config),
    revision: 0,
    matchRevision: 0,
    nextGeneration: 1,
    completed: {},
    report: {
      sequence: details.reportSequence,
      acknowledged: details.reportSequence,
      released: []
    }
  }
}

export function parseDocument(json: string): RoomDocument {
  const document = JSON.parse(json) as RoomDocument
  if (document.version !== DOCUMENT_VERSION) {
    // Written by another release. Failing keeps the data for that release to pick up again.
    throw new Error(`Unsupported room document version ${String(document.version)}`)
  }
  return document
}

/** The document after a change of the game state. */
export function advance(room: RoomDocument, game: GameState, now: number): RoomDocument {
  const revision = room.revision + 1
  const completed: Record<string, readonly CompletedRequest[]> = {}
  for (const { membershipId } of membersOf(game)) {
    const requests = room.completed[membershipId]
    if (requests) completed[membershipId] = requests
  }
  const next: RoomDocument = {
    ...room,
    game,
    revision,
    matchRevision: game.match === room.game.match ? room.matchRevision : revision,
    idle: { since: hasPlayed(room.game, game) ? now : (room.idle?.since ?? now), revision },
    completed
  }
  if (publicFacts(next) === publicFacts(room)) return next
  const remaining = new Set(membershipIds(next))
  return requestReport(
    next,
    membershipIds(room).filter(id => !remaining.has(id))
  )
}

/**
 * Whether everybody has the full time again: something has happened in the match, or somebody has come
 * to the table who was not there before.
 */
function hasPlayed(before: GameState, after: GameState): boolean {
  const seated = ({ host, opponent }: GameState) => [host?.membershipId, opponent?.membershipId]
  const known = seated(before)
  return (
    after.match !== before.match ||
    seated(after).some(id => id !== undefined && !known.includes(id))
  )
}

/** Whether `idle` tells the truth. Otherwise nobody knows since when the room has been idle. */
export function isIdleTimeKnown({ idle, revision }: RoomDocument): boolean {
  return idle?.revision === revision
}

/** When the room closes unless somebody plays before that. */
export function idlesUntil({ game, idle }: RoomDocument): number {
  return isEmpty(game) || !idle ? Infinity : idle.since + ROOM_IDLE_LIMIT_MS
}

/**
 * Remembers a request that succeeded. That includes one with nothing to change: sent again after a
 * lost reply, it could find something by then.
 */
export function complete(
  room: RoomDocument,
  { membershipId, action, requestId }: MemberRequest
): RoomDocument {
  const requests = [...(room.completed[membershipId] ?? []), { action, requestId }]
  return {
    ...room,
    completed: { ...room.completed, [membershipId]: requests.slice(-COMPLETED_REQUESTS_KEPT) }
  }
}

export function hasCompleted(
  room: RoomDocument,
  membershipId: string,
  { action, requestId }: CompletedRequest
): boolean {
  const requests = room.completed[membershipId] ?? []
  return requests.some(request => request.action === action && request.requestId === requestId)
}

/** A room closes when its last member is gone. It never opens again. */
export function isClosed(room: RoomDocument): boolean {
  return isEmpty(room.game)
}

// Reports to the lobby

/** Makes a new report due, which also names the given visits as over. */
export function requestReport(room: RoomDocument, released: readonly string[]): RoomDocument {
  const { report } = room
  return {
    ...room,
    report: {
      ...report,
      sequence: report.sequence + 1,
      released: [...report.released, ...released]
    }
  }
}

export function isReportPending({ report }: RoomDocument): boolean {
  return report.acknowledged < report.sequence
}

export function createReport(room: RoomDocument): RoomReport {
  return {
    roomId: room.roomId,
    instanceId: room.instanceId,
    sequence: room.report.sequence,
    closed: isClosed(room),
    summary: summarize(room),
    members: membershipIds(room),
    released: [...room.report.released]
  }
}

/** The room may have changed since the report was sent, so only what it said is settled. */
export function acknowledge(room: RoomDocument, sent: RoomReport): RoomDocument {
  const { report } = room
  return {
    ...room,
    report: {
      ...report,
      acknowledged: sent.sequence,
      released: report.released.filter(id => !sent.released.includes(id))
    }
  }
}

function summarize({ name, game }: RoomDocument): RoomSummary {
  return {
    name,
    status: isPlaying(game) ? 'playing' : 'waiting',
    playerCount: Number(game.host !== null) + Number(game.opponent !== null),
    spectatorCount: game.spectators.length,
    creatorName: game.host?.name ?? ''
  }
}

function membershipIds({ game }: RoomDocument): string[] {
  return membersOf(game).map(member => member.membershipId)
}

/** Everything the lobby is told, in a comparable form. */
function publicFacts(room: RoomDocument): string {
  return JSON.stringify([summarize(room), membershipIds(room)])
}
