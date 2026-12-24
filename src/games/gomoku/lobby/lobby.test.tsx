import { act, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ME, SYNCED } from '@/test/fake-gomoku-client'
import { renderGomoku } from '@/test/render-gomoku'
import type { LobbyRoom } from '@shared/gomoku/protocol'
import type { ActionResult, ConnectionState, GomokuState } from '../client/types'

const WAITING: ConnectionState = { status: 'waiting', attempt: 1, retryAt: null }

const room = (id: string, changes: Partial<LobbyRoom> = {}): LobbyRoom => ({
  id,
  name: `房间 ${id}`,
  status: 'waiting',
  creatorName: '小红',
  playerCount: 1,
  spectatorCount: 0,
  maxPlayers: 2,
  maxSpectators: 256,
  ...changes
})

const renderLobby = (rooms: LobbyRoom[] | null, changes: Partial<GomokuState> = {}) =>
  renderGomoku({
    phase: 'lobby',
    connection: SYNCED,
    player: { playerId: ME.id, nickname: ME.name },
    rooms,
    ...changes
  })

const button = (name: string) => screen.getByRole('button', { name })
const roomNames = () =>
  screen.getAllByRole('listitem').map(item => /房间 \d+/.exec(item.textContent)?.[0])

describe('Lobby', () => {
  it('creates a room named after its host, or as the host likes', async () => {
    const { client, user } = renderLobby([])
    await user.click(button('创建房间'))
    await user.type(screen.getByRole('textbox', { name: /^房间名称/ }), '周末练手{Enter}')
    expect(client.calls).toEqual([
      ['createRoom', '小明的房间'],
      ['createRoom', '周末练手']
    ])
  })

  it('points out a room name that is too long', async () => {
    const { client, user } = renderLobby([])
    const field = screen.getByRole('textbox', { name: /^房间名称/ })
    await user.type(field, `${'长'.repeat(21)}{Enter}`)
    expect(field).toHaveAccessibleDescription('房间名称最多 20 个汉字或 40 个字母')
    expect(client.calls).toEqual([])
  })

  it('offers a seat, a place to watch, or neither', async () => {
    const { client, user } = renderLobby([
      room('100001', { status: 'playing', playerCount: 2 }),
      room('100002', { playerCount: 2, spectatorCount: 256 }),
      room('100003')
    ])
    // Rooms that wait for an opponent come first.
    expect(roomNames()).toEqual(['房间 100003', '房间 100001', '房间 100002'])

    await user.click(button('加入 房间 100003'))
    await user.click(button('观战 房间 100001'))
    await user.click(button('已满员 房间 100002'))
    expect(client.calls).toEqual([
      ['joinRoom', '100003'],
      ['joinRoom', '100001']
    ])
  })

  it('says of every room who hosts it, what goes on and how many watch', () => {
    renderLobby([
      room('100001'),
      room('100002', { creatorName: '阿远', playerCount: 2 }),
      room('100003', { status: 'playing', playerCount: 2, spectatorCount: 3 })
    ])
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      '房间 100001房主 小红 · 100001等待对手加入',
      '房间 100002房主 阿远 · 100002准备中观战',
      '房间 100003房主 小红 · 100003对局中 · 3 人观战观战'
    ])
  })

  it('finds a room by name, host or number once there are many', async () => {
    const many = Array.from({ length: 12 }, (_, index) => room(String(100_010 + index)))
    const { user, update } = renderLobby(many.slice(0, 3))
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()

    update({ rooms: [...many, room('200000', { creatorName: '阿远' })] })
    const search = screen.getByRole('searchbox')
    await user.type(search, '阿远')
    expect(roomNames()).toEqual(['房间 200000'])
    await user.clear(search)
    await user.type(search, '100015')
    expect(roomNames()).toEqual(['房间 100015'])
  })

  it('tells an empty lobby from one that is still loading', () => {
    const { update } = renderLobby(null)
    expect(screen.getByText('正在获取房间列表…')).toBeInTheDocument()
    update({ rooms: [] })
    expect(screen.getByText(/^大厅里还没有房间/)).toBeInTheDocument()
  })

  describe('refreshing the list', () => {
    beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }))
    afterEach(() => void vi.useRealTimers())

    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    const refreshButton = () => button('刷新列表')

    it('shows every time that the click has worked, however fast the answer is', async () => {
      const { client, user } = renderLobby([room('100001')])
      await user.click(refreshButton())
      await user.click(button('正在刷新'))
      expect(client.calls).toEqual([['refreshRooms']])
      await pass(700)
      expect(screen.getByText('房间列表已刷新，共 1 个房间')).toBeInTheDocument()

      await user.click(button('已是最新'))
      expect(button('正在刷新')).toHaveAttribute('aria-disabled', 'true')
      expect(client.calls).toEqual([['refreshRooms'], ['refreshRooms']])
      await pass(700)
      expect(button('已是最新')).not.toHaveAttribute('aria-disabled')
      await pass(2_000)
      expect(refreshButton()).not.toHaveAttribute('aria-disabled')
      expect(screen.queryByText(/^房间列表已刷新/)).not.toBeInTheDocument()
    })

    it('waits for a slow answer and does not take a failure for success', async () => {
      const { client, user } = renderLobby([room('100001')])
      const answer = Promise.withResolvers<ActionResult>()
      vi.spyOn(client, 'refreshRooms').mockReturnValue(answer.promise)
      await user.click(refreshButton())
      await pass(10_000)
      expect(button('正在刷新')).toBeInTheDocument()

      answer.resolve({ ok: false, code: 'TIMEOUT' })
      await pass(100)
      expect(refreshButton()).not.toHaveAttribute('aria-disabled')
      expect(screen.getByText('服务器没有响应，请重试')).toBeInTheDocument()
    })

    it('does not call the list up to date once the connection is down', async () => {
      const { user, update } = renderLobby([room('100001')])
      await user.click(refreshButton())
      await pass(700)
      update({ connection: WAITING })
      expect(refreshButton()).toHaveAttribute('aria-disabled', 'true')
      expect(screen.queryByText(/^房间列表已刷新/)).not.toBeInTheDocument()
    })
  })

  it('waits while a room is being entered, which can be cancelled', async () => {
    const { client, user } = renderLobby([room('100001')], {
      enteringRoomId: '100001',
      pendingActions: new Set(['join_room'])
    })
    await user.click(button('加入 房间 100001'))
    await user.click(button('创建房间'))
    expect(client.calls).toEqual([])

    await user.click(button('取消'))
    expect(client.calls).toEqual([['leaveRoom']])
  })

  it.each([
    ['joining', 'joinRoom', 'join_room', '加入 房间 100001'],
    ['creating', 'createRoom', 'create_room', '创建房间']
  ] as const)('does not report %s a room as failed when the player cancels it', async (...row) => {
    const [, action, request, label] = row
    const { client, user } = renderLobby([room('100001')])
    const entry = Promise.withResolvers<ActionResult>()
    vi.spyOn(client, action).mockImplementation(() => {
      client.set({ enteringRoomId: '100001', pendingActions: new Set([request]) })
      return entry.promise
    })
    vi.spyOn(client, 'leaveRoom').mockImplementation(() => {
      client.set({ enteringRoomId: null, pendingActions: new Set() })
      entry.resolve({ ok: false, code: 'CANCELLED' })
      return Promise.resolve({ ok: true })
    })

    await user.click(button(label))
    await user.click(button('取消'))
    expect(screen.queryByText('正在进入房间…')).not.toBeInTheDocument()

    // Toasts appear with a delay. Once a later one is there, an earlier one would be too.
    client.results.refreshRooms = { ok: false, code: 'TIMEOUT' }
    await user.click(button('刷新列表'))
    await screen.findByText('服务器没有响应，请重试')
    const notices = screen.getByRole('region', { name: /^通知/ })
    expect(within(notices).getAllByRole('listitem')).toHaveLength(1)
  })

  it('says that the connection is down while a room is being entered', async () => {
    const { client, user, update } = renderLobby([room('100001')], {
      pendingActions: new Set(['join_room']),
      connection: WAITING
    })
    expect(screen.getByText('正在进入房间…')).toBeInTheDocument()
    expect(screen.getByText('连接已断开，正在自动重试')).toBeInTheDocument()
    await user.click(button('立即重试'))
    await user.click(button('取消'))
    expect(client.calls).toEqual([['resume'], ['leaveRoom']])

    update({ connection: SYNCED })
    expect(screen.getByText('正在进入房间…')).toBeInTheDocument()
    expect(screen.queryByText('连接已断开，正在自动重试')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '立即重试' })).not.toBeInTheDocument()
  })

  describe('on the way back to a room', () => {
    const returning = () => renderLobby([room('100001')], { enteringRoomId: '100001' })

    it('asks before it gives up the place, since a match may be running', async () => {
      const { client, user } = returning()
      expect(screen.getByRole('status', { name: '' })).toHaveTextContent('正在返回房间…')
      expect(screen.queryByRole('button', { name: '取消' })).not.toBeInTheDocument()

      await user.click(button('离开房间'))
      expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(
        '如果对局仍在进行，您离开后本局将作废，不计胜负。'
      )
      await user.click(button('继续返回'))
      expect(client.calls).toEqual([])

      await user.click(button('离开房间'))
      await user.click(button('离开房间'))
      expect(client.calls).toEqual([['leaveRoom']])
    })

    it('says that the connection is down, and still asks before leaving', async () => {
      const { client, user, update } = returning()
      update({ connection: WAITING })
      expect(screen.getByText('正在返回房间…')).toBeInTheDocument()
      expect(screen.getByText('连接已断开，正在自动重试')).toBeInTheDocument()
      await user.click(button('立即重试'))
      expect(client.calls).toEqual([['resume']])

      await user.click(button('离开房间'))
      // The next attempt changes the notice behind the dialog, not the question.
      update({ connection: { status: 'connecting', attempt: 1, retryAt: null } })
      expect(client.calls).toEqual([['resume']])
      await user.click(button('离开房间'))
      expect(client.calls).toEqual([['resume'], ['leaveRoom']])
    })

    it('forgets the question when it turns out to be another room', async () => {
      const { user, update } = returning()
      await user.click(button('离开房间'))
      update({ enteringRoomId: '100002' })
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
  })

  it('blocks everything that needs a connection while there is none', async () => {
    const { client, user } = renderLobby([room('100001')], { connection: WAITING })
    await user.click(button('加入 房间 100001'))
    await user.click(button('创建房间'))
    await user.click(button('刷新列表'))
    expect(client.calls).toEqual([])
  })

  it('signs out', async () => {
    const { client, user } = renderLobby([])
    await user.click(button('退出登录'))
    expect(client.calls).toEqual([['signOut']])
  })

  it.each([
    ['another page is in charge, which may have another player', 'replaced'],
    ['the page is outdated, as a newer one may be using the session', 'outdated']
  ] as const)('does not sign out while %s', async (_, status) => {
    const { client, user } = renderLobby([], { connection: { status, attempt: 0, retryAt: null } })
    await user.click(button('退出登录'))
    expect(client.calls).toEqual([])
  })
})
