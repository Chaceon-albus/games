import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
const log = () => screen.getByRole('log', { name: '聊天记录' })

/** Types with an input method, which goes on changing these letters until it is done. */
function compose(letters: string) {
  fireEvent.compositionStart(field())
  fireEvent.change(field(), { target: { value: letters } })
}

const room = waitingRoom({ opponent: RIVAL })
const watchingRoom: RoomStateView = {
  ...matchRoom([]),
  host: player('阿远'),
  spectators: [ME],
  self: { playerId: ME.id, role: 'spectator' }
}

/** Takes the place of the browser, which reports the log to a new observer and then every new size. */
function mockResizing() {
  let report = () => {}
  vi.spyOn(window, 'ResizeObserver').mockImplementation(
    class {
      #report: () => void
      constructor(callback: ResizeObserverCallback) {
        this.#report = () => callback([], this)
      }
      observe() {
        report = this.#report
        setTimeout(() => report())
      }
      unobserve() {}
      disconnect() {
        report = () => {}
      }
    }
  )
  return () => act(() => report())
}

/** Puts the messages below each other and lets nobody scroll beyond them, as a browser does. */
function mockLayout(log: HTMLElement, layout: Record<'messageHeight' | 'height', number>) {
  const end = () => log.children.length * layout.messageHeight
  let scrollTop = 0
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(
    () => layout.messageHeight
  )
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return Array.from(log.children).indexOf(this) * layout.messageHeight
  })
  vi.spyOn(log, 'clientHeight', 'get').mockImplementation(() => layout.height)
  vi.spyOn(log, 'scrollHeight', 'get').mockImplementation(end)
  vi.spyOn(log, 'scrollTop', 'get').mockImplementation(() => {
    scrollTop = Math.min(scrollTop, end() - layout.height)
    return scrollTop
  })
  const scroll = vi.spyOn(log, 'scrollTop', 'set').mockImplementation(value => {
    scrollTop = value
  })
  return scroll
}

/** Lets the scrolling count, for which the log waits a moment. */
const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve)))

