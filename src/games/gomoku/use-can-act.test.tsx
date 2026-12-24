import { act, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inRoom, matchRoom, ME, player, RIVAL, waitingRoom } from '@/test/fake-gomoku-client'
import { setMedia, TOUCH, WIDE_SCREEN } from '@/test/media'
import { renderGomoku } from '@/test/render-gomoku'
import type { ClientAction, RoomStateView } from '@shared/gomoku/protocol'
import type { ConnectionState, GomokuState } from './client/types'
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
const RETRACT_REQUEST = { retractPending: true, retractRequesterName: RIVAL.name }
const ASKED_TO_RETRACT = { ...MY_TURN, ...RETRACT_REQUEST }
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
    const colors = screen.getByRole('switch', { name: '随机执子分配' })
    const silence = screen.getByRole('radio', { name: '关闭' })
    for (const setting of [colors, silence]) {
      expect(setting).toHaveAttribute('aria-disabled', 'true')
      await user.click(setting)
    }
    await user.keyboard('{ArrowLeft>}')
    await act(() => new Promise(resolve => setTimeout(resolve)))
    await user.keyboard('{/ArrowLeft}')
    expect(silence).toHaveFocus()
    await user.tab()
    expect(silence).not.toHaveFocus()
    expect(client.calls).toEqual([])

    update(FAILED)
    await user.click(colors)
    await user.click(silence)
    expect(client.calls).toEqual([
      ['configureRoom', { colorMode: 'random' }],
      ['configureRoom', { disableChat: true }]
    ])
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
    const page = screen.getByRole('main')
    expect(page).toHaveAttribute('data-needs-player')

    update(LEAVING)
    expect(status).toHaveTextContent('正在离开房间…请稍候')
    expect(page).not.toHaveAttribute('data-needs-player')
    await user.click(button('聊天'))
    expect(screen.getByRole('dialog', { name: '聊天' })).toHaveTextContent('正在离开房间…')
    await user.keyboard('{Escape}')

    update(FAILED)
    expect(status).toHaveTextContent('轮到您落子')
    expect(page).toHaveAttribute('data-needs-player')
  })

  it('still says what is wrong with the connection', () => {
    renderGomoku(inRoom(MY_TURN, { ...LEAVING, connection: WAITING }))
    expect(screen.getByText('正在离开房间…')).toBeInTheDocument()
    expect(screen.getByText('正在离开房间，重新连接后完成')).toBeInTheDocument()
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

describe('while the server has yet to answer', () => {
  const awaiting = (action: ClientAction) => ({ pendingActions: new Set([action]) })
  const PLACING = { ...awaiting('place_stone'), pendingMove: { row: 0, col: 0 } }
  const OPPONENT_IS_READY = waitingRoom({ opponent: { ...RIVAL, isReady: true } })
  const ASKED_OFF_TURN = matchRoom([{ row: 7, col: 7 }], RETRACT_REQUEST)

  it.each<[string, RoomStateView, Partial<GomokuState>, string | null]>([
    ['轮到您落子', MY_TURN, PLACING, null],
    ['对手已准备，等您开局', OPPONENT_IS_READY, awaiting('toggle_ready'), null],
    ['对方请求悔棋', ASKED_OFF_TURN, awaiting('retract_respond'), null],
    ['对方请求悔棋', ASKED_TO_RETRACT, PLACING, null],
    // They can still place a stone instead.
    ['对方请求悔棋', ASKED_TO_RETRACT, awaiting('retract_respond'), '轮到您落子']
  ])('%s: nothing calls for what the player has done', (summons, room, underWay, remaining) => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const { update } = renderGomoku(inRoom(room))
    const page = screen.getByRole('main')
    expect(document.title).toBe(`${summons} · 五子棋`)
    expect(page).toHaveAttribute('data-needs-player')

    update(underWay)
    expect(document.title).toBe(remaining ? `${remaining} · 五子棋` : '五子棋')
    expect(page.hasAttribute('data-needs-player')).toBe(remaining !== null)
  })

  it('takes no other answer to a retract request than the stone on its way', async () => {
    const { client, user, update } = renderGomoku(inRoom(ASKED_TO_RETRACT, PLACING))
    await user.click(button('拒绝'))
    await user.click(button('同意悔棋'))
    expect(client.calls).toEqual([])

    update({ ...FAILED, pendingMove: null })
    await user.click(button('同意悔棋'))
    expect(client.calls).toEqual([['respondRetract', true]])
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
