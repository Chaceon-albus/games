import {
  MAX_PLAYERS_PER_ROOM,
  MAX_ROOMS,
  MAX_SPECTATORS_PER_ROOM,
  PEER_RETRY_DELAY_MS,
  RESERVATION_TTL_MS,
  SESSION_TTL_MS
} from '@shared/gomoku/limits'
import {
  CLOSE,
  lobbyClientFrameSchema,
  PROTOCOL_VERSION,
  type LobbyClientFrame,
  type LobbyRoom,
  type ServerFrame,
  type TicketRequest,
  type VerifyResponse
} from '@shared/gomoku/protocol'
import { AlarmClock } from '../alarm-clock'
import {
  getRoom,
  type PlayerProfile,
  type Redemption,
  type RedemptionRefusal,
  type RoomReport,
  type RoomReportResult
} from '../contract'
import { createCredential, createPlayerId, digestCredential } from '../credentials'
import { refuse, type Refusal } from '../refusal'
import { send, SocketObject, type Close, type Connection, type Reply } from '../socket-object'
import { LobbyStore, type Membership } from './store'

const MAX_ROOM_MEMBERS = MAX_PLAYERS_PER_ROOM + MAX_SPECTATORS_PER_ROOM

// How many rooms one alarm asks for each purpose. The rest waits for the next alarm.
const ALARM_BATCH_SIZE = 32

type EnterFrame = Extract<LobbyClientFrame, { action: 'create_room' | 'join_room' }>
type LeaveFrame = Extract<LobbyClientFrame, { action: 'leave_room' }>

/** Names the room if the player has a place there now. */
type VisitChange = { ok: true; roomId?: string } | Refusal

interface EndedSession {
  playerId: string
  /** The visit that the player's room has to be told to end. */
  membership: Membership | null
}

/**
 * The authority on who a player is and which single room they belong to.
 *
 * Pages ask for the list of rooms now and then. Those of earlier releases have a socket for it, which
 * is all that the sockets here are for.
 *
 * A membership starts as a reservation, and only a report from its room confirms it. Rooms and
 * lobby can each miss a message from the other, so whatever is waiting for an answer has a deadline
 * at which the alarm asks again.
 */
export class GomokuLobby extends SocketObject<Connection, LobbyClientFrame> {
  protected override readonly requestSchema = lobbyClientFrameSchema
  protected override readonly configAction = 'create_room'

  private readonly store = new LobbyStore(this.ctx.storage)
  private readonly clock = new AlarmClock(
    this.ctx,
    () => this.store.nextDeadline(),
    error => this.fail('Setting or handling the alarm', error)
  )
  /** The list as everybody may see it. Kept in memory, because it is asked for all the time. */
  private rooms = this.store.listRooms()

  // Calls from the Worker

  /** Starts a session and ends the previous one of the same browser, either both or neither. */
  register(
    nickname: string,
    previousToken: string | null
  ): Promise<PlayerProfile & { token: string }> {
    return this.perform('Registration', async () => {
      const token = createCredential()
      const [tokenHash, previousHash] = await Promise.all([
        digestCredential(token),
        previousToken && digestCredential(previousToken)
      ])
      const now = Date.now()
      const player = { playerId: createPlayerId(), nickname }
      const ended = this.store.transaction(() => {
        this.store.addSession(tokenHash, player, now)
        return previousHash ? this.endSession(previousHash, now) : null
      })
      this.clock.schedule(now + SESSION_TTL_MS)
      if (ended) await this.finishSignOut(ended)
      return { ...player, token }
    })
  }

  verify(token: string): Promise<VerifyResponse> {
    return this.perform('Verification', async () => {
      const tokenHash = await digestCredential(token)
      const player = this.store.useSession(tokenHash, Date.now())
      if (!player) return { valid: false }
      const membership = this.store.findMembership(player.playerId)
      const roomId = membership && membership.state !== 'releasing' ? membership.roomId : null
      return { valid: true, ...player, roomId }
    })
  }