const scrollTo = (scrollTop: number) => {
  fireEvent.scroll(log(), { target: { scrollTop } })
  return settle()
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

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
    expect(log()).toHaveTextContent(
      /^【小红】加入了房间。小红 · \d\d:\d\d你好我 · \d\d:\d\d你好呀$/
    )
  })

  it('stays at the newest message when it gets another size', async () => {
    const resize = mockResizing()
    renderWide(room, { chat: Array.from({ length: 10 }, () => chatMessage(RIVAL, '你好')) })
    const layout = { messageHeight: 70, height: 300 }
    mockLayout(log(), layout)
    resize()
    expect(log().scrollTop).toBe(400)

    // When a phone is turned on its side, Safari first makes the lines longer and then the log lower.
    // In between it has to scroll, and it says so before it reports the size.
    layout.messageHeight = 50
    expect(log().scrollTop).toBe(200)
    layout.height = 150
    fireEvent.scroll(log())
    resize()
    await settle()
    expect(log().scrollTop).toBe(350)
    expect(screen.queryByRole('button', { name: '回到最新消息' })).not.toBeInTheDocument()
  })

  it('points to the newest message only while that is out of view', async () => {
    const resize = mockResizing()
    renderWide(room, { chat: [chatMessage(RIVAL, '你好')] })
    const button = () => screen.queryByRole('button', { name: '回到最新消息' })
    vi.spyOn(log(), 'scrollHeight', 'get').mockReturnValue(500)
    const height = vi.spyOn(log(), 'clientHeight', 'get').mockReturnValue(300)
    await settle()
    await scrollTo(0)
    expect(button()).toBeInTheDocument()

    height.mockReturnValue(400)
    resize()
    expect(button()).toBeInTheDocument()
    // Everything fits now, so nothing will ever scroll.
    height.mockReturnValue(500)
    resize()
    await waitFor(() => expect(button()).not.toBeInTheDocument())
  })

  it('leaves a reader at their message, whatever changes above it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const resize = mockResizing()
    const chat = Array.from({ length: 10 }, () => chatMessage(RIVAL, '你好'))
    const { update } = renderWide(room, { chat })
    const layout = { messageHeight: 50, height: 300 }
    const scroll = mockLayout(log(), layout)
    await settle()
    // The upper 20 px of the fourth message are out of view.
    await scrollTo(170)

    // The oldest three make room for two new ones, which leaves less to scroll.
    const withNew = [...chat.slice(3), chatMessage(RIVAL, '在吗'), chatMessage(RIVAL, '好')]
    update({ chat: withNew })
    expect(log().scrollTop).toBe(20)

    scroll.mockClear()
    update({ chat: [...withNew, chatMessage(RIVAL, '走吧')] })
    expect(scroll).not.toHaveBeenCalled()

    // In a narrower log, every message takes up one more line.
    await scrollTo(120)
    layout.messageHeight = 70
    resize()
    expect(log().scrollTop).toBe(160)

    // In a wider one, it is the other way round, and Safari scrolls before it reports the size.
    await scrollTo(220)
    layout.messageHeight = 50
    fireEvent.scroll(log())
    resize()
    await settle()
    expect(log().scrollTop).toBe(160)
    expect(screen.getByRole('button', { name: '回到最新消息' })).toBeInTheDocument()

    // It also scrolls for a layout that nobody ever sees.
    fireEvent.scroll(log(), { target: { scrollTop: 130 } })
    resize()
    await settle()
    expect(log().scrollTop).toBe(160)

    // Or it shows one for a moment, and there the end is in view.
    layout.height = 400
    fireEvent.scroll(log())
    resize()
    await settle()
    expect(log().scrollTop).toBe(100)
    layout.height = 300
    resize()
    expect(log().scrollTop).toBe(160)

    // There is no place to hold when the message itself has to go. Then the next one counts.
    await scrollTo(70)
    scroll.mockClear()
    const rest = [...withNew.slice(2), chatMessage(RIVAL, '走吧'), chatMessage(RIVAL, '该你了')]
    update({ chat: rest })
    expect(scroll).not.toHaveBeenCalled()
    await settle()
    update({ chat: [...rest.slice(1), chatMessage(RIVAL, '还在吗')] })
    expect(log().scrollTop).toBe(20)
  })

  it('tells the scrolling of a reader from the messages that arrive meanwhile', async () => {
    const resize = mockResizing()
    let chat = Array.from({ length: 10 }, () => chatMessage(RIVAL, '你好'))
    const { update } = renderWide(room, { chat })
    mockLayout(log(), { messageHeight: 50, height: 300 })
    await settle()
    const receive = () => update({ chat: (chat = [...chat, chatMessage(RIVAL, '在吗')]) })

    // Up from the end, right before a message
    fireEvent.scroll(log(), { target: { scrollTop: 100 } })
    receive()
    await settle()
    expect(log().scrollTop).toBe(100)

    // Back to the end, right before the next one
    fireEvent.scroll(log(), { target: { scrollTop: 250 } })
    receive()
    await settle()
    expect(log().scrollTop).toBe(300)

    // Up again, right after one
    receive()
    fireEvent.scroll(log(), { target: { scrollTop: 100 } })
    await settle()
    expect(log().scrollTop).toBe(100)

    // Here it was the browser that has scrolled, for another size, and it had no time to say so.
    log().scrollTop = 40
    receive()
    fireEvent.scroll(log())
    resize()
    await settle()
    expect(log().scrollTop).toBe(100)
  })

  it('takes a reader back to the newest message, and the keyboard with them', async () => {
    const { user } = renderWide(room, { chat: [chatMessage(RIVAL, '你好')] })
    vi.spyOn(log(), 'scrollHeight', 'get').mockReturnValue(500)
    const button = () => screen.getByRole('button', { name: '回到最新消息' })

    await scrollTo(100)
    await user.click(button())
    expect(log().scrollTop).toBe(500)
    expect(log()).toHaveFocus()

    await scrollTo(100)
    act(() => button().focus())
    await scrollTo(500)
    expect(log()).toHaveFocus()
  })

  it('keeps the keyboard when the focused part goes away', async () => {
    const { user, updateRoom } = renderWide({ ...room, spectators: [player('小蓝')] })
    act(() => screen.getByRole('button', { name: '1 人观战' }).focus())
    updateRoom({ spectators: [] })
    expect(log()).toHaveFocus()

    await user.click(field())
    updateRoom({ config: { ...room.config, disableChat: true } })
    expect(log()).toHaveFocus()
  })

  it('sends a message with Enter and clears the field', async () => {
    const { client, user } = renderWide(room)
    await user.type(field(), '  请多指教 {Enter}')
    expect(client.calls).toEqual([['sendChat', '请多指教']])
    expect(field()).toHaveValue('')
  })

  it('is free for the next message before the server has answered', async () => {
    const { client, user } = renderWide(room)
    const answer = Promise.withResolvers<ActionResult>()
    vi.spyOn(client, 'sendChat').mockReturnValue(answer.promise)

    await user.type(field(), '你好{Enter}')
    expect(field()).toHaveValue('')
    await user.type(field(), '再来')
    await act(async () => answer.resolve({ ok: true }))
    expect(field()).toHaveValue('再来')
  })

  it('sends no blank message', async () => {
    const { client, user } = renderWide(room)
    await user.type(field(), '   {Enter}')
    expect(send()).toHaveAttribute('aria-disabled', 'true')
    expect(client.calls).toEqual([])
  })

  describe('after too many messages', () => {
    /** As after so many of them at this moment */
    const after = (count: number) => ({ chatBusyUntil: Date.now() + count * 3_000 })
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }))

    it('counts down until the next one can go, and keeps its text', async () => {
      const { client, user, update } = renderWide(room)
      update(after(4))
      expect(send()).toBeInTheDocument()
      update(after(5))
      const waiting = screen.getByRole('button', { name: '发送（3 秒后）' })
      expect(waiting).toHaveTextContent('3s')
      expect(screen.getByText('稍等几秒才能发送下一条消息')).toHaveAttribute('role', 'status')

      await user.type(field(), '再来{Enter}')
      await user.click(waiting)
      expect(client.calls).toEqual([])
      expect(field()).toHaveValue('再来')

      await pass(3_000)
      expect(screen.queryByText('稍等几秒才能发送下一条消息')).not.toBeInTheDocument()
      await user.click(send())
      expect(client.calls).toEqual([['sendChat', '再来']])
    })

    it('goes by the pace that the host has set', () => {
      const { update, updateRoom } = renderWide(room)
      expect(field()).toHaveAttribute('placeholder', '说点什么')
      update({ chatBusyUntil: Date.now() + 10_000 })
      expect(send()).toBeInTheDocument()
      updateRoom({ config: { ...room.config, slowChat: true } })
      expect(field()).toHaveAttribute('placeholder', '慢速聊天，每 10 秒一条')
      expect(screen.getByRole('button', { name: '发送（10 秒后）' })).toBeInTheDocument()

      updateRoom({ config: { ...room.config, slowChat: true, disableChat: true } })
      expect(screen.queryByText('稍等几秒才能发送下一条消息')).not.toBeInTheDocument()
    })
  })

  it('keeps the text when it could not be sent', async () => {
    const { client, user } = renderWide(room)
    client.results.sendChat = { ok: false, code: 'RATE_LIMITED' }

    await user.type(field(), '你好{Enter}')
    expect(await screen.findByText('操作太频繁，请稍后再试')).toBeInTheDocument()
    expect(field()).toHaveValue('你好')
  })

  it('keeps the text also if it was sent in the middle of a composition', async () => {
    const { client, user } = renderWide(room)
    const answer = Promise.withResolvers<ActionResult>()
    const sendChat = vi.spyOn(client, 'sendChat').mockReturnValue(answer.promise)

    compose('zai')
    await user.click(send())
    expect(sendChat).toHaveBeenCalledWith('zai')
    expect(field()).toHaveValue('')
    await act(async () => answer.resolve({ ok: false, code: 'RATE_LIMITED' }))
    expect(field()).toHaveValue('zai')
  })

  it('puts the text it could not send before what was typed since', async () => {
    const { client, user } = renderWide(room)
    const answer = Promise.withResolvers<ActionResult>()
    vi.spyOn(client, 'sendChat').mockReturnValue(answer.promise)

    await user.type(field(), '你好{Enter}再')
    await act(async () => {
      answer.resolve({ ok: false, code: 'TIMEOUT' })
      await new Promise(resolve => setTimeout(resolve))
      // React has not updated the field yet.
      expect(field()).toHaveValue('再')
      fireEvent.change(field(), { target: { value: '再来' } })
    })
    expect(field()).toHaveValue('你好再来')
  })

  it('leaves the text alone while an input method is at work on it', async () => {
    const { client, user } = renderWide(room)
    const answer = Promise.withResolvers<ActionResult>()
    vi.spyOn(client, 'sendChat').mockReturnValue(answer.promise)

    await user.type(field(), '你好{Enter}')
    fireEvent.compositionStart(field())
    await act(async () => answer.resolve({ ok: false, code: 'RATE_LIMITED' }))
    expect(field()).toHaveValue('')
    fireEvent.change(field(), { target: { value: 'zai' } })
    expect(field()).toHaveValue('zai')

    fireEvent.change(field(), { target: { value: '再来' } })
    fireEvent.compositionEnd(field())
    expect(field()).toHaveValue('你好再来')
  })

  it('gets back what could not be sent, also if it was muted in between', async () => {
    const { client, user, updateRoom } = renderWide(room)
    const answer = Promise.withResolvers<ActionResult>()
    vi.spyOn(client, 'sendChat').mockReturnValue(answer.promise)

    await user.type(field(), '你好{Enter}')
    // The input method is cut off, and no event says so.
    compose('zai')
    updateRoom({ config: { ...room.config, disableChat: true } })
    await act(async () => answer.resolve({ ok: false, code: 'CHAT_DISABLED' }))
    updateRoom({ config: room.config })
    expect(field()).toHaveValue('你好zai')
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

describe('chat in a window that changes its size', () => {
  it('keeps the keyboard', async () => {
    setMedia(WIDE_SCREEN)
    const { user } = renderGomoku(inRoom(room))
    await user.click(field())
    act(() => setMedia())
    expect(chatBar()).toHaveFocus()
    act(() => setMedia(WIDE_SCREEN))
    expect(log()).toHaveFocus()
  })

  it('does not come up over the board again by itself', async () => {
    const { user } = renderGomoku(inRoom(room))
    await user.click(chatBar())
    await user.click(field())
    act(() => setMedia(WIDE_SCREEN))
    expect(log()).toHaveFocus()
    act(() => setMedia())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(chatBar()).toHaveFocus()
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

  it('says how many people watch, but only when there are any', () => {
    const { updateRoom } = renderGomoku(inRoom(room))
    updateRoom({ spectators: [player('小蓝'), player('阿青')] })
    expect(chatBar()).toHaveAccessibleName('聊天，2 人观战')
    updateRoom({ spectators: [] })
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

  it('gets back what could not be sent, also if it was closed in between', async () => {
    const { client, user } = renderGomoku(inRoom(room))
    const answer = Promise.withResolvers<ActionResult>()
    vi.spyOn(client, 'sendChat').mockReturnValue(answer.promise)

    await user.click(chatBar())
    await user.type(field(), '你好{Enter}')
    // The input method is cut off, and no event says so.
    compose('zai')
    await user.click(screen.getByRole('button', { name: '收起聊天' }))
    await act(async () => answer.resolve({ ok: false, code: 'TIMEOUT' }))
    await user.click(chatBar())
    expect(field()).toHaveValue('你好zai')
  })

  it('leaves an input method alone, also if it was closed in between', async () => {
    const { client, user } = renderGomoku(inRoom(room))
    const answer = Promise.withResolvers<ActionResult>()
    vi.spyOn(client, 'sendChat').mockReturnValue(answer.promise)

    await user.click(chatBar())
    await user.type(field(), '你好{Enter}')
    await user.click(screen.getByRole('button', { name: '收起聊天' }))
    await user.click(chatBar())
    compose('zai')
    await act(async () => answer.resolve({ ok: false, code: 'TIMEOUT' }))
    expect(field()).toHaveValue('zai')
    fireEvent.compositionEnd(field())
    expect(field()).toHaveValue('你好zai')
  })

  it('keeps the state of play in view', async () => {
    const { user, updateRoom } = renderGomoku(inRoom(matchRoom([{ row: 7, col: 7 }])))
    await user.click(chatBar())
    const sheet = screen.getByRole('dialog', { name: '聊天' })
    expect(within(sheet).getByText(/^等待对方落子/)).not.toHaveAttribute('data-needs-player')

    const { history, turn } = matchRoom([
      { row: 7, col: 7 },
      { row: 7, col: 8 }
    ])
    updateRoom({ history, turn })
    // The rest is for screen readers, which announce the move from here while the board is hidden.
    const status = within(sheet).getByText(/^轮到您落子/)
    expect(status).toHaveTextContent('轮到您落子，第 2 手白方I8')
    expect(status).toHaveAttribute('role', 'status')
    expect(status).toHaveAttribute('data-needs-player')
  })
})
