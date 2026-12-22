import {
  CHAT_INTERVAL_MS,
  FRAME_BUCKET_CAPACITY,
  FRAME_BUCKET_REFILL_PER_SECOND,
  MAX_CONSECUTIVE_REJECTIONS,
  ROOM_ACTION_INTERVAL_MS
} from '@shared/gomoku/limits'
import type { RequestAction } from '@shared/gomoku/protocol'
import { expect, it } from 'vitest'
import { RateLimiter } from './rate-limiter'

const NOW = 1_000_000
const frame = (action: RequestAction, requestId: string) => ({ action, requestId })

it('allows a burst of frames and then a steady rate for each player', () => {
  const limiter = new RateLimiter()
  const burst = (count: number, now: number) =>
    Array.from({ length: count }, () => limiter.allowFrame('a', now)).filter(Boolean).length
  expect(burst(FRAME_BUCKET_CAPACITY + 5, NOW)).toBe(FRAME_BUCKET_CAPACITY)
  expect(limiter.allowFrame('b', NOW)).toBe(true)
  expect(burst(FRAME_BUCKET_CAPACITY, NOW + 1_000)).toBe(FRAME_BUCKET_REFILL_PER_SECOND)
  expect(burst(2 * FRAME_BUCKET_CAPACITY, NOW + 60_000)).toBe(FRAME_BUCKET_CAPACITY)
})

it('spaces chat messages', () => {
  const limiter = new RateLimiter()
  expect(limiter.checkAction('a', frame('send_chat', 'first'), NOW)).toBe('allowed')
  expect(limiter.checkAction('a', frame('send_chat', 'second'), NOW)).toBe('refused')
  expect(limiter.checkAction('b', frame('send_chat', 'other'), NOW)).toBe('allowed')
  const later = NOW + CHAT_INTERVAL_MS
  expect(limiter.checkAction('a', frame('send_chat', 'second'), later)).toBe('allowed')
})

it('spaces all ways into a room together, and no other action', () => {
  const limiter = new RateLimiter()
  expect(limiter.checkAction('a', frame('create_room', 'first'), NOW)).toBe('allowed')
  expect(limiter.checkAction('a', frame('join_room', 'second'), NOW)).toBe('refused')
  expect(limiter.checkAction('a', frame('claim_seat', 'third'), NOW)).toBe('refused')
  expect(limiter.checkAction('a', frame('send_chat', 'fourth'), NOW)).toBe('allowed')
  expect(limiter.checkAction('a', frame('place_stone', 'fifth'), NOW)).toBe('allowed')
  expect(limiter.checkAction('a', frame('place_stone', 'sixth'), NOW)).toBe('allowed')
  const later = NOW + ROOM_ACTION_INTERVAL_MS
  expect(limiter.checkAction('a', frame('join_room', 'second'), later)).toBe('allowed')
})

it('recognises the request that started the interval, by its action and its id', () => {
  const limiter = new RateLimiter()
  limiter.checkAction('a', frame('join_room', 'first'), NOW)
  expect(limiter.checkAction('a', frame('join_room', 'first'), NOW + 1)).toBe('repeated')
  expect(limiter.checkAction('a', frame('create_room', 'first'), NOW + 1)).toBe('refused')
})

it('starts no interval with an action that did not take place', () => {
  const limiter = new RateLimiter()
  limiter.checkAction('a', frame('send_chat', 'muted'), NOW)
  limiter.withdrawAction('a', 'send_chat')
  expect(limiter.checkAction('a', frame('send_chat', 'muted'), NOW + 1)).toBe('allowed')
  expect(limiter.checkAction('a', frame('send_chat', 'next'), NOW + 2)).toBe('refused')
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

it('keeps the limits of a player who has just been active when others arrive', () => {
  const limiter = new RateLimiter()
  limiter.checkAction('a', frame('send_chat', 'first'), NOW)
  limiter.allowFrame('b', NOW + 1)
  expect(limiter.checkAction('a', frame('send_chat', 'second'), NOW + 2)).toBe('refused')
})
