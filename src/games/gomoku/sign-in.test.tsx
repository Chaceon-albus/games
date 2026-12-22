import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderGomoku } from '@/test/render-gomoku'

const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: '请输入您的昵称' })
const enter = () => screen.getByRole('button', { name: '进入游戏' })

describe('SignIn', () => {
  it('suggests a name, so that one click is enough', async () => {
    const { client, user } = renderGomoku({ phase: 'signed-out' })
    const suggestion = field().value
    expect(suggestion).toMatch(/^五子棋玩家#[1-9]\d\d$/)
    await user.click(enter())
    expect(client.calls).toEqual([['register', suggestion]])
  })

  it('replaces the suggestion as soon as the player types', async () => {
    const { client, user } = renderGomoku({ phase: 'signed-out' })
    await user.click(field())
    await user.keyboard('小明{Enter}')
    expect(client.calls).toEqual([['register', '小明']])
  })

  it('accepts no blank name', async () => {
    const { client, user } = renderGomoku({ phase: 'signed-out' })
    await user.clear(field())
    await user.type(field(), '   ')
    await user.click(enter())
    expect(client.calls).toEqual([])
    expect(field()).toHaveFocus()
  })

  it('points out a name that is too long instead of cutting it', async () => {
    const { client, user } = renderGomoku({ phase: 'signed-out' })
    await user.clear(field())
    await user.type(field(), '一二三四五六七八九十')
    expect(field()).toBeValid()

    await user.type(field(), '啊{Enter}')
    expect(field()).toBeInvalid()
    expect(field()).toHaveAccessibleDescription('最多 10 个汉字或 20 个字母')
    expect(client.calls).toEqual([])
  })

  it('explains why signing in failed and can try again', async () => {
    const { client, user } = renderGomoku({ phase: 'signed-out' })
    client.results.register = { ok: false, code: 'NETWORK_ERROR' }
    await user.click(enter())
    expect(await screen.findByText('无法连接服务器，请检查网络')).toBeInTheDocument()
    await user.click(enter())
    expect(client.calls).toHaveLength(2)
  })

  it('takes no name while the page is outdated', async () => {
    const { client, user } = renderGomoku({
      phase: 'signed-out',
      connection: { status: 'outdated', attempt: 0, retryAt: null }
    })
    expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument()
    await user.click(enter())
    await user.click(field())
    await user.keyboard('小明{Enter}')
    expect(field()).toHaveValue('小明')
    expect(client.calls).toEqual([])
  })
})
