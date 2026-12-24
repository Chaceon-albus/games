import { CHAT_PACE, SLOW_CHAT_PACE, type Pace } from './limits'
import type { RoomConfig } from './protocol'

// Every request keeps its player busy for one interval, one after the other. When that will be over is
// all there is to remember. The Worker decides with it, and the client tells the player in advance.

/** When the next request may come. */
export function nextAllowedAt(busyUntil: number, { burst, intervalMs }: Pace): number {
  return busyUntil - (burst - 1) * intervalMs
}

/** How long the player is busy once another request has been allowed. */
export function extendBusy(busyUntil: number, now: number, { intervalMs }: Pace): number {
  return Math.max(busyUntil, now) + intervalMs
}

export function chatPace({ slowChat }: RoomConfig): Pace {
  return slowChat ? SLOW_CHAT_PACE : CHAT_PACE
}
