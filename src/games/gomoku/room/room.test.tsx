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
import { setMedia, TOUCH, WIDE_SCREEN } from '@/test/media'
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
/** The two lines about the state of play, found by the first one. */
const statusTitled = (title: string) =>
  screen.getByText(title).closest<HTMLElement>('[role=status]')
const seats = () =>
  within(screen.getByRole('list', { name: '对局双方' }))
    .getAllByRole('listitem')
    .map(({ textContent }) => textContent)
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

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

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
    expect(screen.getByText('您正在观战 · 自动补位队列第 2 位')).toBeInTheDocument()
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

    expect(statusTitled('对方请求悔棋')).toHaveTextContent('将撤回 I9，也可直接落子')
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
    expect(statusTitled('对方请求悔棋')).toHaveTextContent('将撤回 H8，是否同意？')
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
    ['alone', waitingRoom(), '等待对手加入', '把房间号 012345 发给朋友即可'],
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
      '等待对方准备',
      '您执黑，先手'
    ],
    ['the first move', matchRoom([]), '轮到您落子', '您执黑，先手'],
    ['the own turn', matchRoom(MOVES), '轮到您落子', '第 2 手白方I9'],
    ['the other turn', matchRoom(MOVES.slice(0, 1)), '等待对方落子', '第 1 手黑方H8'],
    [
      'an opponent offline',
      matchRoom(MOVES, { opponent: { ...RIVAL, isOffline: true } }),
      '轮到您落子',
      '对方已离线，席位保留 60 秒'
    ],
    ['a victory', finished({ winningLine: MOVES }), '恭喜获胜', '黑方五子连珠'],
    ['a defeat', finished({ winner: 'white' }), '惜败，再接再厉', '您已认输'],
    ['a draw', finished({ winner: 'draw' }), '本局平局', '棋盘已满，双方握手言和'],
    [
      'an opponent who is ready for a rematch',
      finished({ opponent: { ...RIVAL, isReady: true } }),
      '恭喜获胜',
      '对方认输，对手已准备'
    ],
    [
      'being ready for a rematch first',
      finished({ host: { ...ME, isReady: true } }),
      '恭喜获胜',
      '对方认输，等待对方准备'
    ],
    [
      'an opponent who has left after the match',
      finished({ opponent: null }),
      '恭喜获胜',
      '对方认输，等待对手加入'
    ],
    ['watching', watching(matchRoom([])), '轮到黑方落子', '【阿远】执黑，先手'],
    [
      'watching while a player is offline',
      watching(matchRoom([], { opponent: { ...RIVAL, isOffline: true } })),
      '轮到黑方落子',
      '白方已离线，席位保留 60 秒'
    ],
    [
      'watching while a player without a colour is offline',
      watching(
        waitingRoom({
          opponent: { ...RIVAL, isOffline: true },
          config: { ...waitingRoom().config, colorMode: 'random' }
        })
      ),
      '等待双方准备',
      '有玩家已离线，席位保留 60 秒'
    ],
    ['watching a victory', watching(finished({ winningLine: MOVES })), '黑方获胜', '黑方五子连珠'],
    ['a match of others to somebody seated after it', seatedLater, '黑方获胜', '白方认输']
  ])('describes %s', (_, room, title, detail) => {
    renderGomoku(inRoom(room))
    expect(statusTitled(title)).toHaveTextContent(title + detail)
  })

  it('shows the stone of the last move next to its name', () => {
    const { updateRoom } = renderGomoku(inRoom(matchRoom(MOVES.slice(0, 1))))
    const stone = () => statusTitled('等待对方落子')?.querySelector('[data-color]')
    expect(stone()).toHaveAttribute('data-color', 'black')
    updateRoom({ history: matchRoom(MOVES).history, turn: 'white' })
    expect(stone()).toHaveAttribute('data-color', 'white')
  })

  it('calls the player back from another tab', () => {
    const { updateRoom } = renderGomoku(inRoom(matchRoom(MOVES.slice(0, 1))))
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(document.title).toBe('五子棋')

    updateRoom({ history: matchRoom(MOVES).history, turn: 'black' })
    expect(document.title).toBe('轮到您落子 · 五子棋')
  })

  it.each([
    ['match', waitingRoom({ opponent: RIVAL })],
    ['rematch', finished()]
  ])('calls the player when the opponent only waits for them to start a %s', (_, room) => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const { updateRoom } = renderGomoku(inRoom(room))
    const page = screen.getByRole('main')
    expect(document.title).toBe('五子棋')
    expect(page).not.toHaveAttribute('data-needs-player')

    updateRoom({ opponent: { ...RIVAL, isReady: true } })
    expect(document.title).toBe('对手已准备，等您开局 · 五子棋')
    expect(page).toHaveAttribute('data-needs-player')

    updateRoom({ host: { ...ME, isReady: true }, opponent: RIVAL })
    expect(document.title).toBe('五子棋')
    expect(page).not.toHaveAttribute('data-needs-player')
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
        result: { winner: 'black', outcome: 'won', byResignation: false }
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

describe('seats', () => {
  const guest = matchRoom(MOVES, {
    host: { ...RIVAL, isReady: true },
    opponent: { ...ME, isReady: true },
    matchPlayers: {
      black: { id: RIVAL.id, name: RIVAL.name },
      white: { id: ME.id, name: ME.name }
    },
    self: { playerId: ME.id, role: 'opponent', color: 'white' }
  })

  it.each<[string, RoomStateView, string[]]>([
    ['this player first as the host', matchRoom(MOVES), ['小明我执黑 · 房主', '小红执白']],
    ['this player first as the guest', guest, ['小明我执白', '小红执黑 · 房主']],
    ['the host first to spectators', watching(matchRoom(MOVES)), ['阿远执黑 · 房主', '小红执白']],
    [
      'who is ready and who is gone',
      waitingRoom({ host: { ...ME, isReady: true }, opponent: { ...RIVAL, isOffline: true } }),
      ['小明我执黑 · 已准备 · 房主', '小红执白 · 已离线']
    ],
    [
      'a seal on the winner only',
      finished(),
      ['胜小明我执黑 · 未准备 · 房主', '小红执白 · 未准备']
    ],
    [
      'the same seal on both after a draw',
      finished({ winner: 'draw' }),
      ['和小明我执黑 · 未准备 · 房主', '和小红执白 · 未准备']
    ],
    [
      'neither a colour nor a seal for somebody seated after the match',
      seatedLater,
      ['小明我新加入 · 未准备 · 房主', '小红执白 · 未准备']
    ]
  ])('show %s', (_, room, expected) => {
    renderGomoku(inRoom(room))
    expect(seats()).toEqual(expected)
  })

  it('copy the number of the room to bring in an opponent', async () => {
    const { user } = renderGomoku(inRoom(waitingRoom()))
    await user.click(button('虚位以待复制房间号'))
    expect(await navigator.clipboard.readText()).toBe('012345')
    expect(button('虚位以待已复制房间号')).toBeInTheDocument()
  })

  it('leave the invitation to the players', () => {
    renderGomoku(inRoom(watching(waitingRoom())))
    expect(seats()[1]).toBe('虚位以待还没有对手')
    expect(screen.queryByRole('button', { name: /^虚位以待/ })).not.toBeInTheDocument()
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

  it('goes to the first button when somebody follows the invitation', () => {
    const { updateRoom } = renderGomoku(inRoom(waitingRoom()))
    focusOn(/^虚位以待/)
    updateRoom({ opponent: RIVAL })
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
    await user.click(screen.getByRole('switch', { name: '随机执子分配' }))
    expect(client.calls).toEqual([
      ['configureRoom', { autoJoinSpectator: true }],
      ['configureRoom', { colorMode: 'random' }]
    ])
  })

  const { config } = waitingRoom()

  it.each([
    ['开启', { disableChat: false, slowChat: false }, { ...config, disableChat: true }],
    ['慢速', { disableChat: false, slowChat: true }, config],
    ['关闭', { disableChat: true }, config]
  ])('has a chat that is %s', async (label, changes, before) => {
    const { client, user, updateRoom } = await open(waitingRoom({ config: before }))
    const chat = screen.getByRole('radiogroup', { name: '聊天' })
    const choice = within(chat).getByRole('radio', { name: label })
    expect(chat).toHaveAccessibleDescription('慢速时，每人每 10 秒只能发一条')
    expect(choice).not.toBeChecked()
    await user.click(choice)
    expect(client.calls).toEqual([['configureRoom', changes]])

    // The choice is the one of the server.
    expect(choice).not.toBeChecked()
    updateRoom({ config: { ...before, ...changes } })
    expect(within(chat).getByRole('radio', { checked: true })).toBe(choice)
  })

  it('lets the keyboard choose how the chat is', async () => {
    const { client, user } = await open(waitingRoom())
    act(() => screen.getByRole('radio', { name: '开启' }).focus())
    // Nobody lets go of a key at once.
    await user.keyboard('{ArrowRight>}')
    await waitFor(() => expect(screen.getByRole('radio', { name: '慢速' })).toHaveFocus())
    await user.keyboard('{/ArrowRight}')
    expect(client.calls).toEqual([['configureRoom', { disableChat: false, slowChat: true }]])
  })

  it('takes a chat for switched on in a room from before it could be slow', async () => {
    const { slowChat: _, ...stored } = config
    await open(waitingRoom({ config: stored }))
    expect(screen.getByRole('radio', { checked: true })).toHaveTextContent('开启')
  })

  it('shows everyone else what the host has chosen', async () => {
    await open(watching(waitingRoom({ config: { ...config, slowChat: true } })))
    expect(screen.getByText('执子分配').parentElement).toHaveTextContent('黑白轮换')
    expect(screen.getByText('聊天', { selector: 'dt' }).parentElement).toHaveTextContent('慢速')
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
    await user.click(button('3 人观战'))
    const list = screen.getByRole('dialog', { name: '观战名单' })
    expect(
      within(list)
        .getAllByRole('listitem')
        .map(item => item.textContent)
    ).toEqual(['小蓝离线', '小明我', '阿青'])
  })

  it('are not mentioned while nobody watches', () => {
    setMedia(WIDE_SCREEN)
    const { updateRoom } = renderGomoku(inRoom(matchRoom(MOVES)))
    expect(screen.queryByText(/人观战/)).not.toBeInTheDocument()
    updateRoom({ spectators: [player('小蓝')] })
    expect(button('1 人观战')).toBeInTheDocument()
  })
})
