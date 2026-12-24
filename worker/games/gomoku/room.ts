import {
  DISCONNECT_GRACE_MS,
  MIN_AUDIT_INTERVAL_MS,
  PEER_RETRY_DELAY_MS,
  SOCKET_SILENCE_TIMEOUT_MS,
  WAITING_AUDIT_INTERVAL_MS
} from '@shared/gomoku/limits'
import { chatPace } from '@shared/gomoku/pace'
import {
  CLOSE,
  PROTOCOL_VERSION,
  roomClientFrameSchema,
  type ChatMessage,
  type RoomClientFrame,
  type ServerFrame
} from '@shared/gomoku/protocol'
import { AlarmClock } from '../../alarm-clock'
import {
  getLobby,
  type MemberRelease,
  type Redemption,
  type RedemptionRefusal,
  type Visit
} from '../../contract'
import { refuse, type Refusal } from '../../refusal'
import { send, SocketObject, type Close, type Connection, type Reply } from '../../socket-object'
import {
  acknowledge,
  advance,
  complete,
  createDocument,
  createReport,
  hasCompleted,
  idlesUntil,
  isClosed,
  isIdleTimeKnown,
  isReportPending,
  parseDocument,
  requestReport,
  type MemberRequest,
  type RoomDocument
} from './document'
import { describeEvent } from './messages'
import {
  answerRetract,
  checkChat,
  claimSeat,
  configure,
  connect,
  disconnectMembers,
  findMember,
  hasSeat,
  isPlaying,
  membersOf,
  placeStone,
  removeMembers,
  requestRetract,
  resign,
  setReady,
  type Change,
  type GameEvent,
  type GameState,
  type Member,
  type Transition
} from './rules'
import { createSnapshots } from './snapshot'

const IDLE_TIMEOUT: Close = { code: 1001, reason: 'idle_timeout' }

/**
 * A socket is current while its generation is the one of its member. The instance belongs to it,
 * because a newer room with the same code counts its generations from one again.
 */
interface RoomConnection extends Connection {
  readonly instanceId: number
  readonly generation: number
}

type MatchFrame = Extract<RoomClientFrame, { data: { matchId: string } }>
type ChatFrame = Extract<RoomClientFrame, { action: 'send_chat' }>
type LeaveFrame = Extract<RoomClientFrame, { action: 'leave_room' }>

/** By membershipId. An end is final, so it replaces the news that a visit goes on elsewhere. */
type VisitNews = Map<string, 'ended' | 'superseded'>

/**
 * One room: admission, seats, spectators, settings, matches, deadlines and broadcasts.
 *
 * Every change is one synchronous block that derives the next document, writes it, and only then
 * assigns it and tells the sockets. Storage stays untouched until a valid ticket has been redeemed,
 * because anyone can open a socket to any room code.
 */
export class GomokuRoom extends SocketObject<RoomConnection, RoomClientFrame> {
  protected override readonly requestSchema = roomClientFrameSchema
  protected override readonly configAction = 'configure_room'

  private readonly clock = new AlarmClock(
    this.ctx,
    () => this.nextDeadline(),
    error => this.fail('Setting or handling the alarm', error)
  )
  private room: RoomDocument | null = this.load()
  /** The newest room that has ended while this object was in memory. */
  private lastClosedInstanceId = 0
  /**
   * One map for every ticket that is being redeemed. It collects what happens to visits by the time
   * the lobby's answer about the ticket arrives, because the answer may be out of date: they have
   * ended, whoever ended them, or go on with a socket whose ticket is newer. Memory is enough: the
   * pending admission would not survive this object either.
   */
  private readonly redemptions = new Set<VisitNews>()
  private reporting: Promise<void> | null = null
  /** When to try again after the lobby could not be reached. Of interest while a report is due. */
  private reportRetryAt: number | null = null

  // Admission

