import { act, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  chatMessage,
  inRoom,
  matchRoom,
  ME,
  player,
  RIVAL,
  waitingRoom
} from '@/test/fake-gomoku-client'
import { setMedia, WIDE_SCREEN } from '@/test/media'
import { renderGomoku } from '@/test/render-gomoku'
import type { RoomStateView } from '@shared/gomoku/protocol'
import type { ActionResult } from '../client/types'

const field = () => screen.getByRole('textbox', { name: '聊天消息' })
const send = () => screen.getByRole('button', { name: '发送' })
const chatBar = () => screen.getByRole('button', { name: /^聊天/ })

const room = waitingRoom({ opponent: RIVAL })
const watchingRoom: RoomStateView = {
  ...matchRoom([]),
  host: player('阿远'),
  spectators: [ME],
  self: { playerId: ME.id, role: 'spectator' }
}

describe('chat beside the board', () => {
  const renderWide = (...args: Parameters<typeof inRoom>) => {
    setMedia(WIDE_SCREEN)
    return renderGomoku(inRoom(...args))
  }

  it('shows messages with their sender, and own ones as such', () => {
    renderWide(room, {
      chat: [
        chatMessage(null, '【小红】加入了房间。'),
        chatMessage(RIVAL, '你好'),
        chatMessage(ME, '你好呀')
      ]
    })
    const log = screen.getByRole('log', { name: '聊天记录' })
    expect(log).toHaveTextContent(/^【小红】加入了房间。小红 · \d\d:\d\d你好我 · \d\d:\d\d你好呀$/)
  })

  it('sends a message with Enter and clears the field', async () => {
    const { client, user } = renderWide(room)
    await user.type(field(), '  请多指教 {Enter}')
    expect(client.calls).toEqual([['sendChat', '请多指教']])
    expect(field()).toHaveValue('')
  })

  it('sends no blank message', async () => {
    const { client, user } = renderWide(room)
    await user.type(field(), '   {Enter}')
    expect(send()).toHaveAttribute('aria-disabled', 'true')
    expect(client.calls).toEqual([])
  })

  it('keeps the text when it could not be sent', async () => {
    const { client, user } = renderWide(room)
    client.results.sendChat = { ok: false, code: 'RATE_LIMITED' }

    await user.type(field(), '你好{Enter}')
    expect(await screen.findByText('操作太频繁，请稍后再试')).toBeInTheDocument()
    expect(field()).toHaveValue('你好')
  })

  it('counts characters as the server does', async () => {
    const { client, user } = renderWide(room)
    const message = '😀'.repeat(100)
    await user.click(field())
    await user.paste(message)
    expect(field()).toHaveValue(message)
    expect(screen.getByText('100/100')).toBeInTheDocument()
    await user.click(send())
    expect(client.calls).toEqual([['sendChat', message]])
  })

  it('keeps a message that is too long, but does not send it', async () => {
    const { client, user } = renderWide(room)
    await user.click(field())
    await user.paste('好'.repeat(79))
    expect(screen.queryByText(/\/100$/)).not.toBeInTheDocument()

    await user.paste('好'.repeat(22))
    expect(field()).toHaveValue('好'.repeat(101))
    expect(field()).toBeInvalid()
    expect(field()).toHaveAccessibleDescription('101/100')
    expect(screen.getByText('消息最多 100 个字').closest('[role=status]')).toBeInTheDocument()
    expect(send()).toHaveAttribute('aria-disabled', 'true')
    await user.keyboard('{Enter}')
    expect(client.calls).toEqual([])

    await user.keyboard('{Backspace}{Enter}')
    expect(client.calls).toEqual([['sendChat', '好'.repeat(100)]])
  })

  it('lets a player write but not send while the connection is down', async () => {
    const { client, user } = renderWide(room, {
      connection: { status: 'waiting', attempt: 1, retryAt: null }
    })
    await user.type(field(), '你好{Enter}')
    expect(field()).toHaveValue('你好')
    expect(client.calls).toEqual([])
  })

  it('is read-only for spectators', () => {
    renderWide(watchingRoom)
    expect(field()).toBeDisabled()
    expect(field()).toHaveAttribute('placeholder', '观棋不语真君子')
    expect(screen.queryByRole('button', { name: '发送' })).not.toBeInTheDocument()
  })

  it('is read-only for everyone in a muted room', () => {
    renderWide({ ...room, config: { ...room.config, disableChat: true } })
    expect(field()).toBeDisabled()
    expect(field()).toHaveAttribute('placeholder', '房间已禁用聊天')
  })
})

describe('chat on a small screen', () => {
  const HISTORY = [chatMessage(RIVAL, '早到的消息')]

  it('previews the latest message and counts what others have written since', async () => {
    const { client, user, update } = renderGomoku(inRoom(room, { chat: HISTORY }))
    expect(chatBar()).toHaveAccessibleName('聊天')
    expect(chatBar()).toHaveTextContent('小红：早到的消息')

    update({
      chat: [
        ...HISTORY,
        chatMessage(RIVAL, '在吗'),
        chatMessage(ME, '在'),
        chatMessage(null, '【小红】已准备'),
        chatMessage(RIVAL, '开始吧')
      ]
    })
    expect(chatBar()).toHaveAccessibleName('聊天，2 条未读')

    await user.click(chatBar())
    expect(within(screen.getByRole('dialog', { name: '聊天' })).getByRole('log')).toHaveTextContent(
      '开始吧'
    )
    // What arrives while the chat is open has been seen.
    act(() => client.set({ chat: [...client.getState().chat, chatMessage(RIVAL, '好')] }))
    await user.keyboard('{Escape}')
    expect(chatBar()).toHaveAccessibleName('聊天')
  })

  it('still counts after the oldest messages have been dropped', () => {
    const { update } = renderGomoku(inRoom(room, { chat: HISTORY }))
    update({ chat: Array.from({ length: 200 }, () => chatMessage(RIVAL, '刷屏')) })
    expect(chatBar()).toHaveAccessibleName('聊天，200 条未读')
    expect(chatBar()).toHaveTextContent('99+')
  })

  it('keeps an unfinished message while it is closed', async () => {
    const { user } = renderGomoku(inRoom(room))
    await user.click(chatBar())
    await user.type(field(), '写到一半')
    await user.click(screen.getByRole('button', { name: '收起聊天' }))
    await user.click(chatBar())
    expect(field()).toHaveValue('写到一半')
  })

  it('is empty again once a message has been sent, also if it was closed in between', async () => {
    const { client, user } = renderGomoku(inRoom(room))
    const answer = Promise.withResolvers<ActionResult>()
    vi.spyOn(client, 'sendChat').mockReturnValue(answer.promise)

    await user.click(chatBar())
    await user.type(field(), '你好{Enter}')
    await user.click(screen.getByRole('button', { name: '收起聊天' }))
    await user.click(chatBar())
    expect(field()).toHaveValue('你好')

    await act(async () => answer.resolve({ ok: true }))
    expect(field()).toHaveValue('')
  })

  it('keeps the state of play in view', async () => {
    const { user, updateRoom } = renderGomoku(inRoom(matchRoom([{ row: 7, col: 7 }])))
    await user.click(chatBar())
    const sheet = screen.getByRole('dialog', { name: '聊天' })
    expect(sheet).toHaveTextContent('等待【小红】落子')

    const { history, turn } = matchRoom([
      { row: 7, col: 7 },
      { row: 7, col: 8 }
    ])
    updateRoom({ history, turn })
    expect(sheet).toHaveTextContent('轮到您落子')
  })
})
