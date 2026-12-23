import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { inRoom, SYNCED, waitingRoom } from '@/test/fake-gomoku-client'
import { renderGomoku } from '@/test/render-gomoku'
import type { ConnectionStatus } from './client/types'

const connection = (status: ConnectionStatus) => ({ status, attempt: 0, retryAt: null })

describe('ConnectionNotice', () => {
  it.each<[ConnectionStatus, string, string]>([
    ['waiting', '连接已断开，正在自动重试', '立即重试'],
    ['replaced', '已在其他页面打开，本页已暂停', '在此页继续']
  ])('explains %s and offers a way on', async (status, text, action) => {
    const { client, user, update } = renderGomoku(
      inRoom(waitingRoom(), { connection: connection(status) })
    )
    expect(screen.getByText(text).closest('[role=status]')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: action }))
    expect(client.calls).toEqual([['resume']])

    update({ connection: SYNCED })
    expect(screen.queryByText(text)).not.toBeInTheDocument()
  })

  it('says that a departure waits for the connection', () => {
    const { update } = renderGomoku(
      inRoom(waitingRoom(), {
        pendingActions: new Set(['leave_room']),
        connection: connection('connecting')
      })
    )
    // The line about the state of play says that the player is leaving.
    expect(screen.queryByText('正在连接…')).not.toBeInTheDocument()

    update({ connection: connection('waiting') })
    expect(screen.getByText('正在离开房间，重新连接后完成')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '立即重试' })).toBeInTheDocument()
  })

  it('asks for a reload after an update of the game', () => {
    renderGomoku(inRoom(waitingRoom(), { connection: connection('outdated') }))
    expect(screen.getByText('游戏已更新，刷新后即可继续')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument()
  })

  it('says when it is connecting, in the lobby as well', () => {
    renderGomoku({ phase: 'lobby', connection: connection('connecting') })
    expect(screen.getByText('正在连接…')).toBeInTheDocument()
  })
})