  protected override async authenticate(
    ws: WebSocket,
    connectionId: string,
    ticket: string
  ): Promise<void> {
    const earlier = [...this.redemptions]
    const news: VisitNews = new Map()
    this.redemptions.add(news)
    // The lobby may not have heard of the end of these yet.
    this.rememberEnded(this.room?.report.released ?? [])
    let redemption: Redemption | RedemptionRefusal
    try {
      redemption = await getLobby().redeemRoomTicket(ticket, this.roomId)
      // Anything may have happened since: the socket closed, the room closed, or the same player got
      // in on another socket. A deadline that has passed ends its visit only now.
      this.prepare()
    } finally {
      this.redemptions.delete(news)
    }
    if (!this.isAuthenticating(ws)) return
    if (!redemption.ok) {
      const isTicketBad = redemption.code === 'INVALID_TICKET'
      const close = isTicketBad ? CLOSE.UNAUTHORIZED : CLOSE.ROOM_UNAVAILABLE
      return this.reject(ws, close, redemption)
    }
    const { membershipId } = redemption
    if (news.get(membershipId) === 'superseded') {
      return this.disconnect(ws, CLOSE.SESSION_REPLACED)
    }
    const refusal = news.has(membershipId)
      ? refuse('NOT_ROOM_MEMBER', 'This visit has ended')
      : this.admit(ws, connectionId, redemption)
    if (!refusal) {
      // Their answers are still to come, but this socket has the newer ticket.
      for (const older of earlier) older.set(membershipId, 'superseded')
      return
    }
    // The client will ask the lobby where it belongs, so the lobby should know first.
    await this.flushReport()
    this.reject(ws, CLOSE.ROOM_UNAVAILABLE, refusal)
  }

  private admit(
    ws: WebSocket,
    connectionId: string,
    { player, membershipId, state, room: details }: Redemption
  ): Refusal | null {
    const { instanceId } = details
    if (instanceId <= this.lastClosedInstanceId || instanceId < (this.room?.instanceId ?? 0)) {
      return refuse('ROOM_UNAVAILABLE', 'The room has closed')
    }
    // The lobby gave the code to a newer room, so it has already written off the stored one.
    if (this.room && this.room.instanceId < instanceId) this.abandonRoom()
    const stored = this.room
    if (stored && isClosed(stored)) return refuse('ROOM_UNAVAILABLE', 'The room has closed')

    const { playerId, nickname } = player
    const member = stored && this.findVisitor(membershipId)
    if (stored && !member && state === 'confirmed') {
      this.save(requestReport(stored, [membershipId]))
      return refuse('NOT_ROOM_MEMBER', 'This visit has ended')
    }

    const room = stored ?? createDocument(this.roomId, details)
    const generation = room.nextGeneration
    const change = connect(room.game, { membershipId, playerId, name: nickname }, generation)
    if (!change.ok) {
      if (stored) this.save(requestReport(stored, [membershipId]))
      return change
    }

    // Clients change their socket every few minutes, and that looks the same to everybody else.
    const isUnnoticed = member?.offlineUntil === null
    const next = isUnnoticed
      ? { ...room, game: change.state }
      : advance(room, change.state, Date.now())
    this.save({ ...next, nextGeneration: generation + 1 })
    // A player acts through one socket at a time, whichever visit an older one belongs to.
    const superseded = this.openSockets().filter(socket => socket.connection.playerId === playerId)
    this.establish(ws, connectionId, { playerId, instanceId, generation })
    for (const socket of superseded) this.disconnect(socket.ws, CLOSE.SESSION_REPLACED)
    const { role } = findMember(change.state, playerId)!
    send(ws, {
      type: 'authenticated',
      data: {
        protocolVersion: PROTOCOL_VERSION,
        connectionId,
        playerId,
        nickname,
        room: { roomId: this.roomId, role, resumed: member !== null }
      }
    })
    if (isUnnoticed) send(ws, createSnapshots(this.room!)(playerId))
    else this.announce(change.events)
    this.reportSoon()
    return null
  }

  // Requests

  protected override isCurrent({ playerId, instanceId, generation }: RoomConnection): boolean {
    if (this.room?.instanceId !== instanceId) return false
    const member = findMember(this.room.game, playerId)?.member
    return member?.generation === generation && member.offlineUntil === null
  }