  issueTicket(
    token: string,
    target: TicketRequest
  ): Promise<{ ok: true; ticket: string } | Refusal<'INVALID_SESSION' | 'NOT_ROOM_MEMBER'>> {
    return this.perform('Issuing a ticket', async () => {
      const ticket = createCredential()
      const [tokenHash, ticketHash] = await Promise.all([
        digestCredential(token),
        digestCredential(ticket)
      ])
      const now = Date.now()
      return this.store.transaction(() => {
        const player = this.store.useSession(tokenHash, now)
        if (!player) return refuse('INVALID_SESSION', 'No valid session')
        if (target.target === 'room') {
          return (
            this.addRoomTicket(ticketHash, player.playerId, target.roomId, now) ?? {
              ok: true,
              ticket
            }
          )
        }
        this.store.addTicket(ticketHash, player.playerId, null, now)
        return { ok: true, ticket }
      })
    })
  }

  private addRoomTicket(
    ticketHash: string,
    playerId: string,
    roomId: string,
    now: number
  ): Refusal<'NOT_ROOM_MEMBER'> | null {
    const membership = this.store.findMembership(playerId)
    if (membership?.roomId !== roomId || membership.state === 'releasing') {
      return refuse('NOT_ROOM_MEMBER', 'Not a member of this room')
    }
    this.store.addTicket(ticketHash, playerId, membership.membershipId, now)
    return null
  }

  /** Everybody in the lobby calls this every few seconds, so it only reads the session. */
  listRooms(
    token: string
  ): Promise<{ ok: true; playerId: string; rooms: LobbyRoom[] } | Refusal<'INVALID_SESSION'>> {
    return this.perform('Listing the rooms', async () => {
      const player = this.store.useSession(await digestCredential(token), Date.now())
      if (!player) return refuse('INVALID_SESSION', 'No valid session')
      // A page of an earlier release stops only if it is told that another one has taken over.
      this.closeSockets(player.playerId, CLOSE.SESSION_REPLACED)
      return { ok: true, playerId: player.playerId, rooms: this.rooms }
    })
  }

  /** Reserves a place in a room, and issues the ticket with which the player can go there at once. */
  enter(
    token: string,
    playerId: string,
    frame: EnterFrame
  ): Promise<{ ok: true; roomId: string; ticket: string } | Refusal> {
    return this.perform('Entering a room', async () => {
      const ticket = createCredential()
      const [tokenHash, ticketHash] = await Promise.all([
        digestCredential(token),
        digestCredential(ticket)
      ])
      if (this.store.useSession(tokenHash, Date.now())?.playerId !== playerId) {
        return refuse('INVALID_SESSION', 'No valid session of this player')
      }
      const change = await this.changeVisit(playerId, frame)
      if (!change.ok) return change
      const roomId = change.roomId!
      return this.store.transaction(() => {
        // A request that is sent again can be about a visit that has ended since.
        const refusal = this.addRoomTicket(ticketHash, playerId, roomId, Date.now())
        return refusal ?? { ok: true, roomId, ticket }
      })
    })
  }

  /** The way out for a player whose way into the room failed. Usually the room itself is asked. */
  leave(token: string, playerId: string, frame: LeaveFrame): Promise<{ ok: true } | Refusal> {
    return this.perform('Leaving a room', async () => {
      const tokenHash = await digestCredential(token)
      if (this.store.useSession(tokenHash, Date.now())?.playerId !== playerId) {
        return refuse('INVALID_SESSION', 'No valid session of this player')
      }
      const change = await this.changeVisit(playerId, frame)
      return change.ok ? { ok: true } : change
    })
  }

  /** Ends a session, however old it is. Does nothing for a token that has none. */
  logout(token: string): Promise<void> {
    return this.perform('Sign-out', async () => {
      const tokenHash = await digestCredential(token)
      const ended = this.store.transaction(() => this.endSession(tokenHash, Date.now()))
      if (ended) await this.finishSignOut(ended)
    })
  }

  private endSession(tokenHash: string, now: number): EndedSession | null {
    const session = this.store.findSession('token_hash', tokenHash)
    if (!session) return null
    const { playerId } = session
    this.store.deleteSession(playerId)
    return { playerId, membership: this.store.startRelease(playerId, now) }
  }

  private async finishSignOut({ playerId, membership }: EndedSession): Promise<void> {
    this.closeSockets(playerId, CLOSE.SESSION_REVOKED)
    // The session is over even if the room cannot be told now. The alarm will try again.
    if (membership) await this.release(membership)
  }

  // Calls from rooms. None of them waits for a room in turn.

