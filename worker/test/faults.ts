// Delays and failures between the lobby and the rooms. Tests and objects share one isolate, so a spy
// on a prototype sees the calls that arrive over RPC. vi.restoreAllMocks() undoes all of it.
import { expect, vi } from 'vitest'
import { GomokuRoom } from '../games/gomoku/room'
import { GomokuLobby } from '../lobby/lobby'

type Method = (this: unknown, ...args: unknown[]) => unknown

/** The next call takes effect at once, but its answer stays on the way until it is released. */
function holdNextAnswer(prototype: object, name: string) {
  const methods = prototype as Record<string, Method>
  const original = methods[name]!
  let isHeld = false
  let release = () => {}
  const released = new Promise<void>(resolve => {
    release = resolve
  })
  vi.spyOn(methods, name).mockImplementationOnce(async function (this: unknown, ...args) {
    const answer = await original.apply(this, args)
    isHeld = true
    await released
    return answer
  })
  return {
    release,
    // Polls, because a promise resolved by an object would continue the test inside that object.
    untilHeld: () => vi.waitFor(() => expect(isHeld).toBe(true))
  }
}

export const holdNextRedemption = () => holdNextAnswer(GomokuLobby.prototype, 'redeemRoomTicket')
export const holdNextReport = () => holdNextAnswer(GomokuLobby.prototype, 'reportRoom')
export const holdNextReconciliation = () => holdNextAnswer(GomokuRoom.prototype, 'hasMember')
export const holdNextRelease = () => holdNextAnswer(GomokuRoom.prototype, 'releaseMember')
export const holdNextCheckIn = () => holdNextAnswer(GomokuRoom.prototype, 'checkIn')

/** The lobby applies the next report, but the room never hears of it. */
export function loseNextReportAnswer(): void {
  const original = GomokuLobby.prototype.reportRoom
  vi.spyOn(GomokuLobby.prototype, 'reportRoom').mockImplementationOnce(async function (
    this: GomokuLobby,
    report
  ) {
    await original.call(this, report)
    throw new Error('The answer got lost')
  })
}

/** A storage write: an SQL statement with its bindings, `setAlarm` or `deleteAll`. */
type Write = (statement: string, bindings: readonly unknown[]) => boolean

/**
 * Lets the first writes from now on for which `matches` returns true fail, in whichever object that
 * happens. Afterwards storage works again. Any object's storage will do as the sample, because they
 * all share one prototype.
 */
export function failWrite(sample: DurableObjectStorage, matches: Write, times = 1) {
  const fault = { hasFired: false, statement: '' }
  let left = times
  const check = (statement: string, bindings: readonly unknown[] = []) => {
    if (fault.hasFired || !matches(statement, bindings)) return
    fault.hasFired = --left === 0
    fault.statement = statement.trim().replace(/\s+/g, ' ')
    throw new Error('The write failed')
  }
  const sql = Object.getPrototypeOf(sample.sql) as SqlStorage
  const storage = Object.getPrototypeOf(sample) as DurableObjectStorage
  const { exec } = sql
  const { setAlarm, deleteAll } = storage
  vi.spyOn(sql, 'exec').mockImplementation(function (this: SqlStorage, query, ...bindings) {
    if (/^\s*(INSERT|UPDATE|DELETE|CREATE)/.test(query)) check(query, bindings)
    return exec.call(this, query, ...bindings) as ReturnType<typeof exec<never>>
  })
  vi.spyOn(storage, 'setAlarm').mockImplementation(async function (
    this: DurableObjectStorage,
    ...args
  ) {
    check('setAlarm')
    return setAlarm.apply(this, args)
  })
  vi.spyOn(storage, 'deleteAll').mockImplementation(async function (
    this: DurableObjectStorage,
    ...args
  ) {
    check('deleteAll')
    return deleteAll.apply(this, args)
  })
  return fault
}

/**
 * From now on every socket seems to have just sent a heartbeat. Browsers do keep sending them, but the
 * runtime notes their time by the real clock. The state of any object will do as the sample.
 */
export function keepHeartbeats(sample: DurableObjectState): void {
  const state = Object.getPrototypeOf(sample) as DurableObjectState
  vi.spyOn(state, 'getWebSocketAutoResponseTimestamp').mockImplementation(() => new Date())
}

/** No report arrives until the returned function is called. */
export function blockReports(): () => void {
  const spy = vi.spyOn(GomokuLobby.prototype, 'reportRoom').mockImplementation(() => {
    throw new Error('The lobby is out of reach')
  })
  return () => spy.mockRestore()
}

/** Records every report on its way to the lobby. */
export function watchReports() {
  return vi.spyOn(GomokuLobby.prototype, 'reportRoom')
}

/** The lobby cannot reach any room until the returned function is called. */
export function blockRooms(): () => void {
  const unreachable = () => {
    throw new Error('The room is out of reach')
  }
  const spies = [
    vi.spyOn(GomokuRoom.prototype, 'releaseMember').mockImplementation(unreachable),
    vi.spyOn(GomokuRoom.prototype, 'hasMember').mockImplementation(unreachable),
    vi.spyOn(GomokuRoom.prototype, 'checkIn').mockImplementation(unreachable)
  ]
  return () => spies.forEach(spy => spy.mockRestore())
}

/** Every room created from now on gets this code. */
export function forceRoomCode(roomId: string): void {
  const original = crypto.getRandomValues.bind(crypto)
  let draws = 0
  vi.spyOn(crypto, 'getRandomValues').mockImplementation(array => {
    // Only room codes are drawn from 32-bit numbers.
    if (!(array instanceof Uint32Array)) return original(array)
    if (++draws > 100) throw new Error(`Room ${roomId} still exists`)
    return array.fill(Number(roomId)) as typeof array
  })
}

/** Errors that a test provokes do not belong in its output. Returns what was logged. */
export function captureErrors() {
  return vi.spyOn(console, 'error').mockImplementation(() => {})
}