  protected override handleRequest(
    ws: WebSocket,
    { playerId }: RoomConnection,
    frame: RoomClientFrame
  ): Reply | Promise<Reply> {
    const room = this.room!
    const { membershipId } = findMember(room.game, playerId)!.member
    const now = Date.now()
    if (hasCompleted(room, membershipId, frame)) return { ok: true }
    if (frame.action === 'send_chat') return this.chat(ws, playerId, frame, now)
    if (!this.limiter.allowAction(playerId, frame, now)) {
      return refuse('RATE_LIMITED', 'Too soon after the last such action')
    }

    if (frame.action === 'leave_room') return this.leave(ws, playerId)
    if (isMatchFrame(frame)) {
      if (!hasSeat(room.game, playerId)) {
        return refuse('PERMISSION_DENIED', 'Only the players of a match can do this')
      }
      if (isStale(room, frame)) {
        const snapshot = createSnapshots(room)(playerId)
        return {
          ...refuse('STALE_STATE', 'The match has moved on'),
          followUp: () => send(ws, snapshot)
        }
      }
    }

    const change = this.transition(playerId, frame, now)
    if (!change.ok) return change
    const { action, requestId } = frame
    const request = { membershipId, action, requestId }
    if (change.state === room.game) this.save(complete(room, request))
    else this.commit(change, { request })
    return { ok: true }
  }

  private transition(
    playerId: string,
    frame: Exclude<RoomClientFrame, ChatFrame | LeaveFrame>,
    now: number
  ): Transition {
    const { game } = this.room!
    switch (frame.action) {
      case 'toggle_ready':
        return setReady(game, playerId, frame.data.ready, {
          id: crypto.randomUUID(),
          isHostBlack: crypto.getRandomValues(new Uint8Array(1))[0]! % 2 === 0
        })
      case 'place_stone':
        return placeStone(game, playerId, frame.data)
      case 'request_retract':
        return requestRetract(game, playerId, now)
      case 'retract_respond':
        return answerRetract(game, playerId, frame.data.agree)
      case 'resign':
        return resign(game, playerId)
      case 'configure_room':
        return configure(game, playerId, frame.data.config)
      case 'claim_seat':
        return claimSeat(game, playerId)
    }
  }

  private async leave(ws: WebSocket, playerId: string): Promise<Reply> {
    this.commit(removeMembers(this.room!.game, [playerId], 'left'))
    // The client will ask the lobby where it belongs, so the lobby should know first.
    await this.flushReport()
    return { ok: true, followUp: () => this.disconnect(ws, CLOSE.LEFT_ROOM) }
  }

  /**
   * Chat is never stored. A client that lost the reply sends the message again with the same id, by
   * which receivers recognise it. As long as the limiter remembers the first delivery, only the sender
   * can have missed it.
   */
  private chat(ws: WebSocket, playerId: string, request: ChatFrame, now: number): Reply {
    const { game } = this.room!
    const isRepeated = this.limiter.wasAllowedLast(playerId, request)
    if (!isRepeated) {
      // This comes first, because a message that nobody may write does not count. Sent again once chat
      // is allowed, it has to reach everyone.
      const refusal = checkChat(game, playerId)
      if (refusal) return refusal
      if (!this.limiter.allowAction(playerId, request, now, chatPace(game.config))) {
        return refuse('RATE_LIMITED', 'Too many messages')
      }
    }
    const { requestId, data } = request
    const frame = chatFrame({
      id: `${playerId}:${requestId}`,
      senderId: playerId,
      senderName: findMember(game, playerId)!.member.name,
      text: data.text,
      timestamp: new Date().toISOString()
    })
    if (isRepeated) send(ws, frame)
    else for (const socket of this.currentSockets()) send(socket.ws, frame)
    return { ok: true }
  }

  // Calls from the lobby. None of them waits for the lobby in turn.