  redeemRoomTicket(ticket: string, roomId: string): Promise<Redemption | RedemptionRefusal> {
    return this.perform('Redeeming a ticket', async () => {
      const ticketHash = await digestCredential(ticket)
      return this.store.transaction(() => this.redeem(ticketHash, roomId, Date.now()))
    })
  }

  private redeem(ticketHash: string, roomId: string, now: number): Redemption | RedemptionRefusal {
    const redeemed = this.store.takeTicket(ticketHash, now)
    const player = redeemed && this.store.usePlayer(redeemed.playerId, now)
    if (!redeemed?.membershipId || !player) {
      return refuse('INVALID_TICKET', 'Unknown, used or expired ticket')
    }
    const membership = this.store.findMembership(player.playerId)
    if (!membership || membership.membershipId !== redeemed.membershipId) {
      return refuse('NOT_ROOM_MEMBER', 'This visit has ended')
    }
    if (membership.roomId !== roomId) {
      return refuse('INVALID_TICKET', 'This ticket is for another room')
    }
    const { membershipId, state } = membership
    if (state === 'releasing') return refuse('NOT_ROOM_MEMBER', 'This visit has ended')
    if (state === 'reserved') {
      // The room now needs time to confirm.
      this.store.updateMembership(membership, state, now + RESERVATION_TTL_MS)
    }
    const { instanceId, name, config, reportSequence } = this.store.findRoom(roomId)!
    const room = { instanceId, name, config, reportSequence }
    return { ok: true, player, membershipId, state, room }
  }

  /** Never creates a membership: only the lobby decides who belongs to a room. */
  reportRoom(report: RoomReport): Promise<RoomReportResult> {
    return this.perform('Applying a report', () => {
      const result = this.store.transaction(() => this.applyReport(report))
      this.publishRoomList()
      return result
    })
  }

  private applyReport(report: RoomReport): RoomReportResult {
    const { roomId, instanceId, sequence, closed, summary } = report
    const room = this.store.findRoom(roomId)
    if (room?.instanceId !== instanceId) return { accepted: false, evicted: [] }
    // A late duplicate. An equal sequence is a retry whose first answer may have got lost.
    if (sequence < room.reportSequence) return { accepted: true, evicted: [] }
    if (closed) {
      this.store.deleteRoom(instanceId)
      return { accepted: true, evicted: [] }
    }

    const members = new Set(report.members)
    const released = new Set(report.released)
    const evicted = new Set(report.members)
    const ended: Membership[] = []
    for (const membership of this.store.findMembershipsOf(instanceId)) {
      const { membershipId, state } = membership
      const isPresent = members.has(membershipId)
      if (released.has(membershipId) || (state === 'confirmed' && !isPresent)) {
        ended.push(membership)
      } else if (isPresent && state !== 'releasing') {
        evicted.delete(membershipId)
        if (state === 'reserved') this.store.updateMembership(membership, 'confirmed', null)
      }
    }
    this.store.applySummary(instanceId, sequence, summary, Date.now())
    this.store.deleteMemberships(ended)
    return { accepted: true, evicted: [...evicted] }
  }

  // Sockets

  protected override async authenticate(
    ws: WebSocket,
    connectionId: string,
    ticket: string
  ): Promise<void> {
    const ticketHash = await digestCredential(ticket)
    if (!this.isAuthenticating(ws)) return
    const now = Date.now()
    const redeemed = this.store.takeTicket(ticketHash, now)
    const player = redeemed && this.store.usePlayer(redeemed.playerId, now)
    if (!player || redeemed.membershipId !== null) {
      const refusal = refuse('INVALID_TICKET', 'Unknown, used or expired ticket')
      return this.reject(ws, CLOSE.UNAUTHORIZED, refusal)
    }
    const { playerId, nickname } = player
    this.closeSockets(playerId, CLOSE.SESSION_REPLACED)
    this.establish(ws, connectionId, { playerId })
    send(ws, {
      type: 'authenticated',
      data: { protocolVersion: PROTOCOL_VERSION, connectionId, playerId, nickname, room: null }
    })
    send(ws, this.roomListFrame)
  }

  /** A superseded socket is closed at once, so every established one is current. */
  protected override isCurrent(): boolean {
    return true
  }

