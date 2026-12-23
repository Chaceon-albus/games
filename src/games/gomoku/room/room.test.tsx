import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type FakeGomokuClient,
  inRoom,
  matchRoom,
  ME,
  player,
  playerId,
  RIVAL,
  SYNCED,
  waitingRoom
} from '@/test/fake-gomoku-client'
import { setMedia, TOUCH } from '@/test/media'
import { renderGomoku } from '@/test/render-gomoku'
import type { RoomStateView } from '@shared/gomoku/protocol'
import type { ConnectionStatus, GomokuState } from '../client/types'

const MOVES = [
  { row: 7, col: 7 },
  { row: 6, col: 8 }
]
/** The same room with somebody else in the place of this player, who only looks on. */
const watching = (room: RoomStateView): RoomStateView => {
  const other = player('阿远', { isReady: room.host?.isReady ?? false })
  return {
    ...room,
    host: other,
    matchPlayers: room.matchPlayers && {
      ...room.matchPlayers,
      black: { id: other.id, name: other.name }
    },
    spectators: [player('小蓝'), ME],
    self: { playerId: ME.id, role: 'spectator' }
  }
}
const finished = (changes: Partial<RoomStateView> = {}) =>
  matchRoom(MOVES, {
    status: 'waiting',
    winner: 'black',
    host: ME,
    opponent: RIVAL,
    ...changes
  })
/** This player took a seat after a match between two others, which is still on the board. */
const seatedLater = finished({
  matchPlayers: {
    black: { id: playerId('阿远'), name: '阿远' },
    white: { id: RIVAL.id, name: RIVAL.name }
  }
})

const button = (name: string | RegExp) => screen.getByRole('button', { name })
/** The two lines about the state of play, found by the second one. */
const statusWith = (detail: string) => screen.getByText(detail).closest('[role=status]')
const actions = () =>
  within(screen.getByRole('group', { name: '对局操作' }))
    .queryAllByRole('button')
    .map(({ textContent }) => textContent)

/** The room changes while the resignation is on its way, so that the server refuses it. */
const refuseResignation = (client: FakeGomokuClient, room: RoomStateView) =>
  vi.spyOn(client, 'resign').mockImplementation(() => {
    client.setRoom(room)
    return Promise.resolve({ ok: false, code: 'STALE_STATE' })
  })

afterEach(() => vi.useRealTimers())

describe('actions of a room', () => {
  it.each<[string, RoomStateView, string[]]>([
    ['alone', waitingRoom(), ['准备']],
    ['with an opponent', waitingRoom({ opponent: RIVAL }), ['准备']],
    ['ready', waitingRoom({ host: { ...ME, isReady: true } }), ['取消准备']],
    ['playing', matchRoom(MOVES), ['悔棋', '认输']],
    ['finished', finished(), ['再来一局']],
    ['finished and left alone', finished({ opponent: null }), ['准备']],
    ['finished, with a new opponent', finished({ opponent: player('小蓝') }), ['再来一局']],
    ['seated after a match of others', seatedLater, ['准备']],
    ['watching a match', watching(matchRoom(MOVES)), []],
    ['watching a full room', watching(waitingRoom({ opponent: RIVAL })), []],
    ['watching a room with a free seat', watching(waitingRoom()), ['加入对局']]
  ])('%s', (_, room, expected) => {
    renderGomoku(inRoom(room))
    expect(actions()).toEqual(expected)
  })

  it('sends readiness and its withdrawal', async () => {
    const { client, user, updateRoom } = renderGomoku(inRoom(waitingRoom({ opponent: RIVAL })))

    await user.click(button('准备'))
    updateRoom({ host: { ...ME, isReady: true } })
    await user.click(button('取消准备'))
    expect(client.calls).toEqual([
      ['setReady', true],
      ['setReady', false]
    ])
  })

  it('lets a spectator take a free seat', async () => {
    const { client, user } = renderGomoku(inRoom(watching(waitingRoom())))
    await user.click(button('加入对局'))
    expect(client.calls).toEqual([['claimSeat']])
  })

  it('shows a waiting spectator their place in the queue', () => {
    const room = watching(matchRoom(MOVES))
    renderGomoku(inRoom({ ...room, config: { ...room.config, autoJoinSpectator: true } }))
    expect(screen.getByText('观战中 · 自动补位队列第 2 位')).toBeInTheDocument()
  })

  it('keeps the focus but does nothing while the action is under way or the connection is down', async () => {
    const { client, user, update } = renderGomoku(inRoom(waitingRoom({ opponent: RIVAL })))
    await user.click(button('准备'))
    client.calls = []

    update({ pendingActions: new Set(['toggle_ready']) })
    expect(button('准备')).toHaveFocus()
    expect(button('准备')).toHaveAttribute('aria-disabled', 'true')
    await user.keyboard('{Enter}')

    update({
      pendingActions: new Set(),
      connection: { status: 'connecting', attempt: 1, retryAt: null }
    })
    await user.click(button('准备'))
    expect(client.calls).toEqual([])
  })

  it('resigns only after a confirmation', async () => {
    const { client, user } = renderGomoku(inRoom(matchRoom(MOVES)))

    await user.click(button('认输'))
    await user.click(button('继续对局'))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(client.calls).toEqual([])

    await user.click(button('认输'))
    expect(screen.getByRole('alertdialog', { name: '确认认输吗？' })).toBeInTheDocument()
    await user.click(button('确认认输'))
    expect(client.calls).toEqual([['resign']])
  })
})