  /** Ends a visit on behalf of the lobby. Having nothing to end is a success as well. */
  releaseMember({ instanceId, membershipId, isSignedOut }: MemberRelease): Promise<void> {
    return this.perform('Releasing a member', () => {
      this.rememberEnded([membershipId])
      const member = this.isRoom(instanceId) && this.findVisitor(membershipId)
      if (member) this.expel([member], isSignedOut ? CLOSE.SESSION_REVOKED : CLOSE.LEFT_ROOM)
    })
  }

  /** Tells whether the visit of an expired reservation has begun. A no is final. */
  hasMember({ instanceId, membershipId }: Visit): Promise<boolean> {
    return this.perform('Looking for a member', () => {
      if (this.isRoom(instanceId) && this.findVisitor(membershipId)) return true
      this.rememberEnded([membershipId])
      return false
    })
  }

  /**
   * Tells whether this room still exists. Being asked is an event like any other, so it also
   * restores a lost alarm and resends a report that is due.
   */
  checkIn({ instanceId }: Pick<Visit, 'instanceId'>): Promise<boolean> {
    return this.perform('Checking in', () => {
      this.reportSoon()
      return this.isRoom(instanceId)
    })
  }

  private rememberEnded(membershipIds: readonly string[]): void {
    for (const news of this.redemptions) for (const id of membershipIds) news.set(id, 'ended')
  }

  private isRoom(instanceId: number): boolean {
    return this.room?.instanceId === instanceId
  }

  private findVisitor(membershipId: string): Member | null {
    const members = this.room ? membersOf(this.room.game) : []
    return members.find(member => member.membershipId === membershipId) ?? null
  }

  // Presence and deadlines

  /**
   * Hibernation keeps the sockets and a restart drops them all without a close event, so this looks
   * for members whose socket is missing. The end of a connection can also have failed to be saved,
   * and the alarm can have got lost.
   */
  protected override checkState(): void {
    if (!this.room) return
    if (!isIdleTimeKnown(this.room)) {
      const { revision } = this.room
      this.save({ ...this.room, idle: { since: Date.now(), revision } })
    }
    this.dropLostConnections()
    this.clock.check()
    this.reportSoon()
  }

  /** A deadline counts even if its alarm is late: nobody gets back into an expired place. */
  protected override prepare(): void {
    super.prepare()
    if (!this.room) return
    const now = Date.now()
    if (idlesUntil(this.room) <= now) return this.closeIdleRoom()
    const expired = membersOf(this.room.game).filter(
      ({ offlineUntil }) => offlineUntil !== null && offlineUntil <= now
    )
    if (expired.length === 0) return
    const playerIds = expired.map(({ playerId }) => playerId)
    this.commit(removeMembers(this.room.game, playerIds, 'timed_out'))
  }

  protected override handleDisconnect(connection: RoomConnection): void {
    if (this.isCurrent(connection)) this.startGracePeriod([connection.playerId])
  }

  override alarm(): Promise<void> {
    return this.clock.handle(async () => {
      this.prepare()
      // In a room that has closed, even a silent socket is still to hear why.
      if (this.room && !isClosed(this.room)) {
        this.closeSilentSockets()
        // Last, because it throws if an end can still not be saved. Then the alarm comes back soon.
        this.dropLostConnections()
      }
      await this.flushReport()
    })
  }

  private nextDeadline(): number | null {
    if (!this.room) return null
    const { game } = this.room
    const deadlines = membersOf(game).map(member => member.offlineUntil ?? Infinity)
    const retryAt = isReportPending(this.room) ? this.reportRetryAt : null
    deadlines.push(this.nextAuditAt(game, Date.now()), idlesUntil(this.room), retryAt ?? Infinity)
    return Math.min(...deadlines)
  }

  /** During a match, the time at which the quieter player may have been silent for too long. */
  private nextAuditAt(game: GameState, now: number): number {
    const latest = now + WAITING_AUDIT_INTERVAL_MS
    if (!isPlaying(game)) return latest
    const lastSigns = this.currentSockets()
      .filter(({ connection }) => hasSeat(game, connection.playerId))
      .map(socket => socket.lastSeenAt)
    const suspicious = Math.min(...lastSigns) + SOCKET_SILENCE_TIMEOUT_MS
    return Math.min(latest, Math.max(suspicious, now + MIN_AUDIT_INTERVAL_MS))
  }