  protected override handleRequest(
    ws: WebSocket,
    { playerId }: Connection,
    frame: LobbyClientFrame
  ): Reply | Promise<Reply> {
    if (!this.store.usePlayer(playerId, Date.now())) {
      return {
        ...refuse('INVALID_SESSION', 'The session has expired'),
        followUp: () => this.disconnect(ws, CLOSE.SESSION_REVOKED)
      }
    }
    if (frame.action !== 'list_rooms') {
      return this.changeVisit(playerId, frame, () => this.isEstablished(ws))
    }
    send(ws, this.roomListFrame)
    return { ok: true }
  }

  // Visits

  /**
   * Begins or ends a visit, and does so once however often the request is sent. If it had to wait, it
   * goes on only if `isStillWanted`.
   */
  private async changeVisit(
    playerId: string,
    frame: EnterFrame | LeaveFrame,
    isStillWanted: () => boolean = () => true
  ): Promise<VisitChange> {
    const now = Date.now()
    const completed = this.store.findCompleted(playerId, frame)
    if (completed) return { ok: true, roomId: completed.roomId ?? undefined }
    // A request that is sent again must not be refused for coming too soon.
    const isAllowed =
      this.limiter.wasAllowedLast(playerId, frame) || this.limiter.allowAction(playerId, frame, now)
    if (!isAllowed) return refuse('RATE_LIMITED', 'Too soon after the last such action')
    return frame.action === 'leave_room'
      ? this.leaveRoom(playerId, frame, now)
      : this.enterRoom(playerId, frame, isStillWanted)
  }

  private async enterRoom(
    playerId: string,
    frame: EnterFrame,
    isStillWanted: () => boolean
  ): Promise<VisitChange> {
    const previous = this.store.findMembership(playerId)
    if (previous?.state === 'releasing') {
      await this.release(previous)
      // Another tab may have taken over, and the player may have signed out. The reply goes nowhere.
      if (!isStillWanted()) return refuse('INVALID_SESSION', 'The connection has ended')
    }
    const now = Date.now()
    // Anything may have happened in the meantime, so everything is checked here.
    const change = this.store.transaction(() => this.reserve(playerId, frame, now))
    if (change.ok) this.clock.schedule(now + RESERVATION_TTL_MS)
    return change
  }

  /** Reserves a place for the player, which their arrival in the room will confirm. */
  private reserve(playerId: string, frame: EnterFrame, now: number): VisitChange {
    const completed = this.store.findCompleted(playerId, frame)
    if (completed) return { ok: true, roomId: completed.roomId ?? undefined }
    const player = this.store.usePlayer(playerId, now)
    if (!player) return refuse('INVALID_SESSION', 'The session has expired')

    const expiresAt = now + RESERVATION_TTL_MS
    const membership = this.store.findMembership(playerId)
    let roomId: string
    if (membership?.state === 'releasing') {
      return refuse('ROOM_UNAVAILABLE', 'The previous room cannot be left at the moment')
    } else if (membership) {
      if (frame.action === 'create_room' || frame.data.roomId !== membership.roomId) {
        return refuse('ALREADY_IN_ROOM', 'Already in a room')
      }
      roomId = membership.roomId
      if (membership.state === 'reserved') {
        this.store.updateMembership(membership, 'reserved', expiresAt)
      }
    } else if (frame.action === 'create_room') {
      if (this.store.countRooms() >= MAX_ROOMS) {
        return refuse('ROOM_LIMIT_REACHED', 'Too many rooms')
      }
      const { name, config } = frame.data
      const room = this.store.addRoom(name, config, player.nickname, now)
      roomId = room.roomId
      this.store.addMembership(playerId, room, expiresAt)
    } else {
      const room = this.store.findRoom(frame.data.roomId)
      if (!room?.isListed) return refuse('ROOM_NOT_FOUND', 'No such room')
      if (this.store.findMembershipsOf(room.instanceId).length >= MAX_ROOM_MEMBERS) {
        return refuse('ROOM_CAPACITY_REACHED', 'The room is full')
      }
      roomId = room.roomId
      this.store.addMembership(playerId, room, expiresAt)
    }
    this.store.addCompleted(playerId, frame, roomId, now)
    return { ok: true, roomId }
  }

  private async leaveRoom(playerId: string, frame: LeaveFrame, now: number): Promise<VisitChange> {
    const membership = this.store.transaction(() => {
      const membership = this.store.startRelease(playerId, now)
      // For the lobby the visit is over from here on. If the request comes again, the player may
      // have moved on to another visit, which it must not touch.
      if (membership) this.store.addCompleted(playerId, frame, null, now)
      return membership
    })
    if (!membership) return refuse('NOT_ROOM_MEMBER', 'Not in a room')
    if (!(await this.release(membership))) {
      return refuse('ROOM_UNAVAILABLE', 'The room cannot be reached at the moment')
    }
    return { ok: true }
  }