describe('retracting', () => {
  it('has nothing to take back before the first move', async () => {
    const { client, user } = renderGomoku(inRoom(matchRoom([])))
    await user.click(button('悔棋'))
    expect(client.calls).toEqual([])
  })

  it('asks, waits for the answer and then for the cooldown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { client, user, update, updateRoom } = renderGomoku(inRoom(matchRoom(MOVES)))
    await user.click(button('悔棋'))
    expect(client.calls).toEqual([['requestRetract']])

    updateRoom({ retractPending: true, retractRequestedBySelf: true, retractRequesterName: '小明' })
    expect(screen.getByText('已请求悔棋，等待对方同意')).toBeInTheDocument()
    expect(button('悔棋')).toHaveAttribute('aria-disabled', 'true')

    updateRoom({ retractPending: false, retractRequestedBySelf: false })
    update({ retractReadyAt: Date.now() + 5_000 })
    expect(button('悔棋 (5s)')).toHaveAttribute('aria-disabled', 'true')
    act(() => void vi.advanceTimersByTime(5_000))
    expect(button('悔棋')).not.toHaveAttribute('aria-disabled')
  })

  const REQUEST = { retractPending: true, retractRequesterName: '小红' }

  it.each([
    ['拒绝', false],
    ['同意悔棋', true]
  ])('offers the opponent %s', async (label, agree) => {
    const { client, user } = renderGomoku(inRoom(matchRoom(MOVES, REQUEST)))

    expect(statusWith('将撤回 I9，也可直接落子')).toHaveTextContent('【小红】请求悔棋')
    expect(actions()).toEqual(['拒绝', '同意悔棋'])
    await user.click(button(label))
    expect(client.calls).toEqual([['respondRetract', agree]])
  })

  it('still lets the opponent ignore the request and play on', async () => {
    const { client, user } = renderGomoku(inRoom(matchRoom(MOVES, REQUEST)))
    await user.click(button('A1，空'))
    expect(client.calls).toEqual([['placeStone', { row: 14, col: 0 }]])
  })

  it('does not tell a player who is off turn to place a stone', async () => {
    setMedia(TOUCH)
    const { client, user } = renderGomoku(inRoom(matchRoom(MOVES.slice(0, 1), REQUEST)))
    expect(statusWith('将撤回 H8，是否同意？')).toHaveTextContent('【小红】请求悔棋')
    await user.click(button('落子'))
    expect(client.calls).toEqual([])
  })

  it('keeps the button that confirms a stone next to the answers', async () => {
    setMedia(TOUCH)
    const { client, user, updateRoom } = renderGomoku(inRoom(matchRoom(MOVES)))
    await user.click(button('A1，空'))
    updateRoom(REQUEST)
    expect(actions()).toEqual(['落子 A1', '拒绝', '同意悔棋'])
    await user.click(button('落子 A1'))
    expect(client.calls).toEqual([['placeStone', { row: 14, col: 0 }]])
  })

  it('only informs spectators', () => {
    renderGomoku(inRoom(watching(matchRoom(MOVES, REQUEST))))
    expect(screen.getByText('【小红】请求悔棋')).toBeInTheDocument()
    expect(actions()).toEqual([])
  })
})

