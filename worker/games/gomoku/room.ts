import {
  DISCONNECT_GRACE_MS,
  MIN_AUDIT_INTERVAL_MS,
  PEER_RETRY_DELAY_MS,
  SOCKET_SILENCE_TIMEOUT_MS,
  WAITING_AUDIT_INTERVAL_MS
} from '@shared/gomoku/limits'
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
  createDocument,
  createReport,
  hasCompleted,
  isClosed,
  isReportPending,
  parseDocument,
  requestReport,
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
  type Member,
  type Transition
} from './rules'
import { createSnapshots } from './snapshot'

const IDLE_TIMEOUT: Close = { code: 1001, reason: 'idle_timeout' }

/** A socket is current while its generation is the one of its member. */
interface RoomConnection extends Connection {
  readonly generation: number
}

type MatchFrame = Extract<RoomClientFrame, { data: { matchId: string } }>
type ChatFrame = Extract<RoomClientFrame, { action: 'send_chat' }>
type LeaveFrame = Extract<RoomClientFrame, { action: 'leave_room' }>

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

  private readonly clock = new AlarmClock(this.ctx)
  private room: RoomDocument | null = this.load()
  /** The newest room that has ended while this object was in memory. */
  private lastClosedInstanceId = 0
  /**
   * One set for every ticket that is being redeemed. It collects the visits that the lobby ended in
   * the meantime, because that news can overtake the lobby's answer about the ticket. Memory is
   * enough: the pending admission would not survive this object either.
   */
  private readonly endedDuringRedemption = new Set<Set<string>>()
  private reporting: Promise<void> | null = null
  /** Set while the lobby is out of reach. */
  private reportRetryAt: number | null = null

  // Admission

  protected override async authenticate(
    ws: WebSocket,
    connectionId: string,
    ticket: string
  ): Promise<void> {
    const ended = new Set<string>()
    this.endedDuringRedemption.add(ended)
    let redemption: Redemption | RedemptionRefusal
    try {
      redemption = await getLobby(this.env).redeemRoomTicket(ticket, this.roomId)
    } finally {
      this.endedDuringRedemption.delete(ended)
    }
    // Anything may have happened since: the socket closed, the room closed, a deadline passed, or
    // the same player got in on another socket.
    this.prepare()
    if (!this.isAuthenticating(ws)) return
    if (!redemption.ok) {
      const isTicketBad = redemption.code === 'INVALID_TICKET'
      const close = isTicketBad ? CLOSE.UNAUTHORIZED : CLOSE.ROOM_UNAVAILABLE
      return this.reject(ws, close, redemption)
    }
    const refusal = ended.has(redemption.membershipId)
      ? refuse('ROOM_UNAVAILABLE', 'This visit has ended')
      : this.admit(ws, connectionId, redemption)
    if (refusal) {
      // The client will ask the lobby where it belongs, so the lobby should know first.
      await this.flushReport()
      this.reject(ws, CLOSE.ROOM_UNAVAILABLE, refusal)
    }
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
    const isMember = stored !== null && this.findVisitor(membershipId) !== null
    // The lobby has yet to hear that this visit is over, or even that it had begun.
    const isReleased = stored !== null && stored.report.released.includes(membershipId)
    if (stored && !isMember && (isReleased || state === 'confirmed')) {
      if (!isReleased) this.save(requestReport(stored, [membershipId]))
      return refuse('NOT_ROOM_MEMBER', 'This visit has ended')
    }

    const room = stored ?? createDocument(this.roomId, details)
    const generation = room.nextGeneration
    const change = connect(room.game, { membershipId, playerId, name: nickname }, generation)
    if (!change.ok) {
      if (stored) this.save(requestReport(stored, [membershipId]))
      return change
    }

    if (!stored) this.createTable()
    this.save({ ...advance(room, change.state), nextGeneration: generation + 1 })
    this.establish(ws, connectionId, { playerId, generation })
    for (const socket of this.openSockets()) {
      const { connection } = socket
      if (connection.playerId === playerId && connection.generation !== generation) {
        this.disconnect(socket.ws, CLOSE.SESSION_REPLACED)
      }
    }
    const { role } = findMember(change.state, playerId)!
    send(ws, {
      type: 'authenticated',
      data: {
        protocolVersion: PROTOCOL_VERSION,
        connectionId,
        playerId,
        nickname,
        room: { roomId: this.roomId, role, resumed: isMember }
      }
    })
    this.announce(change.events)
    this.reportSoon()
    return null
  }

  // Requests

  protected override isCurrent({ playerId, generation }: RoomConnection): boolean {
    const member = this.room && findMember(this.room.game, playerId)?.member
    return !!member && member.generation === generation && member.offlineUntil === null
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
    const pace = this.limiter.checkAction(playerId, frame, now)
    if (pace === 'refused') return refuse('RATE_LIMITED', 'Too soon after the last such action')

    if (frame.action === 'leave_room') return this.leave(ws, playerId)
    if (frame.action === 'send_chat') return this.chat(ws, playerId, frame, pace === 'repeated')
    if (isMatchFrame(frame)) {
      if (!hasSeat(room.game, playerId)) {
        return refuse('PERMISSION_DENIED', 'Only the players of a match can do this')
      }
      if (isStale(room, frame)) {
        return {
          ...refuse('STALE_STATE', 'The match has moved on'),
          followUp: () => send(ws, createSnapshots(this.room!)(playerId))
        }
      }
    }

    const change = this.transition(playerId, frame, now)
    if (!change.ok) return change
    if (change.state !== room.game) {
      const { action, requestId } = frame
      this.commit(change, { membershipId, action, requestId })
    }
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
   * which receivers recognise it. Right after the first time only the sender can have missed it.
   */
  private chat(
    ws: WebSocket,
    playerId: string,
    { requestId, data }: ChatFrame,
    isRepeated: boolean
  ): Reply {
    const { game } = this.room!
    const refusal = checkChat(game, playerId)
    if (refusal) return refusal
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
  releaseMember({ instanceId, membershipId, isSignedOut }: MemberRelease): void {
    this.answer(() => {
      for (const ended of this.endedDuringRedemption) ended.add(membershipId)
      const member = this.isRoom(instanceId) && this.findVisitor(membershipId)
      if (member) this.expel([member], isSignedOut ? CLOSE.SESSION_REVOKED : CLOSE.LEFT_ROOM)
    })
  }

  /** Tells whether the visit of an expired reservation has begun. A no is final. */
  hasMember({ instanceId, membershipId }: Visit): boolean {
    return this.answer(() => {
      if (this.isRoom(instanceId) && this.findVisitor(membershipId)) return true
      for (const ended of this.endedDuringRedemption) ended.add(membershipId)
      return false
    })
  }

  /**
   * Tells whether this room still exists. Being asked is an event like any other, so it also
   * restores a lost alarm and resends a report that is due.
   */
  checkIn({ instanceId }: Pick<Visit, 'instanceId'>): boolean {
    return this.answer(() => {
      if (this.room) this.reportSoon()
      return this.isRoom(instanceId)
    })
  }

  private answer<T>(handle: () => T): T {
    try {
      this.prepare()
      return handle()
    } catch (error) {
      this.fail('Call from the lobby', error)
      throw error
    }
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
   * Hibernation keeps the sockets and a restart drops them all without a close event, so the first
   * event looks for members whose socket is missing. The alarm can have got lost as well.
   */
  protected override handleStart(): void {
    if (!this.room) return
    this.dropLostConnections(Infinity)
    this.scheduleAlarm()
    this.reportSoon()
  }

  /** A deadline counts even if its alarm is late: nobody gets back into an expired place. */
  protected override prepare(): void {
    super.prepare()
    if (!this.room) return
    const now = Date.now()
    const expired = membersOf(this.room.game).filter(
      ({ offlineUntil }) => offlineUntil !== null && offlineUntil <= now
    )
    if (expired.length > 0) this.remove(expired, 'timed_out')
  }

  protected override handleDisconnect(connection: RoomConnection): void {
    if (this.isCurrent(connection)) this.startGracePeriod([connection.playerId])
  }

  override async alarm(): Promise<void> {
    this.clock.clear()
    try {
      this.prepare()
      if (this.room) this.dropLostConnections(SOCKET_SILENCE_TIMEOUT_MS)
      await this.flushReport()
      if (this.room) this.scheduleAlarm()
    } catch (error) {
      this.fail('Alarm', error)
      this.clock.schedule(Date.now() + PEER_RETRY_DELAY_MS)
    }
  }

  private scheduleAlarm(): void {
    const { game } = this.room!
    const deadlines = membersOf(game).map(member => member.offlineUntil ?? Infinity)
    this.clock.schedule(
      Math.min(this.nextAuditAt(Date.now()), this.reportRetryAt ?? Infinity, ...deadlines)
    )
  }

  /** During a match, the time at which the quieter player may have been silent for too long. */
  private nextAuditAt(now: number): number {
    const { game } = this.room!
    const latest = now + WAITING_AUDIT_INTERVAL_MS
    if (!isPlaying(game)) return latest
    const lastSigns = this.currentSockets()
      .filter(({ connection }) => hasSeat(game, connection.playerId))
      .map(socket => socket.lastSeenAt)
    const suspicious = Math.min(...lastSigns) + SOCKET_SILENCE_TIMEOUT_MS
    return Math.min(latest, Math.max(suspicious, now + MIN_AUDIT_INTERVAL_MS))
  }

  /** Finds connected members whose socket has disappeared or has been silent for too long. */
  private dropLostConnections(maxSilence: number): void {
    const now = Date.now()
    const sockets = new Map(
      this.currentSockets().map(socket => [socket.connection.playerId, socket])
    )
    const lost = membersOf(this.room!.game)
      .filter(({ offlineUntil }) => offlineUntil === null)
      .map(({ playerId }) => ({ playerId, socket: sockets.get(playerId) }))
      .filter(({ socket }) => !socket || now - socket.lastSeenAt >= maxSilence)
    if (lost.length === 0) return
    this.startGracePeriod(lost.map(({ playerId }) => playerId))
    for (const { socket } of lost) if (socket) this.disconnect(socket.ws, IDLE_TIMEOUT)
  }

  private startGracePeriod(playerIds: string[]): void {
    const offlineUntil = Date.now() + DISCONNECT_GRACE_MS
    this.commit(disconnectMembers(this.room!.game, playerIds, offlineUntil))
  }

  /** Removes members on behalf of the lobby and closes their sockets. */
  private expel(members: Member[], close: Close): void {
    const playerIds = new Set(members.map(member => member.playerId))
    const sockets = this.openSockets().filter(({ connection }) =>
      playerIds.has(connection.playerId)
    )
    this.remove(members, 'left')
    for (const { ws } of sockets) this.disconnect(ws, close)
  }

  private remove(members: Member[], reason: Parameters<typeof removeMembers>[2]): void {
    const playerIds = members.map(member => member.playerId)
    this.commit(removeMembers(this.room!.game, playerIds, reason))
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
        const { accepted, evicted } = await getLobby(this.env).reportRoom(report)
        this.reportRetryAt = null
        // The code may have passed to a newer room while the lobby was answering.
        if (!this.isRoom(report.instanceId)) continue
        if (report.closed || !accepted) {
          this.abandonRoom()
          await this.ctx.storage.deleteAll()
          continue
        }
        this.save(acknowledge(this.room, report))
        const members = evicted.map(id => this.findVisitor(id)).filter(member => member !== null)
        if (members.length > 0) this.expel(members, CLOSE.ROOM_UNAVAILABLE)
      }
    } catch (error) {
      this.fail('Report to the lobby', error)
      this.reportRetryAt = Date.now() + PEER_RETRY_DELAY_MS
      this.clock.schedule(this.reportRetryAt)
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

  /** Belongs to opening a room and not to the constructor, because closing a room drops the table. */
  private createTable(): void {
    this.ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY, document TEXT NOT NULL)'
    )
  }

  /** Writes first and assigns afterwards, so that memory is never ahead of storage. */
  private save(room: RoomDocument): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO room (id, document) VALUES (1, ?)
       ON CONFLICT (id) DO UPDATE SET document = excluded.document`,
      JSON.stringify(room)
    )
    this.room = room
    this.scheduleAlarm()
  }

  /** Saves a change, shows it to everyone in the room, and tells the lobby if it matters there. */
  private commit(change: Change, request?: Parameters<typeof advance>[2]): void {
    this.save(advance(this.room!, change.state, request))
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

  private currentSockets() {
    const members = this.room ? membersOf(this.room.game) : []
    const generations = new Map(
      members
        .filter(member => member.offlineUntil === null)
        .map(member => [member.playerId, member.generation])
    )
    return this.openSockets().filter(
      ({ connection }) => generations.get(connection.playerId) === connection.generation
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