  private closeSockets(playerId: string, close: Close): void {
    for (const { ws, connection } of this.openSockets()) {
      if (connection.playerId === playerId) this.disconnect(ws, close)
    }
  }

  private get roomListFrame(): ServerFrame {
    return { type: 'room_list', data: this.rooms }
  }

  private publishRoomList(): void {
    const rooms = this.store.listRooms()
    if (JSON.stringify(rooms) === JSON.stringify(this.rooms)) return
    this.rooms = rooms
    for (const { ws } of this.openSockets()) send(ws, this.roomListFrame)
  }

  // Memberships that wait for an answer from their room

  /**
   * Tells the room that a visit is over, which the lobby has decided already. The place counts as
   * taken until that has worked. If it does not, the alarm tries again.
   */
  private async release(membership: Membership): Promise<boolean> {
    const { playerId, roomId, instanceId, membershipId, expiresAt } = membership
    this.clock.schedule(expiresAt!)
    try {
      const isSignedOut = this.store.findSession('player_id', playerId) === null
      await getRoom(roomId).releaseMember({ instanceId, membershipId, isSignedOut })
      this.store.transaction(() => this.store.deleteMemberships([membership]))
    } catch (error) {
      this.postpone(membership, error)
      return false
    }
    this.publishRoomList()
    return true
  }

  /** The room may have admitted the player while the lobby missed the report, so it has to ask. */
  private async reconcile(membership: Membership): Promise<void> {
    const { roomId, instanceId, membershipId } = membership
    try {
      const isMember = await getRoom(roomId).hasMember({ instanceId, membershipId })
      this.store.transaction(() => {
        if (!this.store.isUnchanged(membership)) return
        if (isMember) this.store.updateMembership(membership, 'confirmed', null)
        else this.store.deleteMemberships([membership])
      })
    } catch (error) {
      return this.postpone(membership, error)
    }
    this.publishRoomList()
  }

  private postpone(membership: Membership, error: unknown): void {
    this.fail('Settling a membership with its room', error)
    if (!this.store.isUnchanged(membership)) return
    const expiresAt = Date.now() + PEER_RETRY_DELAY_MS
    this.store.updateMembership(membership, membership.state, expiresAt)
    this.clock.schedule(expiresAt)
  }

  // Upkeep

  /** An alarm can get lost, for example while the daily quota is used up. */
  protected override checkState(): void {
    this.clock.check()
  }

  override alarm(): Promise<void> {
    return this.clock.handle(async () => {
      this.prepare()
      const now = Date.now()
      this.sweep(now)
      const outcomes = await Promise.allSettled([
        ...this.store
          .findDueMemberships(now, ALARM_BATCH_SIZE)
          .map(due => (due.state === 'releasing' ? this.release(due) : this.reconcile(due))),
        ...this.store.findSilentRooms(now, ALARM_BATCH_SIZE).map(room => this.checkSilent(room))
      ])
      const failure = outcomes.find(outcome => outcome.status === 'rejected')
      if (failure) throw failure.reason
    })
  }

  private sweep(now: number): void {
    const idlePlayers = this.store.transaction(() => {
      this.store.deleteExpiredTickets(now)
      const playerIds = this.store.findIdlePlayers(now)
      for (const playerId of playerIds) this.store.deleteSession(playerId)
      return playerIds
    })
    for (const playerId of idlePlayers) this.closeSockets(playerId, CLOSE.SESSION_REVOKED)
  }

  /**
   * A room that lost its alarm and has no visitors would stay listed for ever. Asking it is an event
   * that makes it look after itself again.
   */
  private async checkSilent(
    room: ReturnType<LobbyStore['findSilentRooms']>[number]
  ): Promise<void> {
    let isAlive = true
    try {
      isAlive = await getRoom(room.roomId).checkIn({ instanceId: room.instanceId })
    } catch (error) {
      // Counts as a sign of life. The next check follows in a few hours.
      this.fail('Call to a silent room', error)
    }
    this.store.transaction(() => this.store.settleSilentRoom(room, isAlive, Date.now()))
    this.publishRoomList()
  }
}