describe('state of play', () => {
  it.each<[string, RoomStateView, string, string]>([
    ['alone', waitingRoom(), '等待对手加入', '房间号 012345'],
    ['an opponent', waitingRoom({ opponent: RIVAL }), '对手已就位，请准备', '您执黑，先手'],
    [
      'a ready opponent',
      waitingRoom({ opponent: { ...RIVAL, isReady: true } }),
      '对手已准备，等您开局',
      '您执黑，先手'
    ],
    [
      'being ready first',
      waitingRoom({ host: { ...ME, isReady: true }, opponent: RIVAL }),
      '等待【小红】准备',
      '您执黑，先手'
    ],
    ['the first move', matchRoom([]), '轮到您落子', '您执黑，先手'],
    ['the own turn', matchRoom(MOVES), '轮到您落子', '上一手：白 I9'],
    ['the other turn', matchRoom(MOVES.slice(0, 1)), '等待【小红】落子', '上一手：黑 H8'],
    [
      'an opponent offline',
      matchRoom(MOVES, { opponent: { ...RIVAL, isOffline: true } }),
      '轮到您落子',
      '对方已离线，席位保留 60 秒'
    ],
    ['a victory', finished({ winningLine: MOVES }), '恭喜获胜！', '黑方五子连珠'],
    ['a defeat', finished({ winner: 'white' }), '惜败，请再接再厉！', '您已认输'],
    ['a draw', finished({ winner: 'draw' }), '本局平局', '棋盘已满，双方握手言和'],
    ['watching', watching(matchRoom([])), '等待【阿远】落子', '【阿远】执黑，先手'],
    [
      'watching a victory',
      watching(finished({ winningLine: MOVES })),
      '【阿远】获胜',
      '黑方五子连珠'
    ],
    ['a match of others to somebody seated after it', seatedLater, '【阿远】获胜', '白方认输']
  ])('describes %s', (_, room, title, detail) => {
    renderGomoku(inRoom(room))
    expect(statusWith(detail)).toHaveTextContent(title + detail)
  })

  it('lists this player first and says who is who', () => {
    renderGomoku(
      inRoom(
        matchRoom(MOVES, {
          host: { ...RIVAL, isReady: true },
          opponent: { ...ME, isReady: true, isOffline: false },
          hostColor: 'black',
          matchPlayers: {
            black: { id: RIVAL.id, name: RIVAL.name },
            white: { id: ME.id, name: ME.name }
          },
          self: { playerId: ME.id, role: 'opponent', color: 'white' }
        })
      )
    )
    const seats = within(screen.getByRole('list', { name: '对局双方' })).getAllByRole('listitem')
    expect(seats[0]).toHaveTextContent('小明我执白')
    expect(seats[1]).toHaveTextContent('小红执黑 · 落子中 · 房主')
  })

  it('calls the player back from another tab', () => {
    const { updateRoom } = renderGomoku(inRoom(matchRoom(MOVES.slice(0, 1))))
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(document.title).toBe('五子棋')

    updateRoom({ history: matchRoom(MOVES).history, turn: 'black' })
    expect(document.title).toBe('轮到您落子 · 五子棋')
  })
})

describe('the end of a match on the board', () => {
  const won = finished({ winningLine: MOVES })
  const picture = () => document.querySelector('.board-picture')

  it('is played for a player who sees it happen', () => {
    const { client, updateRoom } = renderGomoku(inRoom(matchRoom(MOVES)))
    act(() => {
      client.setRoom(won)
      client.emit({
        type: 'match_ended',
        result: { winner: 'black', winnerName: ME.name, outcome: 'won', byResignation: false }
      })
    })
    expect(picture()).not.toHaveAttribute('data-restored')

    // The next match went on without this player, who had no connection.
    updateRoom({ ...won, matchId: '0f6e3c52-5a43-4a0e-9d0b-6b7d3a4c8e11' })
    expect(picture()).toHaveAttribute('data-restored')
  })

  it.each([
    ['won', won],
    ['drawn', finished({ winner: 'draw' })],
    ['resigned', finished()]
  ])('is not played after a reconnect or a reload when it was %s', (_, ended) => {
    const { updateRoom } = renderGomoku(inRoom(matchRoom(MOVES)))
    expect(picture()).not.toHaveAttribute('data-restored')
    updateRoom(ended)
    expect(picture()).toHaveAttribute('data-restored')

    cleanup()
    renderGomoku(inRoom(ended))
    expect(picture()).toHaveAttribute('data-restored')
  })
})

