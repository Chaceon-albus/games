import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backoffDelay } from './backoff'
import { RealtimeConnection, type RealtimeState, type RetryPace } from './connection'
import { FakeSocket } from './fake-socket'

const START = new Date('2026-12-22T08:00:00Z').getTime()

/** An echo service: the frame `snapshot` completes a connection, `ack <id>` answers a request. */
function setup({ random = () => 1 } = {}) {
  const sockets: FakeSocket[] = []
  const states: RealtimeState[] = []
  const lost = vi.fn<(code: number | null) => RetryPace>(() => 'soon')
  const prepare = vi.fn(async (_: AbortSignal) => {
    return { url: 'wss://games.test/ws', firstFrame: `hello ${prepare.mock.calls.length}` }
  })
  const connection: RealtimeConnection<string, 'REFUSED'> = new RealtimeConnection(
    {
      prepare,
      lost,
      receive(text) {
        const [word, id] = text.split(' ')
        if (word === 'snapshot') connection.confirm()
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
    prepare,
    lost,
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
      await vi.runOnlyPendingTimersAsync()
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
    await vi.runOnlyPendingTimersAsync()
    expect(state().status).toBe('synced')
    socket.receive('pong')
    await pass(25_000)
    expect(state().status).toBe('synced')

    freeze(60_000)
    await vi.runOnlyPendingTimersAsync()
    expect(state().status).toBe('synced')
    freeze(60_000)
    await vi.runOnlyPendingTimersAsync()
    expect(state().status).toBe('waiting')
  })

  it('keeps its pace when the clock is set back', async () => {
    const { connect } = setup()
    const socket = await connect()
    vi.setSystemTime(START - 3_600_000)
    await pass(35_000)
    expect(socket.pings).toBe(2)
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
    await vi.runOnlyPendingTimersAsync()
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
    expect(socket.sent).toEqual(expect.arrayContaining(['do a', 'do b']))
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
    expect(next.sent).toContain('do a')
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
    expect(next.sent).toEqual(['hello 2', 'do a', 'ping'])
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
    expect(next.sent).not.toContain('do a')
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
    expect(next.sent).not.toContain('do a')
    expect(await reply).toEqual({ ok: false, code: 'TIMEOUT' })
  })

  it('is not repeated when it must not survive the connection', async () => {
    const { connection, connect, sync } = setup()
    const socket = await connect()
    const reply = connection.request('a', 'do a', { survivesReconnect: false })
    socket.drop()
    expect(await reply).toEqual({ ok: false, code: 'TIMEOUT' })
    await pass(500)
    expect((await sync()).sent).not.toContain('do a')
  })

  it('is limited to 8 that the server may have to recognise', async () => {
    const { connection, connect } = setup()
    const socket = await connect()
    for (let i = 1; i <= 8; i++) void connection.request(`id${i}`, `do ${i}`)
    expect(await connection.request('id9', 'do 9')).toEqual({ ok: false, code: 'RATE_LIMITED' })
    expect(socket.sent).not.toContain('do 9')
    void connection.request('leave', 'do leave', { survivesReconnect: false })
    expect(socket.sent).toContain('do leave')
    socket.receive('ack id1')
    void connection.request('id10', 'do 10')
    expect(socket.sent).toContain('do 10')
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
