import {
  COMPLETED_REQUESTS_KEPT,
  MAX_PLAYERS_PER_ROOM,
  MAX_SPECTATORS_PER_ROOM,
  ROOM_CHECK_IN_INTERVAL_MS,
  SESSION_REFRESH_INTERVAL_MS,
  SESSION_TTL_MS,
  TICKET_TTL_MS
} from '@shared/gomoku/limits'
import type { LobbyAction, LobbyRoom, RoomConfig, RoomStatus } from '@shared/gomoku/protocol'
import type { PlayerProfile, RoomSummary } from '../contract'
import { createRoomCode } from '../credentials'

export interface Membership {
  playerId: string
  membershipId: string
  instanceId: number
  roomId: string
  /**
   * `reserved` until the room confirms that the player arrived. `releasing` from the moment the
   * visit is over for the lobby until the room knows, which is final.
   */
  state: 'reserved' | 'confirmed' | 'releasing'
  /** When to ask the room about it, unless something happens before. Null once confirmed. */
  expiresAt: number | null
}

export interface RoomRecord {
  instanceId: number
  roomId: string
  name: string
  config: RoomConfig
  reportSequence: number
}

interface CompletedRequest {
  action: LobbyAction
  requestId: string
}

/**
 * The tables of the lobby. All methods are synchronous, and callers combine them in `transaction`.
 *
 * The daily quota counts every written row and index entry, so there is an index only where a table
 * can grow large. Rooms and memberships stay small enough to be scanned.
 */
export class LobbyStore {
  private readonly sql: SqlStorage