describe('leaving', () => {
  it('needs no confirmation before or after a match, or for spectators', async () => {
    for (const room of [waitingRoom(), finished(), watching(matchRoom(MOVES))]) {
      const { client, user, update } = renderGomoku(inRoom(room))
      await user.click(button('离开房间'))
      expect(client.calls).toEqual([['leaveRoom']])
      update({ phase: 'signed-out', room: null })
    }
  })

  it('resigns first during a match, so that the opponent gets the victory', async () => {
    const { client, user } = renderGomoku(inRoom(matchRoom(MOVES)))

    await user.click(button('离开房间'))
    expect(screen.getByText('现在离开将判定对方获得本局胜利。')).toBeInTheDocument()
    expect(client.calls).toEqual([])

    await user.click(button('认输并离开'))
    expect(client.calls).toEqual([['resign'], ['leaveRoom']])
  })

  it('stays when the player changes their mind', async () => {
    const { client, user } = renderGomoku(inRoom(matchRoom(MOVES)))
    await user.click(button('离开房间'))
    await user.click(button('继续对局'))
    expect(client.calls).toEqual([])
  })

  it('stays when the resignation did not reach the server', async () => {
    const { client, user } = renderGomoku(inRoom(matchRoom(MOVES)))
    client.results.resign = { ok: false, code: 'TIMEOUT' }

    await user.click(button('离开房间'))
    await user.click(button('认输并离开'))
    expect(client.calls).toEqual([['resign']])
    expect(await screen.findByText('服务器没有响应，请重试')).toBeInTheDocument()
  })

  it('leaves when the match ended before the resignation arrived', async () => {
    const { client, user } = renderGomoku(inRoom(matchRoom(MOVES)))
    refuseResignation(client, finished())

    await user.click(button('离开房间'))
    await user.click(button('认输并离开'))
    expect(client.calls).toEqual([['leaveRoom']])
  })

  it('stays when the opponent placed a stone before the resignation arrived', async () => {
    const { client, user } = renderGomoku(inRoom(matchRoom(MOVES.slice(0, 1))))
    refuseResignation(client, matchRoom(MOVES))

    await user.click(button('离开房间'))
    await user.click(button('认输并离开'))
    expect(await screen.findByText('局面已经变化，请重新操作')).toBeInTheDocument()
    expect(client.calls).toEqual([])
  })

  it.each<[string, Partial<GomokuState>]>([
    ['on the way to', { phase: 'lobby', room: null, enteringRoomId: '654321' }],
    ['in', { room: waitingRoom({ id: '654321' }) }]
  ])('keeps a late answer away from a player who is %s another room', async (_, elsewhere) => {
    const { client, user } = renderGomoku(inRoom(matchRoom(MOVES)))
    vi.spyOn(client, 'resign').mockImplementation(() => {
      client.set(elsewhere)
      return Promise.resolve({ ok: false, code: 'TIMEOUT' })
    })

    await user.click(button('离开房间'))
    await user.click(button('认输并离开'))
    expect(client.calls).toEqual([])
  })
})

