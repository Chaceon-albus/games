import {
  CHAT_INTERVAL_MS,
  FRAME_BUCKET_CAPACITY,
  FRAME_BUCKET_REFILL_PER_SECOND,
  MAX_CONSECUTIVE_REJECTIONS,
  ROOM_ACTION_INTERVAL_MS
} from '@shared/gomoku/limits'
import type { RequestAction } from '@shared/gomoku/protocol'

interface Usage {
  tokens: number
  refilledAt: number
  /** The last accepted request per kind of spaced action. */
  lastActions: Partial<Record<SpacedAction, { requestId: string; at: number }>>
  rejections: number
}

type SpacedAction = 'room' | 'chat'

const INTERVALS: Record<SpacedAction, number> = {
  room: ROOM_ACTION_INTERVAL_MS,
  chat: CHAT_INTERVAL_MS
}

const SPACED_ACTIONS: Partial<Record<RequestAction, SpacedAction>> = {
  create_room: 'room',
  join_room: 'room',
  claim_seat: 'room',
  send_chat: 'chat'
}

// After this much silence the bucket is full and every interval has passed.
const FORGET_AFTER_MS = Math.max(
  (FRAME_BUCKET_CAPACITY / FRAME_BUCKET_REFILL_PER_SECOND) * 1_000,
  ...Object.values(INTERVALS)
)

/**
 * Flood control per player rather than per socket, so that reconnecting does not reset it. It lives
 * in memory only: by the time an object hibernates, it has nothing left to remember.
 */
export class RateLimiter {
  private readonly players = new Map<string, Usage>()

  /** Takes a token for one frame. */
  allowFrame(playerId: string, now: number): boolean {
    const usage = this.usageOf(playerId, now)
    const refill = ((now - usage.refilledAt) / 1_000) * FRAME_BUCKET_REFILL_PER_SECOND
    usage.tokens = Math.min(FRAME_BUCKET_CAPACITY, usage.tokens + refill)
    usage.refilledAt = now
    if (usage.tokens < 1) {
      usage.rejections++
      return false
    }
    usage.tokens--
    return true
  }

  /**
   * Checks the minimum interval of an action. `repeated` means that this very request started the
   * running interval: a resend after a lost connection must not be refused for coming too soon.
   */
  checkAction(
    playerId: string,
    { action, requestId }: { action: RequestAction; requestId: string },
    now: number
  ): 'allowed' | 'repeated' | 'refused' {
    const usage = this.usageOf(playerId, now)
    const kind = SPACED_ACTIONS[action]
    if (kind) {
      const last = usage.lastActions[kind]
      if (last && now - last.at < INTERVALS[kind]) {
        if (last.requestId === requestId) return 'repeated'
        usage.rejections++
        return 'refused'
      }
      usage.lastActions[kind] = { requestId, at: now }
    }
    usage.rejections = 0
    return 'allowed'
  }

  /** True once per run of consecutive rejections that is long enough to drop the connection. */
  detectFlood(playerId: string): boolean {
    const usage = this.players.get(playerId)
    if (!usage || usage.rejections < MAX_CONSECUTIVE_REJECTIONS) return false
    usage.rejections = 0
    return true
  }

  private usageOf(playerId: string, now: number): Usage {
    let usage = this.players.get(playerId)
    if (!usage) {
      for (const [id, { refilledAt }] of this.players) {
        if (now - refilledAt >= FORGET_AFTER_MS) this.players.delete(id)
      }
      usage = { tokens: FRAME_BUCKET_CAPACITY, refilledAt: now, lastActions: {}, rejections: 0 }
      this.players.set(playerId, usage)
    }
    return usage
  }
}
