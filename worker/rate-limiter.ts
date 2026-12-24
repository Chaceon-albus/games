import {
  CHAT_PACE,
  FRAME_BUCKET_CAPACITY,
  FRAME_BUCKET_REFILL_PER_SECOND,
  MAX_CONSECUTIVE_REJECTIONS,
  READY_PACE,
  ROOM_ACTION_INTERVAL_MS,
  SLOW_CHAT_PACE,
  type Pace
} from '@shared/gomoku/limits'
import { extendBusy, nextAllowedAt } from '@shared/gomoku/pace'
import type { RequestAction } from '@shared/gomoku/protocol'

interface Request {
  readonly action: RequestAction
  readonly requestId: string
}

interface Usage {
  tokens: number
  refilledAt: number
  /** What was allowed so far, per kind of action that has a pace. */
  paced: Partial<Record<PacedKind, { readonly last: Request; readonly busyUntil: number }>>
  /** Rate rejections in a row */
  rejections: number
}

type PacedKind = keyof typeof PACES

const PACES = {
  room: { burst: 1, intervalMs: ROOM_ACTION_INTERVAL_MS },
  ready: READY_PACE,
  chat: CHAT_PACE
}

const PACED_ACTIONS: Partial<Record<RequestAction, PacedKind>> = {
  create_room: 'room',
  join_room: 'room',
  claim_seat: 'room',
  toggle_ready: 'ready',
  send_chat: 'chat'
}

// After this much silence the bucket is full and nobody is busy any more.
const FORGET_AFTER_MS = Math.max(
  (FRAME_BUCKET_CAPACITY / FRAME_BUCKET_REFILL_PER_SECOND) * 1_000,
  ...[...Object.values(PACES), SLOW_CHAT_PACE].map(({ burst, intervalMs }) => burst * intervalMs)
)

/**
 * Flood control per player rather than per socket, so that reconnecting does not reset it. It lives
 * in memory only: an object hibernates when nobody has sent anything for a while, and then there is
 * next to nothing left to remember.
 */
export class RateLimiter {
  private readonly players = new Map<string, Usage>()

  /** Takes a token for one frame. */
  allowFrame(playerId: string, now: number): boolean {
    const usage = this.usageOf(playerId, now)
    const refill = ((now - usage.refilledAt) / 1_000) * FRAME_BUCKET_REFILL_PER_SECOND
    usage.tokens = Math.min(FRAME_BUCKET_CAPACITY, usage.tokens + refill)
    usage.refilledAt = now
    if (usage.tokens < 1) return false
    usage.tokens--
    return true
  }

  /**
   * Whether this very request was the last of its kind to be allowed. A client that has lost the reply
   * sends it again.
   */
  wasAllowedLast(playerId: string, { action, requestId }: Request): boolean {
    const kind = PACED_ACTIONS[action]
    const last = kind && this.players.get(playerId)?.paced[kind]?.last
    return last?.action === action && last.requestId === requestId
  }

  /** Checks the pace of an action, which a room may set for its chat, and counts what it allows. */
  allowAction(
    playerId: string,
    { action, requestId }: Request,
    now: number,
    chatPace: Pace = CHAT_PACE
  ): boolean {
    const kind = PACED_ACTIONS[action]
    if (!kind) return true
    const pace = kind === 'chat' ? chatPace : PACES[kind]
    const { paced } = this.usageOf(playerId, now)
    const busyUntil = paced[kind]?.busyUntil ?? 0
    if (now < nextAllowedAt(busyUntil, pace)) return false
    paced[kind] = { last: { action, requestId }, busyUntil: extendBusy(busyUntil, now, pace) }
    return true
  }

  /**
   * Counts rate rejections until any other outcome interrupts them. True once per run that is long
   * enough to drop the connection.
   */
  detectFlood(playerId: string, isRateRejection: boolean): boolean {
    const usage = this.players.get(playerId)
    if (!usage) return false
    usage.rejections = isRateRejection ? usage.rejections + 1 : 0
    if (usage.rejections < MAX_CONSECUTIVE_REJECTIONS) return false
    usage.rejections = 0
    return true
  }

  private usageOf(playerId: string, now: number): Usage {
    let usage = this.players.get(playerId)
    if (!usage) {
      for (const [id, { refilledAt }] of this.players) {
        if (now - refilledAt >= FORGET_AFTER_MS) this.players.delete(id)
      }
      usage = { tokens: FRAME_BUCKET_CAPACITY, refilledAt: now, paced: {}, rejections: 0 }
      this.players.set(playerId, usage)
    }
    return usage
  }
}
