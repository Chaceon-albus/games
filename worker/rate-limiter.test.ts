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
import type { RequestAction } from '@shared/gomoku/protocol'
import { expect, it } from 'vitest'
import { RateLimiter } from './rate-limiter'

const NOW = 1_000_000
const frame = (action: RequestAction, requestId: string) => ({ action, requestId })

/** Lets the player go on with new requests until one is refused, and returns how many were allowed. */
function countAllowed(limiter: RateLimiter, action: RequestAction, now: number, chatPace?: Pace) {
  let count = 0
  const next = () => frame(action, `${now}-${count}`)
  while (count < 100 && limiter.allowAction('a', next(), now, chatPace)) count++
  return count
}

it('allows a burst of frames and then a steady rate for each player', () => {
  const limiter = new RateLimiter()
  const burst = (count: number, now: number) =>
    Array.from({ length: count }, () => limiter.allowFrame('a', now)).filter(Boolean).length
  expect(burst(FRAME_BUCKET_CAPACITY + 5, NOW)).toBe(FRAME_BUCKET_CAPACITY)
  expect(limiter.allowFrame('b', NOW)).toBe(true)
  expect(burst(FRAME_BUCKET_CAPACITY, NOW + 1_000)).toBe(FRAME_BUCKET_REFILL_PER_SECOND)
  expect(burst(2 * FRAME_BUCKET_CAPACITY, NOW + 60_000)).toBe(FRAME_BUCKET_CAPACITY)
})

it.each([
  ['chat messages', 'send_chat', CHAT_PACE],
  ['changes of readiness', 'toggle_ready', READY_PACE]
] as const)('allows a few %s at once and then one per interval', (_, action, pace) => {
  const { burst, intervalMs } = pace
  const limiter = new RateLimiter()
  expect(countAllowed(limiter, action, NOW)).toBe(burst)
  expect(limiter.allowAction('b', frame(action, 'other'), NOW)).toBe(true)
  expect(countAllowed(limiter, action, NOW + intervalMs - 1)).toBe(0)
  expect(countAllowed(limiter, action, NOW + intervalMs)).toBe(1)
  // Every interval of silence gives one back, up to all of them.
  expect(countAllowed(limiter, action, NOW + 3 * intervalMs)).toBe(2)
  expect(countAllowed(limiter, action, NOW + 20 * intervalMs)).toBe(burst)
})

it('lets a room set the pace of its chat, and of nothing else', () => {
  const limiter = new RateLimiter()
  const later = NOW + SLOW_CHAT_PACE.intervalMs
  expect(countAllowed(limiter, 'send_chat', NOW, SLOW_CHAT_PACE)).toBe(1)
  expect(countAllowed(limiter, 'send_chat', later - 1, SLOW_CHAT_PACE)).toBe(0)
  expect(countAllowed(limiter, 'send_chat', later, SLOW_CHAT_PACE)).toBe(1)
  expect(countAllowed(limiter, 'toggle_ready', NOW, SLOW_CHAT_PACE)).toBe(READY_PACE.burst)
})

it('spaces all ways into a room together, and no other action', () => {
  const limiter = new RateLimiter()
  expect(limiter.allowAction('a', frame('create_room', 'first'), NOW)).toBe(true)
  expect(limiter.allowAction('a', frame('join_room', 'second'), NOW)).toBe(false)
  expect(limiter.allowAction('a', frame('claim_seat', 'third'), NOW)).toBe(false)
  expect(limiter.allowAction('a', frame('send_chat', 'fourth'), NOW)).toBe(true)
  expect(limiter.allowAction('a', frame('place_stone', 'fifth'), NOW)).toBe(true)
  expect(limiter.allowAction('a', frame('place_stone', 'sixth'), NOW)).toBe(true)
  const later = NOW + ROOM_ACTION_INTERVAL_MS
  expect(limiter.allowAction('a', frame('join_room', 'second'), later)).toBe(true)
})

it('recognises the last request that was allowed, however late it comes again', () => {
  const limiter = new RateLimiter()
  const [first, second] = [frame('join_room', 'first'), frame('join_room', 'second')]
  expect(limiter.wasAllowedLast('a', first)).toBe(false)
  limiter.allowAction('a', first, NOW)
  expect(limiter.wasAllowedLast('a', first)).toBe(true)
  expect(limiter.wasAllowedLast('a', frame('create_room', 'first'))).toBe(false)
  expect(limiter.wasAllowedLast('b', first)).toBe(false)

  limiter.allowAction('a', second, NOW + 1)
  expect(limiter.wasAllowedLast('a', second)).toBe(false)
  limiter.allowAction('a', frame('send_chat', 'third'), NOW + ROOM_ACTION_INTERVAL_MS)
  expect(limiter.wasAllowedLast('a', first)).toBe(true)
  limiter.allowAction('a', second, NOW + ROOM_ACTION_INTERVAL_MS)
  expect(limiter.wasAllowedLast('a', first)).toBe(false)
  expect(limiter.wasAllowedLast('a', second)).toBe(true)
})

it('reports a flood after a run of rejections that nothing interrupts', () => {
  const limiter = new RateLimiter()
  limiter.allowFrame('a', NOW)
  const reject = (count: number) =>
    Array.from({ length: count }, () => limiter.detectFlood('a', true)).filter(Boolean).length
  expect(reject(MAX_CONSECUTIVE_REJECTIONS - 1)).toBe(0)
  expect(limiter.detectFlood('a', false)).toBe(false)
  expect(reject(MAX_CONSECUTIVE_REJECTIONS - 1)).toBe(0)
  expect(reject(1)).toBe(1)
  expect(reject(1)).toBe(0)
})

it('keeps the limits of a player as long as they matter when others arrive', () => {
  const limiter = new RateLimiter()
  countAllowed(limiter, 'send_chat', NOW)
  // One more millisecond, and all messages would be free again.
  const later = NOW + CHAT_PACE.burst * CHAT_PACE.intervalMs - 1
  limiter.allowFrame('b', later)
  expect(countAllowed(limiter, 'send_chat', later)).toBe(CHAT_PACE.burst - 1)
})
