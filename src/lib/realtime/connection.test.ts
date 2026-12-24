import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backoffDelay } from './backoff'
import {
  RealtimeConnection,
  type Destination,
  type PollResult,
  type RealtimeState,
  type RetryPace
} from './connection'
import { FakeSocket } from './fake-socket'
import type { Reply } from './pending-requests'

const START = new Date('2026-12-22T08:00:00Z').getTime()

/** An echo service: the frame `snapshot` completes a connection, `ack <id>` answers a request. */
function setup({ random = () => 1 }: { random?: () => number } = {}) {
  const sockets: FakeSocket[] = []
  const states: RealtimeState[] = []
  const received: string[] = []
  const lost = vi.fn<(code: number | null) => RetryPace>(() => 'soon')
  const isNeeded = vi.fn(() => true)
  const prepare = vi.fn(async (_: AbortSignal): Promise<Destination<string, string, 'REFUSED'>> => {
    return { url: 'wss://games.test/ws', firstFrame: `hello ${prepare.mock.calls.length}` }
  })
  const connection: RealtimeConnection<string, string, 'REFUSED'> = new RealtimeConnection(
    {
      prepare,
      lost,
      isNeeded,
      receive(text, isLate) {
        received.push(isLate ? `late ${text}` : text)
        const [word, id] = text.split(' ')
        if (word === 'snapshot') connection.confirm()
        if (word === 'accepted') connection.adopt()
        if (word === 'ack') connection.settle(id, { ok: true, ack: text })
      },
      changed: state => states.push(state)
    },
    {
      ping: 'ping',
      pong: 'pong',
      heartbeatIntervalMs: 25_000,
      heartbeatTimeoutMs: 10_000,
      stepTimeoutMs: 10_000,
      reconnectBaseMs: 500,
      reconnectMaxMs: 15_000,
      reconnectResetAfterMs: 5_000,
      requestTimeLimitMs: 15_000,
      pollMinMs: 5_000,
      pollMaxMs: 30_000,
      renewAfterMs: 200_000,
      replacedCode: 4002,
      maxRepeatableRequests: 8,
      createSocket: url => {
        const socket = new FakeSocket(url)
        sockets.push(socket)
        return socket as unknown as WebSocket
      },
      random
    }
  )

  const sync = async () => {
    await pass(0)
    const socket = sockets.at(-1)!
    socket.open()
    socket.receive('snapshot')
    await pass(0)
    return socket
  }
  return {
    connection,
    sockets,
    states,
    received,
    prepare,
    lost,
    isNeeded,
    sync,
    state: () => states.at(-1)!,
    connect: () => {
      connection.connect()
      return sync()
    }
  }
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/** The machine sleeps, or the page is frozen: the clock moves on and nothing runs. */
const freeze = (ms: number) => vi.setSystemTime(Date.now() + ms)
const runNextTimer = () => vi.advanceTimersToNextTimerAsync()

beforeEach(() => {
  vi.useFakeTimers({ now: START })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('backoffDelay', () => {
  const limits = { baseMs: 500, maxMs: 15_000 }

  it('doubles up to the cap', () => {
    const delays = [1, 2, 3, 4, 5, 6, 7, 2000].map(n => backoffDelay(n, limits, () => 1))
    expect(delays).toEqual([500, 1000, 2000, 4000, 8000, 15_000, 15_000, 15_000])
  })

  it('takes away up to half of the delay at random', () => {
    expect(backoffDelay(3, limits, () => 0)).toBe(1000)
    expect(backoffDelay(3, limits, () => 0.5)).toBe(1500)
  })
})

describe('connecting', () => {
  it('prepares, opens, authenticates and is synced with the first snapshot', async () => {
    const { connection, sockets, states, connect } = setup()
    await connect()
    expect(sockets).toHaveLength(1)
    expect(sockets[0].sent).toEqual(['hello 1', 'ping'])
    expect(states).toEqual([
      { status: 'connecting', attempt: 0, retryAt: null },
      { status: 'synced', attempt: 0, retryAt: null }
    ])
    expect(connection.status).toBe('synced')
  })

  it.each([
    ['the socket does not open', () => {}],
    ['no snapshot arrives', (socket: FakeSocket) => socket.open()]
  ])('gives up after 10 s when %s', async (_, act) => {
    const { connection, sockets, lost, state } = setup()
    connection.connect()
    await pass(0)
    act(sockets[0])
    await pass(9_999)
    expect(state().status).toBe('connecting')
    await pass(1)
    expect(lost).toHaveBeenCalledExactlyOnceWith(null)
    expect(state()).toEqual({ status: 'waiting', attempt: 1, retryAt: Date.now() + 500 })
    expect(sockets[0].readyState).toBe(WebSocket.CLOSED)
  })

  it('retries when the preparation fails or throws', async () => {
    const { connection, prepare, sockets, sync, state } = setup()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    prepare.mockRejectedValueOnce(new Error('bug'))
    connection.connect()
    await pass(0)
    expect(state()).toMatchObject({ status: 'waiting', attempt: 1 })
    await pass(500)
    await sync()
    expect(state().status).toBe('synced')
    expect(sockets).toHaveLength(1)
    error.mockRestore()
  })
})

describe('retrying', () => {
  it('backs off further with every failure and prepares anew each time', async () => {
    const { connection, sockets, prepare, state } = setup()
    connection.connect()
    for (const [index, delay] of [500, 1000, 2000, 4000, 8000, 15_000, 15_000].entries()) {
      await pass(0)
      expect(sockets).toHaveLength(index + 1)
      sockets[index].drop()
      expect(state()).toEqual({
        status: 'waiting',
        attempt: index + 1,
        retryAt: Date.now() + delay
      })
      await pass(delay - 1)
      expect(prepare).toHaveBeenCalledTimes(index + 1)
      await pass(1)
    }
  })

  it('starts over only after a connection that lasted', async () => {
    const { connect, sockets, sync, state } = setup()
    await connect()
    await pass(4_999)
    sockets[0].drop()
    expect(state().attempt).toBe(1)
    await pass(500)
    await sync()
    expect(state().attempt).toBe(0)
    sockets[1].drop()
    expect(state().attempt).toBe(2)
    await pass(1000)
    await sync()
    await pass(5_000)
    sockets[2].drop()
    expect(state().attempt).toBe(1)
  })

  it('waits the longest time when the server asked for quiet', async () => {
    const { connect, sockets, lost, state } = setup()
    await connect()
    lost.mockReturnValueOnce('slow')
    sockets[0].drop()
    expect(state().retryAt).toBe(Date.now() + 15_000)
  })

  it('leaves the next step to a handler that connects or stops by itself', async () => {
    const { connection, connect, sockets, lost, state } = setup()
    await connect()
    lost.mockImplementationOnce(() => {
      connection.connect()
      return 'soon'
    })
    sockets[0].drop()
    expect(state().status).toBe('connecting')
    await pass(0)
    expect(sockets).toHaveLength(2)

    lost.mockImplementationOnce(() => {
      connection.stop('REFUSED')
      return 'soon'
    })
    sockets[1].drop()
    expect(state()).toEqual({ status: 'idle', attempt: 0, retryAt: null })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('superseded attempts', () => {
  it('ignores every late callback', async () => {
    const { connection, connect, sockets, sync, lost } = setup()
    await connect()
    const { onopen, onmessage, onclose } = sockets[0]
    connection.connect()
    onclose!({ code: 4002 })
    onmessage!({ data: 'snapshot' })
    expect(connection.status).toBe('connecting')
    await sync()
    onopen!()
    onclose!({ code: 4002 })
    expect(connection.status).toBe('synced')
    expect(lost).not.toHaveBeenCalled()
    expect(sockets[0].readyState).toBe(WebSocket.CLOSED)
  })

  it('aborts a preparation and ignores its result', async () => {
    const { connection, prepare, sockets } = setup()
    let finish!: (value: { url: string; firstFrame: string }) => void
    prepare.mockImplementationOnce(() => new Promise(resolve => (finish = resolve)))
    connection.connect()
    const signal = prepare.mock.calls[0][0]
    connection.connect()
    expect(signal.aborted).toBe(true)
    await pass(0)
    finish({ url: 'wss://late.test', firstFrame: 'late' })
    await pass(0)
    expect(sockets.map(socket => socket.url)).toEqual(['wss://games.test/ws'])
  })

  it('abandons a connection or an attempt, but nothing that is not there', async () => {
    const { connection, connect, prepare, sockets, state, lost } = setup()
    connection.abandon()
    expect(lost).not.toHaveBeenCalled()
    connection.connect()
    connection.abandon()
    expect(prepare.mock.calls[0][0].aborted).toBe(true)
    expect(state()).toEqual({ status: 'waiting', attempt: 1, retryAt: START + 500 })
    await pass(100)
    connection.abandon()
    expect(state()).toEqual({ status: 'waiting', attempt: 1, retryAt: START + 500 })

    const socket = await connect()
    connection.abandon()
    expect(socket.readyState).toBe(WebSocket.CLOSED)
    expect(state()).toMatchObject({ status: 'waiting', attempt: 2 })
    expect(sockets).toHaveLength(1)
  })

  it('leaves nothing behind after stop()', async () => {
    const { connection, connect, sockets, state } = setup()
    await connect()
    connection.stop('REFUSED')
    expect(state().status).toBe('idle')
    expect(sockets[0].readyState).toBe(WebSocket.CLOSED)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('heartbeat', () => {
  it('pings every 25 s, even while frames keep arriving', async () => {
    const { connect } = setup()
    const socket = await connect()
    for (let second = 0; second < 100; second++) {
      socket.receive('news')
      await pass(1000)
    }
    expect(socket.pings).toBe(5)
  })

  it('drops a connection that stays silent for 10 s after a ping', async () => {
    const { connect, state, lost } = setup()
    const socket = await connect()
    socket.isAlive = false
    await pass(25_000 + 9_999)
    expect(state().status).toBe('synced')
    await pass(1)
    expect(lost).toHaveBeenCalledExactlyOnceWith(null)
    expect(state()).toMatchObject({ status: 'waiting', attempt: 1 })
  })

  it('accepts any frame as a sign of life', async () => {
    const { connect, state } = setup()
    const socket = await connect()
    socket.isAlive = false
    await pass(26_000)
    socket.receive('news')
    await pass(20_000)
    expect(state().status).toBe('synced')
  })

  it('survives timers that are throttled to one a minute', async () => {
    const { connect, state } = setup()
    const socket = await connect()
    for (let minute = 1; minute <= 5; minute++) {
      freeze(60_000)
      await runNextTimer()
      expect(state().status).toBe('synced')
      expect(socket.pings).toBe(1 + minute)
    }
  })

  it('asks once more when the timer is late, and then gives up', async () => {
    const { connect, state } = setup()
    const socket = await connect()
    socket.isAlive = false
    await pass(25_000)
    expect(socket.pings).toBe(2)

    // The answer is queued behind the overdue timer of a page that was frozen.
    freeze(60_000)
    await runNextTimer()
    expect(state().status).toBe('synced')
    socket.receive('pong')
    await pass(25_000)
    expect(state().status).toBe('synced')

    freeze(60_000)
    await runNextTimer()
    expect(state().status).toBe('synced')
    freeze(60_000)
    await runNextTimer()
    expect(state().status).toBe('waiting')
  })

  it('keeps its pace when the clock is set back, and so does the renewal', async () => {
    const { connect, sockets } = setup()
    const socket = await connect()
    vi.setSystemTime(START - 3_600_000)
    await pass(35_000)
    expect(socket.pings).toBe(2)
    await pass(165_000)
    expect(sockets).toHaveLength(2)
  })
})

describe('waking up', () => {
  it.each(['online', 'visible'] as const)('retries at once when %s', async reason => {
    const { connection, connect, sockets, state } = setup()
    await connect()
    sockets[0].drop()
    connection.wake(reason)
    expect(state()).toMatchObject({ status: 'connecting', attempt: 1 })
    await pass(0)
    expect(sockets).toHaveLength(2)
    await pass(500)
    expect(sockets).toHaveLength(2)
  })

  it('checks a synced connection at once instead of at the next beat', async () => {
    const { connection, connect, state } = setup()
    const socket = await connect()
    await pass(5_000)
    socket.isAlive = false
    connection.wake('visible')
    expect(socket.pings).toBe(2)
    await pass(10_000)
    expect(state().status).toBe('waiting')
  })

  it('gives a dead connection no more time however often the page is shown', async () => {
    const { connection, connect, state } = setup()
    const socket = await connect()
    await pass(1_000)
    socket.isAlive = false
    void connection.request('a', 'do a')
    for (let second = 1; second < 10; second++) {
      await pass(1_000)
      connection.wake('visible')
    }
    expect(state().status).toBe('synced')
    expect(socket.pings).toBe(2)
    await pass(1_000)
    expect(state().status).toBe('waiting')
  })

  it('still asks once more when a frozen page is shown again', async () => {
    const { connection, connect, state } = setup()
    const socket = await connect()
    socket.isAlive = false
    await pass(25_000)
    freeze(60_000)
    connection.wake('visible')
    await runNextTimer()
    expect(state().status).toBe('synced')
    expect(socket.pings).toBe(3)
    socket.receive('pong')
    await pass(20_000)
    expect(state().status).toBe('synced')
  })

  it('does not trust a socket that looks open when the network is back', async () => {
    const { connection, connect, sockets, state } = setup()
    const socket = await connect()
    connection.wake('online')
    expect(state().status).toBe('connecting')
    expect(socket.readyState).toBe(WebSocket.CLOSED)
    await pass(0)
    expect(sockets).toHaveLength(2)
  })

  it('replaces a socket that closed without telling', async () => {
    const { connection, connect, state } = setup()
    const socket = await connect()
    socket.readyState = WebSocket.CLOSED
    connection.wake('visible')
    expect(state().status).toBe('waiting')
  })

  it('restarts an attempt that froze, and leaves a fresh one alone', async () => {
    const { connection, sockets } = setup()
    connection.connect()
    await pass(0)
    connection.wake('visible')
    await pass(0)
    expect(sockets).toHaveLength(1)
    freeze(10_000)
    connection.wake('visible')
    await pass(0)
    expect(sockets).toHaveLength(2)
  })

  it('restarts any attempt when the network changed', async () => {
    const { connection, sockets } = setup()
    connection.connect()
    await pass(0)
    connection.wake('online')
    await pass(0)
    expect(sockets).toHaveLength(2)
  })

  it('does nothing while stopped', async () => {
    const { connection, connect, sockets } = setup()
    await connect()
    connection.stop('REFUSED')
    connection.wake('online')
    connection.wake('visible')
    await pass(60_000)
    expect(sockets).toHaveLength(1)
  })
})

describe('requests', () => {
  it('settles with the reply', async () => {
    const { connection, connect } = setup()
    const socket = await connect()
    const first = connection.request('a', 'do a')
    const second = connection.request('b', 'do b')
    expect(socket.sent).toEqual(expect.arrayContaining(['"do a"', '"do b"']))
    connection.settle('b', { ok: false, code: 'REFUSED' })
    socket.receive('ack a')
    socket.receive('ack a')
    expect(await first).toEqual({ ok: true, ack: 'ack a' })
    expect(await second).toEqual({ ok: false, code: 'REFUSED' })
  })

  it('finds out that the connection is dead in time to be repeated', async () => {
    const { connection, connect, sync } = setup()
    const socket = await connect()
    await pass(1_000)
    socket.isAlive = false
    const reply = connection.request('a', 'do a')
    await pass(10_500)
    const next = await sync()
    expect(next).not.toBe(socket)
    expect(next.sent).toContain('"do a"')
    next.receive('ack a')
    expect(await reply).toEqual({ ok: true, ack: 'ack a' })
  })

  it('is refused while not synced', async () => {
    const { connection } = setup()
    connection.connect()
    expect(await connection.request('a', 'do a')).toEqual({ ok: false, code: 'NOT_CONNECTED' })
  })

  it('is repeated unchanged on the next connection, whose reply settles it', async () => {
    const { connection, connect, sync } = setup()
    const socket = await connect()
    const reply = connection.request('a', 'do a')
    socket.drop()
    await pass(500)
    const next = await sync()
    expect(next.sent).toEqual(['hello 2', '"do a"', 'ping'])
    next.receive('ack a')
    expect(await reply).toEqual({ ok: true, ack: 'ack a' })
    next.drop()
    await pass(1000)
    expect((await sync()).sent).toEqual(['hello 3', 'ping'])
  })

  it('fails after 15 s, connected or not', async () => {
    const { connection, connect } = setup()
    const socket = await connect()
    const answered = vi.fn()
    void connection.request('a', 'do a').then(answered)
    socket.drop()
    await pass(14_999)
    expect(answered).not.toHaveBeenCalled()
    await pass(1)
    expect(answered).toHaveBeenCalledExactlyOnceWith({ ok: false, code: 'TIMEOUT' })
  })

  it('goes by the clock when the page was frozen', async () => {
    const { connection, connect, sync } = setup()
    const socket = await connect()
    const reply = connection.request('a', 'do a')
    socket.drop()
    freeze(15_000)
    connection.wake('visible')
    const next = await sync()
    expect(next.sent).not.toContain('"do a"')
    expect(await reply).toEqual({ ok: false, code: 'TIMEOUT' })
  })

  it('does not look new because the clock was set back', async () => {
    const { connection, connect, sync } = setup()
    const socket = await connect()
    const reply = connection.request('a', 'do a')
    socket.drop()
    freeze(-3_600_000)
    connection.wake('visible')
    const next = await sync()
    expect(next.sent).not.toContain('"do a"')
    expect(await reply).toEqual({ ok: false, code: 'TIMEOUT' })
  })

  it('is not repeated when it must not survive the connection', async () => {
    const { connection, connect, sync } = setup()
    const socket = await connect()
    const reply = connection.request('a', 'do a', { survivesReconnect: false })
    socket.drop()
    expect(await reply).toEqual({ ok: false, code: 'TIMEOUT' })
    await pass(500)
    expect((await sync()).sent).not.toContain('"do a"')
  })

  it('is limited to 8 that the server may have to recognise', async () => {
    const { connection, connect } = setup()
    const socket = await connect()
    for (let i = 1; i <= 8; i++) void connection.request(`id${i}`, `do ${i}`)
    expect(await connection.request('id9', 'do 9')).toEqual({ ok: false, code: 'RATE_LIMITED' })
    expect(socket.sent).not.toContain('"do 9"')
    void connection.request('leave', 'do leave', { survivesReconnect: false })
    expect(socket.sent).toContain('"do leave"')
    socket.receive('ack id1')
    void connection.request('id10', 'do 10')
    expect(socket.sent).toContain('"do 10"')
  })

  it('settles everything on stop() and on failRequests()', async () => {
    const { connection, connect } = setup()
    await connect()
    const first = connection.request('a', 'do a')
    connection.failRequests('TIMEOUT')
    expect(await first).toEqual({ ok: false, code: 'TIMEOUT' })
    const second = connection.request('b', 'do b', { survivesReconnect: false })
    connection.stop('REFUSED')
    expect(await second).toEqual({ ok: false, code: 'REFUSED' })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('renewal', () => {
  /** A connection that has just begun to prepare the next one. */
  async function aged() {
    const harness = setup()
    const old = await harness.connect()
    await pass(200_000)
    expect(harness.sockets).toHaveLength(2)
    const next = harness.sockets[1]
    const statesBefore = harness.states.length
    return { ...harness, old, next, isUnnoticed: () => harness.states.length === statesBefore }
  }

  it('moves on to a new connection without a change of the status', async () => {
    const { connection, old, next, sockets, lost, received, isUnnoticed } = await aged()
    next.open()
    expect(next.sent).toEqual(['hello 2'])
    next.receive('accepted')
    next.receive('news')
    old.receive('last words')
    old.drop(4002)
    expect(received.slice(-3)).toEqual(['accepted', 'news', 'late last words'])
    void connection.request('a', 'do a')
    expect(next.sent).toContain('"do a"')
    expect(old.sent).not.toContain('"do a"')
    await pass(199_000)
    expect(sockets).toHaveLength(2)
    expect(isUnnoticed()).toBe(true)
    expect(lost).not.toHaveBeenCalled()
  })

  it('comes earlier for some, at any moment, so that clients do not stay in step', async () => {
    const { connect, sockets } = setup({ random: () => 0.25 })
    await connect()
    await pass(162_499)
    expect(sockets).toHaveLength(1)
    await pass(1)
    expect(sockets).toHaveLength(2)
  })

  it('waits for the answer when the old connection is closed before it arrives', async () => {
    const { connection, old, next, lost, isUnnoticed } = await aged()
    const early = connection.request('a', 'do a')
    next.open()
    old.drop(4002)
    const late = connection.request('b', 'do b')
    await pass(9_000)
    expect(isUnnoticed()).toBe(true)
    expect(next.sent).toEqual(['hello 2'])
    next.receive('accepted')
    expect(next.sent).toEqual(['hello 2', '"do a"', '"do b"', 'ping'])
    next.receive('ack a')
    next.receive('ack b')
    expect(await early).toEqual({ ok: true, ack: 'ack a' })
    expect(await late).toEqual({ ok: true, ack: 'ack b' })
    await pass(60_000)
    expect(isUnnoticed()).toBe(true)
    expect(lost).not.toHaveBeenCalled()
  })

  it('waits for it whatever happens on the page, and starts nothing else', async () => {
    const { connection, old, next, sockets, lost, isUnnoticed } = await aged()
    // The new connection has been slow to open, so the time for another attempt is near.
    await pass(15_000)
    next.open()
    old.readyState = WebSocket.CLOSING
    connection.wake('visible')
    old.drop(4002)
    connection.wake('visible')
    await pass(9_000)
    expect(next.isOpen).toBe(true)
    next.receive('accepted')
    await pass(60_000)
    expect(sockets).toHaveLength(2)
    expect(isUnnoticed()).toBe(true)
    expect(lost).not.toHaveBeenCalled()
  })

  it('counts the age from the beginning of the socket', async () => {
    const { connection, sockets } = setup()
    connection.connect()
    await pass(9_000)
    sockets[0].open()
    await pass(9_000)
    sockets[0].receive('snapshot')
    await pass(200_000 - 18_000 - 1)
    expect(sockets).toHaveLength(1)
    await pass(1)
    expect(sockets).toHaveLength(2)

    await pass(9_000)
    sockets[1].open()
    await pass(9_000)
    sockets[1].receive('accepted')
    await pass(200_000 - 18_000 - 1)
    expect(sockets).toHaveLength(2)
    await pass(1)
    expect(sockets).toHaveLength(3)
  })

  it('connects anew without a pause when that answer does not come within 10 s', async () => {
    const { connection, old, next, sockets, state, sync } = await aged()
    next.open()
    old.drop(4002)
    await pass(5_000)
    const reply = connection.request('a', 'do a')
    await pass(4_999)
    expect(state().status).toBe('synced')
    await pass(1)
    expect(state()).toEqual({ status: 'connecting', attempt: 0, retryAt: null })
    expect(next.readyState).toBe(WebSocket.CLOSED)
    expect(sockets).toHaveLength(3)
    const third = await sync()
    expect(third.sent).toContain('"do a"')
    third.receive('ack a')
    expect(await reply).toEqual({ ok: true, ack: 'ack a' })
  })

  it('does not wait twice for it in a page whose timers run late', async () => {
    const { old, next, sockets, state } = await aged()
    next.open()
    old.drop(4002)
    freeze(60_000)
    await runNextTimer()
    expect(state().status).toBe('connecting')
    expect(sockets).toHaveLength(3)
  })

  it('repeats what the old connection left unanswered', async () => {
    const { connection, next } = await aged()
    const move = connection.request('a', 'do a')
    const leave = connection.request('b', 'do b', { survivesReconnect: false })
    next.open()
    next.receive('accepted')
    expect(await leave).toEqual({ ok: false, code: 'TIMEOUT' })
    expect(next.sent).toEqual(['hello 2', '"do a"', 'ping'])
    next.receive('ack a')
    expect(await move).toEqual({ ok: true, ack: 'ack a' })
  })

  it('keeps the old connection when the new one fails, and tries again', async () => {
    const { old, next, sockets, lost, isUnnoticed } = await aged()
    next.open()
    next.drop(4001)
    await pass(20_000)
    expect(sockets).toHaveLength(3)
    sockets[2].drop()
    await pass(20_000)
    expect(sockets).toHaveLength(4)
    expect(old.isOpen).toBe(true)
    expect(isUnnoticed()).toBe(true)
    expect(lost).not.toHaveBeenCalled()
  })

  it('replaces a new connection that hangs', async () => {
    const { next, sockets, isUnnoticed } = await aged()
    await pass(20_000)
    expect(next.readyState).toBe(WebSocket.CLOSED)
    expect(sockets).toHaveLength(3)
    expect(isUnnoticed()).toBe(true)
  })

  it('does not wait for a pause between requests', async () => {
    const { connection, connect, sockets } = setup()
    const socket = await connect()
    for (let second = 1; second <= 201; second++) {
      void connection.request(`id${second}`, `do ${second}`)
      await pass(500)
      socket.receive(`ack id${second}`)
      await pass(500)
    }
    expect(sockets).toHaveLength(2)
  })

  it('reports that another tab has taken over', async () => {
    const { old, next, lost } = await aged()
    next.open()
    old.drop(4002)
    next.drop(4002)
    expect(lost).toHaveBeenCalledExactlyOnceWith(4002)

    const later = await aged()
    later.next.open()
    later.next.receive('accepted')
    later.next.drop(4002)
    expect(later.lost).toHaveBeenCalledExactlyOnceWith(4002)
  })

  it('does not take a new connection that broke before the answer for another tab', async () => {
    const { old, next, sockets, lost, state } = await aged()
    next.open()
    next.drop()
    expect(state().status).toBe('synced')
    old.drop(4002)
    expect(lost).toHaveBeenCalledExactlyOnceWith(null)
    await pass(500)
    expect(sockets).toHaveLength(3)
  })

  it('takes a connection that breaks in the meantime for lost', async () => {
    const { old, next, lost, state } = await aged()
    next.open()
    old.drop()
    expect(lost).toHaveBeenCalledExactlyOnceWith(1006)
    expect(state().status).toBe('waiting')
    expect(next.readyState).toBe(WebSocket.CLOSED)
  })

  it('leaves nothing behind after stop()', async () => {
    const { connection, old, next } = await aged()
    next.open()
    next.receive('accepted')
    connection.stop('REFUSED')
    expect([old.isOpen, next.isOpen]).toEqual([false, false])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('resting', () => {
  /** A connection that has been given up because nobody needs it. */
  async function rested(connectedForMs = 0) {
    const harness = setup()
    const socket = await harness.connect()
    await pass(connectedForMs)
    harness.isNeeded.mockReturnValue(false)
    await pass(25_000)
    return { ...harness, socket }
  }

  it('begins at the next beat after the connection is no longer needed', async () => {
    const { connect, isNeeded, lost, state } = setup()
    const socket = await connect()
    isNeeded.mockReturnValue(false)
    await pass(24_999)
    expect(state().status).toBe('synced')
    await pass(1)
    expect(state()).toEqual({ status: 'resting', attempt: 0, retryAt: null })
    expect(socket.readyState).toBe(WebSocket.CLOSED)
    expect(socket.pings).toBe(1)
    expect(lost).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ends when the page is shown, whatever happens to the network before', async () => {
    const { connection, sockets, isNeeded, sync, state } = await rested()
    connection.abandon()
    connection.wake('online')
    await pass(600_000)
    expect(state().status).toBe('resting')
    expect(sockets).toHaveLength(1)

    isNeeded.mockReturnValue(true)
    connection.wake('visible')
    expect(state()).toEqual({ status: 'connecting', attempt: 0, retryAt: null })
    await sync()
    expect(state().status).toBe('synced')
    expect(sockets).toHaveLength(2)
  })

  it('takes a renewal along that is under way', async () => {
    const { sockets, state } = await rested(200_000)
    expect(state().status).toBe('resting')
    // The first attempt at it hung, so a second one has begun.
    expect(sockets.map(({ readyState }) => readyState)).toEqual(Array(3).fill(WebSocket.CLOSED))
  })

  it('refuses requests', async () => {
    const { connection } = await rested()
    expect(await connection.request('a', 'do a')).toEqual({ ok: false, code: 'NOT_CONNECTED' })
  })

  it('begins instead of the next attempt if nobody needs one', async () => {
    const { connect, isNeeded, prepare, state } = setup()
    const socket = await connect()
    socket.drop()
    isNeeded.mockReturnValue(false)
    await pass(500)
    expect(state()).toEqual({ status: 'resting', attempt: 1, retryAt: null })
    expect(prepare).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('polling', () => {
  type Answer = Reply<string, 'REFUSED'>

  /** Every poll works and finds nothing new, and every request is answered, unless a test differs. */
  function setupPolled() {
    const harness = setup()
    const { connection, prepare } = harness
    const pollTimes: number[] = []
    const poll = vi.fn(async (_: AbortSignal): Promise<PollResult> => {
      pollTimes.push(Date.now() - START)
      connection.confirm()
      return 'unchanged'
    })
    const send = vi.fn(
      async (frame: string, _: AbortSignal, _isRepeated: boolean): Promise<Answer | null> => {
        return { ok: true, ack: `done: ${frame}` }
      }
    )
    prepare.mockImplementation(async () => ({ poll, send }))
    const connect = () => {
      connection.connect()
      return pass(0)
    }
    return { ...harness, poll, send, pollTimes, connect }
  }

  /** Lets a test decide when and how one call ends. */
  function hold<T>() {
    let finish!: (value: T) => void
    const promise = new Promise<T>(resolve => (finish = resolve))
    return { finish, answer: () => promise }
  }

  it('is synced with the first answer and needs no socket', async () => {
    const { connect, sockets, states } = setupPolled()
    await connect()
    expect(states).toEqual([
      { status: 'connecting', attempt: 0, retryAt: null },
      { status: 'synced', attempt: 0, retryAt: null }
    ])
    await pass(600_000)
    expect(states).toHaveLength(2)
    expect(sockets).toHaveLength(0)
  })

  it('slows down while nothing changes, and starts over with a change', async () => {
    const { connect, poll, pollTimes } = setupPolled()
    await connect()
    await pass(130_000)
    expect(pollTimes).toEqual([0, 5_000, 12_500, 23_750, 40_625, 65_937, 95_937, 125_937])

    pollTimes.length = 0
    poll.mockResolvedValueOnce('changed')
    await pass(25_937)
    await pass(5_000)
    expect(pollTimes).toEqual([160_937])
  })

  it('polls at once on request, and starts over with the pace', async () => {
    const { connection, connect, poll, pollTimes } = setupPolled()
    await connect()
    await pass(30_000)
    pollTimes.length = 0
    poll.mockResolvedValueOnce('changed')
    expect(await connection.refresh()).toBe('changed')
    expect(await connection.refresh()).toBe('unchanged')
    await pass(12_500)
    expect(pollTimes).toEqual([30_000, 35_000, 42_500])
  })

  it('replaces a poll under way with the one that was asked for', async () => {
    const { connection, connect, poll } = setupPolled()
    await connect()
    const late = hold<PollResult>()
    poll.mockImplementationOnce(late.answer)
    const first = connection.refresh()
    const second = connection.refresh()
    expect(poll.mock.calls.map(([signal]) => signal.aborted)).toEqual([false, true, false])
    late.finish('changed')
    expect(await Promise.all([first, second])).toEqual(['unchanged', 'unchanged'])
    await pass(4_999)
    expect(poll).toHaveBeenCalledTimes(3)
    await pass(1)
    expect(poll).toHaveBeenCalledTimes(4)
  })

  it('does not keep somebody waiting who uses the page', async () => {
    const { connection, connect, pollTimes } = setupPolled()
    await connect()
    await pass(25_000)
    pollTimes.length = 0
    connection.hurry()
    await pass(3_749)
    expect(pollTimes).toEqual([])
    await pass(1)
    expect(pollTimes).toEqual([28_750])

    await pass(7_000)
    connection.hurry()
    await pass(0)
    expect(pollTimes).toEqual([28_750, 35_750])
  })

  it('polls no more often than every 5 s for somebody who never stops', async () => {
    const { connection, connect, pollTimes } = setupPolled()
    await connect()
    for (let step = 1; step <= 210; step++) {
      await pass(100)
      connection.hurry()
    }
    expect(pollTimes).toEqual([0, 5_000, 10_000, 15_000, 20_000])
  })

  it('stays synced without a poll while nobody needs one', async () => {
    const { connection, connect, isNeeded, pollTimes, states } = setupPolled()
    await connect()
    isNeeded.mockReturnValue(false)
    await pass(600_000)
    expect(pollTimes).toEqual([0])
    expect(vi.getTimerCount()).toBe(0)

    isNeeded.mockReturnValue(true)
    connection.wake('visible')
    await pass(5_000)
    expect(pollTimes).toEqual([0, 600_000, 605_000])
    expect(states).toHaveLength(2)
  })

  it('asks once more before a connection counts as lost', async () => {
    const { connect, poll, lost, state, states } = setupPolled()
    await connect()
    poll.mockResolvedValueOnce('soon')
    await pass(5_000)
    expect(poll).toHaveBeenCalledTimes(3)
    expect(states).toHaveLength(2)

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    poll.mockResolvedValueOnce('soon').mockRejectedValueOnce(new Error('bug'))
    await pass(7_500)
    expect(poll).toHaveBeenCalledTimes(5)
    expect(lost).toHaveBeenCalledExactlyOnceWith(null)
    expect(state()).toEqual({ status: 'waiting', attempt: 1, retryAt: Date.now() + 500 })
    await pass(500)
    expect(state().status).toBe('synced')
    error.mockRestore()
  })

  it('goes on with what it has when the server wants fewer polls', async () => {
    const { connection, connect, poll, pollTimes, states } = setupPolled()
    await connect()
    poll.mockResolvedValueOnce('slow')
    expect(await connection.refresh()).toBe('slow')
    await pass(30_000)
    expect(pollTimes).toEqual([0, 30_000])
    expect(states).toHaveLength(2)
  })

  it.each([
    ['soon', 500],
    ['slow', 15_000]
  ] as const)('tries again when the first poll fails: %s', async (pace, delay) => {
    const { connect, poll, state } = setupPolled()
    poll.mockResolvedValueOnce(pace)
    await connect()
    expect(state()).toEqual({ status: 'waiting', attempt: 1, retryAt: START + delay })
    await pass(delay)
    expect(state().status).toBe('synced')
  })

  it('settles a request with the answer to it, and polls at once', async () => {
    const { connection, connect, send, poll } = setupPolled()
    await connect()
    await pass(1_000)
    const outdated = hold<PollResult>()
    poll.mockImplementationOnce(outdated.answer)
    void connection.refresh()
    expect(await connection.request('a', 'do a')).toEqual({ ok: true, ack: 'done: do a' })
    expect(send).toHaveBeenCalledExactlyOnceWith('do a', expect.any(AbortSignal), false)
    await pass(0)
    expect(poll.mock.calls.map(([signal]) => signal.aborted)).toEqual([false, true, false])
    outdated.finish('soon')
    await pass(5_000)
    expect(poll).toHaveBeenCalledTimes(4)
  })

  it('repeats a request without an answer as soon as a poll has worked', async () => {
    const { connection, connect, send, poll, state } = setupPolled()
    await connect()
    send.mockResolvedValueOnce(null)
    const reply = connection.request('a', 'do a')
    const leave = connection.request('b', 'do b', { survivesReconnect: false })
    await pass(0)
    expect(state()).toMatchObject({ status: 'waiting', attempt: 1 })
    expect(await leave).toEqual({ ok: false, code: 'TIMEOUT' })
    poll.mockResolvedValueOnce('soon')
    await pass(500)
    expect(send).toHaveBeenCalledTimes(2)
    await pass(1_000)
    expect(send.mock.calls.map(([frame, _, isRepeated]) => [frame, isRepeated])).toEqual([
      ['do a', false],
      ['do b', false],
      ['do a', true]
    ])
    expect(await reply).toEqual({ ok: true, ack: 'done: do a' })
  })

  it('ignores whatever comes too late', async () => {
    const { connection, connect, poll, send, state } = setupPolled()
    await connect()
    const latePoll = hold<PollResult>()
    const lateReply = hold<Answer | null>()
    poll.mockImplementationOnce(latePoll.answer)
    send.mockImplementationOnce(lateReply.answer)
    const refresh = connection.refresh()
    const reply = connection.request('a', 'do a')
    connection.wake('online')
    expect(await refresh).toBe('soon')
    expect(poll.mock.calls[1][0].aborted).toBe(true)
    expect(send.mock.calls[0][1].aborted).toBe(true)
    latePoll.finish('soon')
    lateReply.finish(null)
    await pass(0)
    expect(await reply).toEqual({ ok: true, ack: 'done: do a' })
    expect(state()).toEqual({ status: 'synced', attempt: 0, retryAt: null })
    // One for each attempt, the one that was too late, and one after the reply
    expect(poll).toHaveBeenCalledTimes(4)
  })

  it('replaces a first poll that froze with the page, and leaves a fresh one alone', async () => {
    const { connection, prepare, poll, send, state } = setupPolled()
    poll.mockImplementation(hold<PollResult>().answer)
    const preparation = hold<{ poll: typeof poll; send: typeof send }>()
    prepare.mockImplementationOnce(preparation.answer)
    connection.connect()
    await pass(9_000)
    preparation.finish({ poll, send })
    await pass(1_000)
    connection.wake('visible')
    await pass(0)
    expect(poll).toHaveBeenCalledTimes(1)
    freeze(9_000)
    connection.wake('visible')
    await pass(0)
    expect(poll).toHaveBeenCalledTimes(2)
    expect(state().status).toBe('connecting')
  })

  it('ends when the next destination has a socket', async () => {
    const { connection, connect, prepare, poll, sync } = setupPolled()
    await connect()
    prepare.mockResolvedValueOnce({ url: 'wss://games.test/ws', firstFrame: 'hello' })
    connection.connect()
    const socket = await sync()
    connection.hurry()
    expect(await connection.refresh()).toBe('soon')
    await pass(60_000)
    expect(poll).toHaveBeenCalledOnce()
    expect(socket.isOpen).toBe(true)
  })

  it('leaves nothing behind after stop()', async () => {
    const { connection, connect, poll, send } = setupPolled()
    await connect()
    poll.mockImplementationOnce(hold<PollResult>().answer)
    send.mockImplementationOnce(hold<Answer | null>().answer)
    const refresh = connection.refresh()
    const reply = connection.request('a', 'do a')
    connection.stop('REFUSED')
    expect(await refresh).toBe('soon')
    expect(await reply).toEqual({ ok: false, code: 'REFUSED' })
    expect(poll.mock.calls[1][0].aborted).toBe(true)
    expect(send.mock.calls[0][1].aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})
