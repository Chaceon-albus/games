import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { roomState, serverFrames } from '@shared/gomoku/fixtures'
import type { RoomStateView } from '@shared/gomoku/protocol'
import { createGomokuClient } from './client/client'
import { errorResponse, FakeServer, type FakeSession } from './client/fake-server'
import { GomokuClientProvider } from './client/react'
import { Gomoku } from './gomoku'

const { playerId, nickname, room: PLACE } = serverFrames.authenticated.data
const ROOM = roomState.id
const RUNNING_MATCH = roomState
const WAITING_ROOM: RoomStateView = {
  ...roomState,
  status: 'waiting',
  history: [],
  matchId: null,
  matchPlayers: null,
  retractPending: false,
  retractRequesterName: ''
}

let server: FakeServer

beforeEach(() => {
  vi.useFakeTimers()
  server = new FakeServer()
})
afterEach(() => vi.useRealTimers())

/** Does something and waits for what follows from it without any time passing. */
const settle = (action = () => {}) =>
  act(async () => {
    action()
    await vi.advanceTimersByTimeAsync(0)
  })

const signedIn = (roomId: string | null): FakeSession => ({ playerId, nickname, roomId })

async function openPage(session: FakeSession | null) {
  server.session = session
  const { fetch, createSocket } = server
  const client = createGomokuClient({ fetch, createSocket, page: { isOutdated: false } })
  render(
    <MemoryRouter>
      <GomokuClientProvider client={client}>
        <Gomoku />
      </GomokuClientProvider>
    </MemoryRouter>
  )
  await settle()
}

const push = (type: string, data: unknown) => server.socket.receive(JSON.stringify({ type, data }))

const enterLobby = () =>
  settle(() => {
    server.socket.open()
    push('authenticated', { ...serverFrames.authenticated.data, room: null })
    push('room_list', serverFrames.room_list.data)
  })

const enterRoom = (room: RoomStateView) =>
  settle(() => {
    server.socket.open()
    push('authenticated', { ...serverFrames.authenticated.data, room: PLACE })
    push('room_state', room)
  })

const loseConnection = () => settle(() => server.socket.drop())
const reconnect = () => settle(() => window.dispatchEvent(new Event('online')))

const button = (name: string) => screen.queryByRole('button', { name })
const click = (name: string) => settle(() => button(name)!.click())
const sent = (action: string) =>
  server.sockets.flatMap(socket => socket.sent).filter(frame => frame.includes(`"${action}"`))

describe('a room in which another tab may have started a match', () => {
  /** The tab takes the session over, leaves the room, enters it again and closes. */
  const useOtherTab = () => {
    localStorage.setItem('gomoku_tab', 'other-tab')
    localStorage.removeItem('gomoku_tab')
  }

  /** Up to the point where the room has yet to answer. */
  async function reconnectAsFarAsVerify() {
    await reconnect()
    expect(server.calls.slice(-2)).toEqual(['verify', `ticket ${ROOM}`])
    expect(server.socket.readyState).toBe(WebSocket.CONNECTING)
  }

  async function expectQuestionBeforeLeaving() {
    await click('离开房间')
    expect(screen.getByRole('alertdialog', { name: '确定离开房间吗？' })).toBeInTheDocument()
    await click('继续返回')
    expect(sent('leave_room')).toEqual([])
  }

  async function expectMatchToGoOn() {
    await reconnect()
    await enterRoom(RUNNING_MATCH)
    expect(screen.getByRole('group', { name: '对局操作' })).toBeInTheDocument()
    expect(sent('leave_room')).toEqual([])
  }

  it('is not left because the player had wanted to leave the waiting room', async () => {
    await openPage(signedIn(ROOM))
    await enterRoom(WAITING_ROOM)
    server.isOnline = false
    await loseConnection()
    await click('离开房间')
    useOtherTab()
    server.isOnline = true

    await reconnectAsFarAsVerify()
    expect(button('离开房间')).toBeNull()
    expect(button('取消')).toBeNull()

    await loseConnection()
    await expectQuestionBeforeLeaving()
    await expectMatchToGoOn()
  })

  it('is not left by calling off the join that had led there', async () => {
    await openPage(signedIn(null))
    await enterLobby()
    await click(`观战 ${roomState.name}`)
    const { requestId } = JSON.parse(sent('join_room')[0]) as { requestId: string }
    server.session!.roomId = ROOM
    await settle(() => push('action_ack', { ...serverFrames.action_ack.data, requestId }))
    expect(button('取消')).toBeInTheDocument()
    await loseConnection()
    useOtherTab()

    await reconnectAsFarAsVerify()
    expect(button('取消')).toBeNull()
    await expectQuestionBeforeLeaving()

    await loseConnection()
    expect(button('取消')).toBeNull()
    await expectQuestionBeforeLeaving()
    await expectMatchToGoOn()
  })
})

describe('a page on the sign-in screen that is older than the server', () => {
  const expectNotice = () => {
    expect(screen.getByText('游戏已更新，刷新后即可继续')).toBeInTheDocument()
    expect(button('刷新页面')).toBeInTheDocument()
  }

  it('does not end the match of a newer tab', async () => {
    await openPage(null)
    server.session = signedIn(ROOM)
    localStorage.setItem('gomoku_tab', 'newer-tab')
    await click('进入游戏')
    expect(server.calls.at(-1)).toBe(`ticket ${ROOM}`)
    await settle(() => {
      server.socket.open()
      server.socket.drop(4005)
    })
    expectNotice()

    await click('退出登录')
    expect(server.calls).not.toContain('logout')
    expect(server.session).toEqual(signedIn(ROOM))
  })

  it('asks for a reload instead of registering again and again', async () => {
    await openPage(null)
    server.answers.set('register', () => errorResponse(400, 'PROTOCOL_MISMATCH'))
    await click('进入游戏')
    expectNotice()

    await click('进入游戏')
    await settle(() => fireEvent.submit(screen.getByRole('textbox')))
    // Longer than any toast
    await settle(() => vi.advanceTimersByTime(60_000))
    expect(server.calls).toEqual(['verify', 'register'])
    expectNotice()
  })
})