  constructor(private readonly storage: DurableObjectStorage) {
    this.sql = storage.sql
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        player_id TEXT NOT NULL UNIQUE,
        nickname TEXT NOT NULL,
        last_seen_at INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS tickets (
        ticket_hash TEXT PRIMARY KEY,
        player_id TEXT NOT NULL,
        membership_id TEXT, -- NULL for a ticket to the lobby itself
        expires_at INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS rooms (
        instance_id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        config TEXT NOT NULL,
        status TEXT NOT NULL,
        player_count INTEGER NOT NULL,
        spectator_count INTEGER NOT NULL,
        creator_name TEXT NOT NULL,
        report_sequence INTEGER NOT NULL,
        reported_at INTEGER NOT NULL,
        listed INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memberships (
        player_id TEXT PRIMARY KEY,
        membership_id TEXT NOT NULL,
        instance_id INTEGER NOT NULL,
        state TEXT NOT NULL,
        expires_at INTEGER
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS completed_requests (
        player_id TEXT NOT NULL,
        action TEXT NOT NULL,
        request_id TEXT NOT NULL,
        room_id TEXT,
        completed_at INTEGER NOT NULL,
        PRIMARY KEY (player_id, action, request_id)
      ) WITHOUT ROWID;
    `)
  }

  /** Runs all of it or, if it throws, none of it. */
  transaction<T>(run: () => T): T {
    return this.storage.transactionSync(run)
  }

  // Sessions

  addSession(tokenHash: string, { playerId, nickname }: PlayerProfile, now: number): void {
    this.sql.exec(
      'INSERT INTO sessions (token_hash, player_id, nickname, last_seen_at) VALUES (?, ?, ?, ?)',
      tokenHash,
      playerId,
      nickname,
      now
    )
  }

  /** Finds the player behind a token and counts as a sign of life from them. */
  useSession(tokenHash: string, now: number): PlayerProfile | null {
    const session = this.first<{ playerId: string; nickname: string; lastSeenAt: number }>(
      `SELECT player_id AS playerId, nickname, last_seen_at AS lastSeenAt
       FROM sessions WHERE token_hash = ?`,
      tokenHash
    )
    if (!session) return null
    const { playerId, nickname, lastSeenAt } = session
    if (lastSeenAt <= now - SESSION_TTL_MS && !this.findMembership(playerId)) return null
    this.refreshSession(playerId, now)
    return { playerId, nickname }
  }

  findPlayer(playerId: string): PlayerProfile | null {
    return this.first<{ playerId: string; nickname: string }>(
      'SELECT player_id AS playerId, nickname FROM sessions WHERE player_id = ?',
      playerId
    )
  }

  /** Deletes a session and everything that is only valid together with it, except a membership. */
  deleteSession(playerId: string): void {
    this.sql.exec('DELETE FROM sessions WHERE player_id = ?', playerId)
    this.sql.exec('DELETE FROM tickets WHERE player_id = ?', playerId)
    this.sql.exec('DELETE FROM completed_requests WHERE player_id = ?', playerId)
  }

  /** Whoever is in a room is not idle, however long ago their last request to the lobby was. */
  findIdlePlayers(now: number): string[] {
    return this.sql
      .exec<{ playerId: string }>(
        `SELECT player_id AS playerId FROM sessions WHERE last_seen_at <= ?
         AND player_id NOT IN (SELECT player_id FROM memberships)`,
        now - SESSION_TTL_MS
      )
      .toArray()
      .map(row => row.playerId)
  }

  private refreshSession(playerId: string, now: number): void {
    this.sql.exec(
      'UPDATE sessions SET last_seen_at = ? WHERE player_id = ? AND last_seen_at <= ?',
      now,
      playerId,
      now - SESSION_REFRESH_INTERVAL_MS
    )
  }

  // Tickets

  addTicket(ticketHash: string, playerId: string, membershipId: string | null, now: number): void {
    this.deleteExpiredTickets(now)
    this.sql.exec(
      `INSERT INTO tickets (ticket_hash, player_id, membership_id, expires_at)
       VALUES (?, ?, ?, ?)`,
      ticketHash,
      playerId,
      membershipId,
      now + TICKET_TTL_MS
    )
  }

  /** Uses up a ticket. One that has expired is as good as none. */
  takeTicket(
    ticketHash: string,
    now: number
  ): { playerId: string; membershipId: string | null } | null {
    const ticket = this.first<{
      playerId: string
      membershipId: string | null
      expiresAt: number
    }>(
      `DELETE FROM tickets WHERE ticket_hash = ?
       RETURNING player_id AS playerId, membership_id AS membershipId, expires_at AS expiresAt`,
      ticketHash
    )
    return ticket && ticket.expiresAt > now ? ticket : null
  }

  deleteExpiredTickets(now: number): void {
    this.sql.exec('DELETE FROM tickets WHERE expires_at <= ?', now)
  }

  // Rooms

  /** Adds a room under a random free code. It stays unlisted until its first report. */
  addRoom(name: string, config: RoomConfig, creatorName: string, now: number): RoomRecord {
    let roomId = createRoomCode()
    while (this.findRoom(roomId)) roomId = createRoomCode()
    const { instanceId } = this.sql
      .exec<{ instanceId: number }>(
        `INSERT INTO rooms (room_id, name, config, status, player_count, spectator_count,
           creator_name, report_sequence, reported_at, listed)
         VALUES (?, ?, ?, 'waiting', 0, 0, ?, 0, ?, 0)
         RETURNING instance_id AS instanceId`,
        roomId,
        name,
        JSON.stringify(config),
        creatorName,
        now
      )
      .one()
    return { instanceId, roomId, name, config, reportSequence: 0 }
  }

  findRoom(roomId: string): (RoomRecord & { isListed: boolean }) | null {
    const row = this.first<{
      instanceId: number
      name: string
      config: string
      reportSequence: number
      listed: number
    }>(
      `SELECT instance_id AS instanceId, name, config, report_sequence AS reportSequence, listed
       FROM rooms WHERE room_id = ?`,
      roomId
    )
    if (!row) return null
    const { listed, config, ...room } = row
    return { ...room, roomId, config: JSON.parse(config) as RoomConfig, isListed: listed === 1 }
  }

  countRooms(): number {
    return this.sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM rooms').one().count
  }

  listRooms(): LobbyRoom[] {
    const rows = this.sql.exec<{
      id: string
      name: string
      status: RoomStatus
      playerCount: number
      spectatorCount: number
      creatorName: string
    }>(
      `SELECT room_id AS id, name, status, player_count AS playerCount,
         spectator_count AS spectatorCount, creator_name AS creatorName
       FROM rooms WHERE listed = 1 ORDER BY room_id`
    )
    return rows.toArray().map(row => ({
      ...row,
      maxPlayers: MAX_PLAYERS_PER_ROOM,
      maxSpectators: MAX_SPECTATORS_PER_ROOM
    }))
  }

  applySummary(instanceId: number, sequence: number, summary: RoomSummary, now: number): void {
    this.sql.exec(
      `UPDATE rooms SET name = ?, status = ?, player_count = ?, spectator_count = ?,
         creator_name = ?, report_sequence = ?, reported_at = ?, listed = 1
       WHERE instance_id = ?`,
      summary.name,
      summary.status,
      summary.playerCount,
      summary.spectatorCount,
      summary.creatorName,
      sequence,
      now,
      instanceId
    )
  }

  findSilentRooms(
    now: number,
    limit: number
  ): { instanceId: number; roomId: string; reportedAt: number }[] {
    return this.sql
      .exec<{ instanceId: number; roomId: string; reportedAt: number }>(
        `SELECT instance_id AS instanceId, room_id AS roomId, reported_at AS reportedAt
         FROM rooms WHERE reported_at <= ? ORDER BY reported_at LIMIT ?`,
        now - ROOM_CHECK_IN_INTERVAL_MS,
        limit
      )
      .toArray()
  }

  /** Records what became of a silent room, unless it has reported in the meantime. */
  settleSilentRoom(
    { instanceId, reportedAt }: { instanceId: number; reportedAt: number },
    isAlive: boolean,
    now: number
  ): void {
    const { rowsWritten } = this.sql.exec(
      'UPDATE rooms SET reported_at = ? WHERE instance_id = ? AND reported_at = ?',
      now,
      instanceId,
      reportedAt
    )
    if (rowsWritten > 0 && !isAlive) this.deleteRoom(instanceId)
  }

  /** Deletes a room and ends every visit to it. */
  deleteRoom(instanceId: number): void {
    this.deleteMemberships(this.findMembershipsOf(instanceId))
    this.sql.exec('DELETE FROM rooms WHERE instance_id = ?', instanceId)
  }

  // Memberships

  addMembership(
    playerId: string,
    { instanceId, roomId }: RoomRecord,
    expiresAt: number
  ): Membership {
    const membershipId = crypto.randomUUID()
    this.sql.exec(
      `INSERT INTO memberships (player_id, membership_id, instance_id, state, expires_at)
       VALUES (?, ?, ?, 'reserved', ?)`,
      playerId,
      membershipId,
      instanceId,
      expiresAt
    )
    return { playerId, membershipId, instanceId, roomId, state: 'reserved', expiresAt }
  }

  findMembership(playerId: string): Membership | null {
    return this.selectMemberships('WHERE player_id = ?', playerId)[0] ?? null
  }

  findMembershipsOf(instanceId: number): Membership[] {
    return this.selectMemberships('WHERE instance_id = ?', instanceId)
  }

  findDueMemberships(now: number, limit: number): Membership[] {
    return this.selectMemberships('WHERE expires_at <= ? ORDER BY expires_at LIMIT ?', now, limit)
  }

  /** Whether a membership is still exactly as it was read, for a decision based on that. */
  isUnchanged(membership: Membership): boolean {
    const current = this.findMembership(membership.playerId)
    return (
      current?.membershipId === membership.membershipId &&
      current.state === membership.state &&
      current.expiresAt === membership.expiresAt
    )
  }

  updateMembership(
    { playerId, membershipId }: Membership,
    state: Membership['state'],
    expiresAt: number | null
  ): void {
    this.sql.exec(
      'UPDATE memberships SET state = ?, expires_at = ? WHERE player_id = ? AND membership_id = ?',
      state,
      expiresAt,
      playerId,
      membershipId
    )
  }

  /** Ends visits, and with the last visit to a room the room itself. */
  deleteMemberships(memberships: readonly Membership[]): void {
    const now = Date.now()
    for (const { playerId, membershipId } of memberships) {
      this.sql.exec(
        'DELETE FROM memberships WHERE player_id = ? AND membership_id = ?',
        playerId,
        membershipId
      )
      // The time in the room was no idle time.
      this.refreshSession(playerId, now)
    }
    for (const instanceId of new Set(memberships.map(membership => membership.instanceId))) {
      this.sql.exec(
        `DELETE FROM rooms WHERE instance_id = ?
         AND NOT EXISTS (SELECT 1 FROM memberships WHERE instance_id = ?)`,
        instanceId,
        instanceId
      )
    }
  }

  private selectMemberships(condition: string, ...bindings: (string | number)[]): Membership[] {
    return this.sql
      .exec<{
        playerId: string
        membershipId: string
        instanceId: number
        roomId: string
        state: Membership['state']
        expiresAt: number | null
      }>(
        `SELECT player_id AS playerId, membership_id AS membershipId, instance_id AS instanceId,
           room_id AS roomId, state, expires_at AS expiresAt
         FROM memberships JOIN rooms USING (instance_id) ${condition}`,
        ...bindings
      )
      .toArray()
  }

  // Completed requests

  findCompleted(
    playerId: string,
    { action, requestId }: CompletedRequest
  ): { roomId: string | null } | null {
    return this.first<{ roomId: string | null }>(
      `SELECT room_id AS roomId FROM completed_requests
       WHERE player_id = ? AND action = ? AND request_id = ?`,
      playerId,
      action,
      requestId
    )
  }

  addCompleted(
    playerId: string,
    { action, requestId }: CompletedRequest,
    roomId: string | null,
    now: number
  ): void {
    this.sql.exec(
      `INSERT INTO completed_requests (player_id, action, request_id, room_id, completed_at)
       VALUES (?, ?, ?, ?, ?)`,
      playerId,
      action,
      requestId,
      roomId,
      now
    )
    this.sql.exec(
      `DELETE FROM completed_requests WHERE player_id = ? AND action = ? AND request_id IN (
         SELECT request_id FROM completed_requests WHERE player_id = ? AND action = ?
         ORDER BY completed_at DESC LIMIT -1 OFFSET ?)`,
      playerId,
      action,
      playerId,
      action,
      COMPLETED_REQUESTS_KEPT
    )
  }

  // Upkeep

  /** The earliest time at which something expires or a room has been silent for too long. */
  nextDeadline(): number | null {
    return this.sql
      .exec<{ at: number | null }>(
        `SELECT MIN(at) AS at FROM (
           SELECT MIN(expires_at) AS at FROM memberships
           UNION ALL SELECT MIN(reported_at) + ? FROM rooms
           UNION ALL SELECT MIN(last_seen_at) + ? FROM sessions
             WHERE player_id NOT IN (SELECT player_id FROM memberships))`,
        ROOM_CHECK_IN_INTERVAL_MS,
        SESSION_TTL_MS
      )
      .one().at
  }

  private first<T extends Record<string, SqlStorageValue>>(
    query: string,
    ...bindings: SqlStorageValue[]
  ): T | null {
    return this.sql.exec<T>(query, ...bindings).toArray()[0] ?? null
  }
}