  /** Closes sockets whose peer has gone without a close event. The rest is up to `disconnect`. */
  private closeSilentSockets(): void {
    const latestSign = Date.now() - SOCKET_SILENCE_TIMEOUT_MS
    for (const { ws, lastSeenAt } of this.openSockets()) {
      if (lastSeenAt <= latestSign) this.disconnect(ws, IDLE_TIMEOUT)
    }
  }

  /** Finds members who count as connected although their socket has disappeared. */
  private dropLostConnections(): void {
    const connected = new Set(this.currentSockets().map(({ connection }) => connection.playerId))
    const lost = membersOf(this.room!.game)
      .filter(({ playerId, offlineUntil }) => offlineUntil === null && !connected.has(playerId))
      .map(({ playerId }) => playerId)
    if (lost.length > 0) this.startGracePeriod(lost)
  }

  private startGracePeriod(playerIds: string[]): void {
    const offlineUntil = Date.now() + DISCONNECT_GRACE_MS
    this.commit(disconnectMembers(this.room!.game, playerIds, offlineUntil))
  }

  /** Sends everybody away, because nobody has played for too long. */
  private closeIdleRoom(): void {
    const { game } = this.room!
    const sockets = this.currentSockets()
    const playerIds = membersOf(game).map(({ playerId }) => playerId)
    this.commit(removeMembers(game, playerIds, 'left'))
    // The clients will ask the lobby where they belong, so the lobby should know first.
    const closing = this.flushReport().then(() => {
      for (const { ws } of sockets) this.disconnect(ws, CLOSE.ROOM_IDLE)
    })
    this.ctx.waitUntil(closing)
  }

  /**
   * Removes members on behalf of the lobby and closes their sockets. `room` is the stored document
   * or a successor of it, which is then saved together with the removal.
   */
  private expel(members: Member[], close: Close, room = this.room!): void {
    const playerIds = members.map(member => member.playerId)
    const sockets = this.currentSockets().filter(({ connection }) =>
      playerIds.includes(connection.playerId)
    )
    this.commit(removeMembers(room.game, playerIds, 'left'), { room })
    for (const { ws } of sockets) this.disconnect(ws, close)
  }

  // Reports to the lobby

  /** Sends a report that is due, but leaves a lobby that failed alone until the retry. */
  private reportSoon(): void {
    if (this.reportRetryAt !== null && Date.now() < this.reportRetryAt) return
    this.ctx.waitUntil(this.flushReport())
  }

  /** Resolves when the lobby has heard of every change so far, or could not be reached. */
  private flushReport(): Promise<void> {
    if (!this.room || !isReportPending(this.room)) return Promise.resolve()
    this.reporting ??= this.sendReports()
    return this.reporting
  }

  /** Sends one report at a time, so that they cannot overtake each other. */
  private async sendReports(): Promise<void> {
    // Yield first, so that `reporting` has been assigned before it can be reset.
    await Promise.resolve()
    try {
      while (this.room && isReportPending(this.room)) {
        const report = createReport(this.room)
        const { accepted, evicted } = await getLobby().reportRoom(report)
        this.reportRetryAt = null
        // The code may have passed to a newer room while the lobby was answering.
        if (!this.isRoom(report.instanceId)) continue
        if (report.closed || !accepted) {
          this.abandonRoom()
          await this.ctx.storage.deleteAll()
          continue
        }
        // One write for both. Acknowledged without the evictions, the report would never be repeated.
        const room = acknowledge(this.room, report)
        const members = evicted.map(id => this.findVisitor(id)).filter(member => member !== null)
        if (members.length > 0) this.expel(members, CLOSE.ROOM_UNAVAILABLE, room)
        else this.save(room)
      }
    } catch (error) {
      this.reportRetryAt = Date.now() + PEER_RETRY_DELAY_MS
      this.fail('Report to the lobby', error)
      this.clock.check()
    } finally {
      this.reporting = null
    }
  }