describe('leaving a match without a connection', () => {
  const connection = (status: ConnectionStatus) => ({
    connection: { status, attempt: 1, retryAt: null }
  })
  const dialog = () => screen.queryByRole('alertdialog')
  const ABANDON = '没有连接时无法认输。您离开后本局将作废，不计胜负。'

  it.each(['waiting', 'connecting'] as const)('offers to abandon it while %s', async status => {
    const { client, user } = renderGomoku(inRoom(matchRoom(MOVES), connection(status)))
    await user.click(button('离开房间'))
    expect(dialog()).toHaveAccessibleDescription(ABANDON)
    await user.click(button('继续对局'))
    expect(client.calls).toEqual([])

    await user.click(button('离开房间'))
    await user.click(button('离开房间'))
    expect(client.calls).toEqual([['leaveRoom']])
  })

  it('keeps the question when the connection comes back under it', async () => {
    const { client, user, update } = renderGomoku(inRoom(matchRoom(MOVES), connection('waiting')))
    await user.click(button('离开房间'))
    update({ connection: SYNCED })
    expect(dialog()).toHaveAccessibleDescription(ABANDON)
    await user.click(button('离开房间'))
    expect(client.calls).toEqual([['leaveRoom']])
  })

  it('keeps the question when the connection breaks under it', async () => {
    const { client, user, update } = renderGomoku(inRoom(matchRoom(MOVES)))
    client.results.resign = { ok: false, code: 'NOT_CONNECTED' }
    await user.click(button('离开房间'))
    update(connection('waiting'))
    await user.click(button('认输并离开'))
    expect(client.calls).toEqual([['resign']])
    expect(await screen.findByText('连接尚未恢复，请稍后再试')).toBeInTheDocument()
  })

  it.each(['replaced', 'outdated'] as const)('is blocked while %s', async status => {
    for (const room of [matchRoom(MOVES), waitingRoom()]) {
      const { client, user, update } = renderGomoku(inRoom(room, connection(status)))
      await user.click(button('离开房间'))
      expect(dialog()).not.toBeInTheDocument()
      expect(client.calls).toEqual([])
      update({ phase: 'signed-out', room: null })
    }
  })

  it('closes the question when another page takes over the match', async () => {
    const { user, update } = renderGomoku(inRoom(matchRoom(MOVES), connection('waiting')))
    await user.click(button('离开房间'))
    update(connection('replaced'))
    expect(dialog()).not.toBeInTheDocument()
    update({ connection: SYNCED })
    expect(dialog()).not.toBeInTheDocument()
  })
})

describe('a confirmation', () => {
  const REMATCH = matchRoom([], { matchId: '6fa459ea-ee8a-4ca4-894e-db77e160355e' })
  const dialog = () => screen.queryByRole('alertdialog')

  it.each(['离开房间', '认输'])('for %s does not outlive its match', async opener => {
    const { user, updateRoom } = renderGomoku(inRoom(matchRoom(MOVES)))
    await user.click(button(opener))
    expect(dialog()).toBeInTheDocument()

    updateRoom(finished())
    expect(dialog()).not.toBeInTheDocument()
    updateRoom(REMATCH)
    expect(dialog()).not.toBeInTheDocument()
  })

  it.each(['离开房间', '认输'])('for %s does not pass to the next match', async opener => {
    const { user, updateRoom } = renderGomoku(inRoom(matchRoom(MOVES)))
    await user.click(button(opener))
    updateRoom(REMATCH)
    expect(dialog()).not.toBeInTheDocument()
  })

  it('stays open while the match goes on around it', async () => {
    const { client, user, updateRoom } = renderGomoku(inRoom(matchRoom(MOVES)))
    await user.click(button('认输'))
    updateRoom({ retractPending: true, retractRequesterName: '小红' })
    await user.click(button('确认认输'))
    expect(client.calls).toEqual([['resign']])
  })
})

