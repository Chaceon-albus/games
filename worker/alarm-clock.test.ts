import { PEER_RETRY_DELAY_MS } from '@shared/gomoku/limits'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AlarmClock, MIN_ALARM_DELAY_MS } from './alarm-clock'

const NOW = 1_000_000

beforeEach(() => {
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
})

/** A clock on a storage that remembers one alarm and can be told to fail. */
async function createClock(stored: number | null = null) {
  const setAlarm = vi.fn(async (_at: number): Promise<void> => {})
  const onFailure = vi.fn()
  const deadline = { at: null as number | null }
  const ctx = {
    storage: { getAlarm: async () => stored, setAlarm },
    blockConcurrencyWhile: (run: () => Promise<void>) => run()
  }
  const clock = new AlarmClock(ctx as unknown as DurableObjectState, () => deadline.at, onFailure)
  await Promise.resolve()
  const alarms = () => setAlarm.mock.calls.map(([at]) => at)
  const failNext = () => setAlarm.mockRejectedValueOnce(new Error('The write failed'))
  return { clock, deadline, alarms, failNext, onFailure }
}

const nextTurn = () => new Promise(resolve => setTimeout(resolve, 0))

it('moves the alarm to an earlier time only', async () => {
  const { clock, alarms } = await createClock(NOW + 50_000)
  clock.schedule(NOW + 60_000)
  clock.schedule(NOW + 40_000)
  clock.schedule(NOW + 45_000)
  expect(alarms()).toEqual([NOW + 40_000])
})

it('never sets it for the past or the very next moment', async () => {
  const { clock, deadline, alarms } = await createClock()
  clock.schedule(NOW - 5_000)
  clock.schedule(NOW)
  deadline.at = NOW - 5_000
  await clock.handle(async () => {})
  expect(alarms()).toEqual([NOW + MIN_ALARM_DELAY_MS, NOW + MIN_ALARM_DELAY_MS])
})

it('does not rely on an alarm that could not be set', async () => {
  const { clock, deadline, alarms, failNext, onFailure } = await createClock()
  failNext()
  clock.schedule(NOW + 40_000)
  await nextTurn()
  expect(onFailure).toHaveBeenCalledOnce()
  deadline.at = NOW + 60_000
  clock.check()
  expect(alarms()).toEqual([NOW + 40_000, NOW + 60_000])
})

it('keeps to a newer alarm when setting an older one turns out to have failed', async () => {
  const { clock, alarms, failNext } = await createClock()
  failNext()
  clock.schedule(NOW + 40_000)
  clock.schedule(NOW + 30_000)
  await nextTurn()
  clock.schedule(NOW + 35_000)
  expect(alarms()).toEqual([NOW + 40_000, NOW + 30_000])
})

it.each([
  ['', NOW],
  // The runtime then takes the alarm for gone already.
  [', also if that alarm started the object', null]
])('sets one alarm after another, whatever comes up in between%s', async (_, stored) => {
  const { clock, deadline, alarms } = await createClock(stored)
  await clock.handle(async () => {
    clock.schedule(NOW + 10_000)
    deadline.at = NOW + 5_000
    clock.check()
    await nextTurn()
    deadline.at = NOW + 20_000
  })
  expect(alarms()).toEqual([NOW + 20_000])

  deadline.at = null
  await clock.handle(async () => {})
  expect(alarms()).toHaveLength(1)
})

it('waits a while after an alarm that failed', async () => {
  const { clock, deadline, alarms, onFailure } = await createClock(NOW)
  deadline.at = NOW - 1
  const error = new Error('Not today')
  await clock.handle(() => Promise.reject(error))
  expect(onFailure).toHaveBeenCalledWith(error)
  expect(alarms()).toEqual([NOW + PEER_RETRY_DELAY_MS])
})

it('leaves it to the runtime to repeat an alarm that could not set the next one', async () => {
  const { clock, deadline, alarms, failNext } = await createClock(NOW)
  deadline.at = NOW + 20_000
  failNext()
  await expect(clock.handle(async () => {})).rejects.toThrow('The write failed')
  await clock.handle(async () => {})
  clock.schedule(NOW + 30_000)
  expect(alarms()).toEqual([NOW + 20_000, NOW + 20_000])
})
