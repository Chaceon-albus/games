import { screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inRoom, matchRoom, ME, player, RIVAL, waitingRoom } from '@/test/fake-gomoku-client'
import { setMedia, TOUCH, WIDE_SCREEN } from '@/test/media'
import { renderGomoku } from '@/test/render-gomoku'
import type { ClientAction, RoomStateView } from '@shared/gomoku/protocol'
import type { ConnectionState } from './client/types'
import * as sound from './sound'

// The connection is synced unless a test says otherwise. For a departure through the lobby that means
// the lobby, which has yet to confirm it.
const LEAVING = { pendingActions: new Set<ClientAction>(['leave_room']) }
const RESIGNING = { pendingActions: new Set<ClientAction>(['resign']) }
const FAILED = { pendingActions: new Set<ClientAction>() }
const WAITING: ConnectionState = { status: 'waiting', attempt: 1, retryAt: null }

const MY_TURN = matchRoom([
  { row: 7, col: 7 },
  { row: 6, col: 8 }
])
const ASKED_TO_RETRACT = { ...MY_TURN, retractPending: true, retractRequesterName: RIVAL.name }
const FREE_SEAT: RoomStateView = waitingRoom({
  host: player('阿远'),
  spectators: [ME],
  self: { playerId: ME.id, role: 'spectator' }
})

const button = (name: string) => screen.getByRole('button', { name })

afterEach(() => vi.restoreAllMocks())

describe.each([
  ['leaving', LEAVING],
  ['resigning', RESIGNING]
])('while the player is %s', (_, underWay) => {
  it('takes no stone, neither from the pointer nor from the keyboard', async () => {
    const playStoneSound = vi.spyOn(sound, 'playStoneSound').mockImplementation(() => {})
    const { client, user, update } = renderGomoku(inRoom(MY_TURN, underWay))

    expect(button('A1，空')).toHaveAttribute('aria-disabled', 'true')
    await user.click(button('A1，空'))
    expect(button('A1，空')).toHaveFocus()
    await user.keyboard('{Enter}')
    await user.keyboard(' ')
    expect(playStoneSound).not.toHaveBeenCalled()
    expect(client.calls).toEqual([])

    update(FAILED)
    await user.keyboard('{Enter}')
    expect(playStoneSound).toHaveBeenCalledOnce()
    expect(client.calls).toEqual([['placeStone', { row: 14, col: 0 }]])
  })

  it('drops the chosen point and lets no other be chosen', async () => {
    setMedia(TOUCH)
    const { client, user, update } = renderGomoku(inRoom(MY_TURN))
    await user.click(button('A1，空'))
    expect(button('落子 A1')).toBeInTheDocument()

    update(underWay)
    expect(button('落子')).toHaveAttribute('aria-disabled', 'true')
    await user.click(button('A1，空'))
    await user.click(button('B1，空'))
    expect(button('落子')).toHaveAttribute('aria-disabled', 'true')

    update(FAILED)
    await user.click(button('A1，空'))
    await user.click(button('落子 A1'))
    expect(client.calls).toEqual([['placeStone', { row: 14, col: 0 }]])
  })

  it.each<[string, RoomStateView]>([
    ['悔棋', MY_TURN],
    ['认输', MY_TURN],
    ['拒绝', ASKED_TO_RETRACT],
    ['同意悔棋', ASKED_TO_RETRACT],
    ['准备', waitingRoom()],
    ['加入对局', FREE_SEAT]
  ])('blocks the action %s', async (label, room) => {
    const { client, user, update } = renderGomoku(inRoom(room, underWay))
    expect(button(label)).toHaveAttribute('aria-disabled', 'true')
    await user.click(button(label))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(client.calls).toEqual([])

    update(FAILED)
    expect(button(label)).not.toHaveAttribute('aria-disabled')
  })

  it('blocks the settings of the room', async () => {
    const { client, user, update } = renderGomoku(inRoom(MY_TURN, underWay))
    await user.click(button('设置'))
    const mute = screen.getByRole('switch', { name: '禁用聊天区' })
    await user.click(mute)
    expect(client.calls).toEqual([])

    update(FAILED)
    await user.click(mute)
    expect(client.calls).toEqual([['configureRoom', { disableChat: true }]])
  })

  it('sends no message', async () => {
    setMedia(WIDE_SCREEN)
    const { client, user, update } = renderGomoku(inRoom(MY_TURN, underWay))
    const field = screen.getByRole('textbox', { name: '聊天消息' })
    await user.type(field, '你好{Enter}')
    await user.click(button('发送'))
    expect(field).toHaveValue('你好')
    expect(client.calls).toEqual([])

    update(FAILED)
    await user.click(button('发送'))
    expect(client.calls).toEqual([['sendChat', '你好']])
  })

  it('does not call for the player', () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const { update } = renderGomoku(inRoom(MY_TURN))
    expect(document.title).toBe('轮到您落子 · 五子棋')
    update(underWay)
    expect(document.title).toBe('五子棋')
    update(FAILED)
    expect(document.title).toBe('轮到您落子 · 五子棋')
  })
})

describe('while the player is leaving', () => {
  it('says so in place of the state of play', async () => {
    const { user, update } = renderGomoku(inRoom(MY_TURN))
    const status = screen.getByText('轮到您落子').closest('[role=status]')
    expect(status).toHaveClass('room-status-active')

    update(LEAVING)
    expect(status).toHaveTextContent('正在离开房间…请稍候')
    expect(status).not.toHaveClass('room-status-active')
    await user.click(button('聊天'))
    expect(screen.getByRole('dialog', { name: '聊天' })).toHaveTextContent('正在离开房间…')
    await user.keyboard('{Escape}')

    update(FAILED)
    expect(status).toHaveTextContent('轮到您落子')
    expect(status).toHaveClass('room-status-active')
  })

  it('still says what is wrong with the connection', () => {
    renderGomoku(inRoom(MY_TURN, { ...LEAVING, connection: WAITING }))
    expect(screen.getByText('正在离开房间…')).toBeInTheDocument()
    expect(screen.getByText('连接已断开，正在自动重试')).toBeInTheDocument()
    expect(button('立即重试')).toBeInTheDocument()
  })

  it('does not ask a second time, and reports no trouble with the connection', async () => {
    const { client, user, update } = renderGomoku(inRoom(MY_TURN, LEAVING))
    await user.click(button('离开房间'))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(client.calls).toEqual([])
    expect(document.querySelector('.connection-notice')).toBeEmptyDOMElement()

    update(FAILED)
    await user.click(button('离开房间'))
    expect(screen.getByRole('alertdialog', { name: '对局尚未结束' })).toBeInTheDocument()
  })
})

describe('while the player is resigning', () => {
  it('leaves a way out, since the answer can take a new connection', async () => {
    const { client, user } = renderGomoku(inRoom(MY_TURN, { ...RESIGNING, connection: WAITING }))
    await user.click(button('离开房间'))
    await user.click(button('离开房间'))
    expect(client.calls).toEqual([['leaveRoom']])
  })
})