describe('the keyboard focus', () => {
  const focusOn = (name: string | RegExp) => act(() => button(name).focus())

  it('goes to the board when a match starts', () => {
    const { updateRoom } = renderGomoku(inRoom(waitingRoom({ opponent: RIVAL })))
    focusOn('准备')
    updateRoom(matchRoom([]))
    expect(button('H8，空')).toHaveFocus()
  })

  it('places no stone when the key that started the match is still held down', async () => {
    const { client, user } = renderGomoku(inRoom(waitingRoom({ opponent: RIVAL })))
    vi.spyOn(client, 'setReady').mockImplementation(() => {
      client.setRoom(matchRoom([]))
      return Promise.resolve({ ok: true })
    })
    focusOn('准备')
    await user.keyboard('{Enter>3/}')
    expect(button('H8，空')).toHaveFocus()
    expect(client.calls).toEqual([])
  })

  it('goes back to where it was on the board after an answer to a retract', async () => {
    const { user, updateRoom } = renderGomoku(
      inRoom(matchRoom(MOVES, { retractPending: true, retractRequesterName: '小红' }))
    )
    focusOn('H8，黑子')
    await user.keyboard('{ArrowDown}')
    focusOn('拒绝')
    updateRoom({ retractPending: false })
    expect(button('H7，空')).toHaveFocus()
  })

  it('goes to the first button outside a match', () => {
    const { updateRoom } = renderGomoku(inRoom(watching(waitingRoom())))
    focusOn('加入对局')
    updateRoom({ opponent: ME, spectators: [], self: { playerId: ME.id, role: 'opponent' } })
    expect(button('准备')).toHaveFocus()
  })

  it('goes to the board when no button is left', () => {
    const { updateRoom } = renderGomoku(inRoom(watching(waitingRoom())))
    focusOn('加入对局')
    updateRoom({ opponent: RIVAL })
    expect(button('H8，空')).toHaveFocus()
  })

  it('moves on in a window that is in the background as well', () => {
    const { updateRoom } = renderGomoku(inRoom(waitingRoom({ opponent: RIVAL })))
    focusOn('准备')
    // The element keeps its place while the window loses the focus.
    act(() => {
      button('准备').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    updateRoom(matchRoom([]))
    expect(button('H8，空')).toHaveFocus()
  })

  it('stays where the player has put it', () => {
    const { updateRoom } = renderGomoku(inRoom(waitingRoom({ opponent: RIVAL })))
    updateRoom(matchRoom(MOVES))
    expect(document.body).toHaveFocus()

    focusOn('认输')
    focusOn('设置')
    updateRoom(finished())
    expect(button('设置')).toHaveFocus()
  })

  it.each(['离开房间', '认输'])('returns to %s from its dialog', async opener => {
    const { user } = renderGomoku(inRoom(matchRoom(MOVES)))
    focusOn(opener)
    await user.keyboard('{Enter}')
    expect(button('继续对局')).toHaveFocus()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(button(opener)).toHaveFocus())
  })

  it('moves on from a dialog whose button is gone', async () => {
    const { user, updateRoom } = renderGomoku(inRoom(matchRoom(MOVES)))
    focusOn('认输')
    await user.keyboard('{Enter}')
    updateRoom(finished())
    await waitFor(() => expect(button('再来一局')).toHaveFocus())
  })
})

describe('settings', () => {
  const open = async (room: RoomStateView) => {
    const page = renderGomoku(inRoom(room))
    await page.user.click(button('设置'))
    return page
  }

  it('lets the host change the room', async () => {
    const { client, user } = await open(waitingRoom())

    await user.click(screen.getByRole('switch', { name: '观战自动补位' }))
    await user.click(screen.getByRole('switch', { name: '禁用聊天区' }))
    await user.click(screen.getByRole('switch', { name: '随机执子分配' }))
    expect(client.calls).toEqual([
      ['configureRoom', { autoJoinSpectator: true }],
      ['configureRoom', { disableChat: true }],
      ['configureRoom', { colorMode: 'random' }]
    ])
  })

  it('shows everyone else what the host has chosen', async () => {
    await open(watching(waitingRoom()))
    expect(screen.getByText('执子分配').parentElement).toHaveTextContent('黑白轮换')
    expect(screen.getAllByRole('switch').map(({ ariaLabel }) => ariaLabel)).toEqual([
      '落子确认',
      '落子音效'
    ])
  })
})

describe('spectators', () => {
  it('are counted in one line and listed on demand', async () => {
    const { user } = renderGomoku(
      inRoom({
        ...watching(matchRoom(MOVES)),
        spectators: [player('小蓝', { isOffline: true }), ME, player('阿青')]
      })
    )
    await user.click(button(/^聊天/))
    await user.click(button(/观战 3 人/))
    const list = screen.getByRole('dialog', { name: '观战名单' })
    expect(
      within(list)
        .getAllByRole('listitem')
        .map(item => item.textContent)
    ).toEqual(['小蓝离线', '小明我', '阿青'])
  })
})