  // State

  private get roomId(): string {
    return this.ctx.id.name!
  }

  private load(): RoomDocument | null {
    const { sql } = this.ctx.storage
    const tables = sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'room'")
    if (tables.toArray().length === 0) return null
    const [row] = sql.exec<{ document: string }>('SELECT document FROM room').toArray()
    return row ? parseDocument(row.document) : null
  }

  /**
   * The only way to change the room. Writes first and assigns afterwards, so that memory is never
   * ahead of storage.
   */
  private save(room: RoomDocument): void {
    const { sql } = this.ctx.storage
    this.ctx.storage.transactionSync(() => {
      // Only now, because a socket to an unknown room must not write anything. Closing a room drops
      // the table again.
      if (!this.room) {
        sql.exec('CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY, document TEXT NOT NULL)')
      }
      sql.exec(
        `INSERT INTO room (id, document) VALUES (1, ?)
         ON CONFLICT (id) DO UPDATE SET document = excluded.document`,
        JSON.stringify(room)
      )
    })
    this.room = room
    // Whatever ends a visit names it here in the same write.
    this.rememberEnded(room.report.released)
    this.clock.check()
  }

  /**
   * Saves a change, shows it to everyone in the room, and tells the lobby if it matters there.
   * `room` is what the change starts from, if that is not the stored document itself.
   */
  private commit(
    change: Change,
    { room = this.room!, request }: { room?: RoomDocument; request?: MemberRequest } = {}
  ): void {
    const next = advance(room, change.state, Date.now())
    this.save(request ? complete(next, request) : next)
    this.announce(change.events)
    this.reportSoon()
  }

  /**
   * Forgets a room that is over. What is in storage has to be deleted or replaced next. A socket
   * whose player has just left stays open, because it still waits for its reply.
   */
  private abandonRoom(): void {
    const sockets = this.currentSockets()
    this.lastClosedInstanceId = this.room!.instanceId
    this.room = null
    this.reportRetryAt = null
    this.clock.clear()
    for (const { ws } of sockets) this.disconnect(ws, CLOSE.ROOM_UNAVAILABLE)
  }

  protected override recover(): void {
    this.room = this.load()
  }

  // Broadcasts

  /** All sockets for which `isCurrent` holds. A room can have hundreds, so they share one look-up. */
  private currentSockets() {
    const members = this.room ? membersOf(this.room.game) : []
    const generations = new Map(
      members
        .filter(member => member.offlineUntil === null)
        .map(member => [member.playerId, member.generation])
    )
    return this.openSockets().filter(
      ({ connection: { playerId, instanceId, generation } }) =>
        this.isRoom(instanceId) && generations.get(playerId) === generation
    )
  }

  /** Sends everyone their view of the new state, followed by the system messages about it. */
  private announce(events: readonly GameEvent[]): void {
    const sockets = this.currentSockets()
    const snapshotFor = createSnapshots(this.room!)
    for (const { ws, connection } of sockets) send(ws, snapshotFor(connection.playerId))
    for (const text of events.flatMap(describeEvent)) {
      const frame = chatFrame({
        id: `sys_${crypto.randomUUID()}`,
        senderName: '系统',
        text,
        timestamp: new Date().toISOString(),
        isSystem: true
      })
      for (const { ws } of sockets) send(ws, frame)
    }
  }
}

/** Serialised once for all receivers. */
function chatFrame(message: ChatMessage): string {
  return JSON.stringify({ type: 'chat_message', data: message } satisfies ServerFrame)
}

function isMatchFrame(frame: RoomClientFrame): frame is MatchFrame {
  return 'data' in frame && 'matchId' in frame.data
}

/**
 * Whether a match action was decided on an outdated position. Presence and settings raise the
 * revision as well, so any since the last change to the match itself is recent enough.
 */
function isStale({ game, revision, matchRevision }: RoomDocument, { data }: MatchFrame): boolean {
  return (
    data.matchId !== game.match?.id ||
    data.expectedRevision < matchRevision ||
    data.expectedRevision > revision
  )
}
