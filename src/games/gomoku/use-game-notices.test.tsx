import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { inRoom, waitingRoom } from '@/test/fake-gomoku-client'
import { renderGomoku } from '@/test/render-gomoku'
import type { GomokuEvent } from './client/types'
import * as sound from './sound'

describe('useGameNotices', () => {
  it.each<[GomokuEvent, string]>([
    [{ type: 'match_voided' }, '有玩家离开，本局作废'],
    [{ type: 'retract_answered', agreed: true }, '对方同意了悔棋'],
    [{ type: 'retract_answered', agreed: false }, '对方拒绝了悔棋'],
    [{ type: 'seat_taken', color: 'white' }, '您已入座，执白后手，准备后即可开局'],
    [{ type: 'seat_taken', color: null }, '您已入座，准备后即可开局'],
    [{ type: 'became_host' }, '房主已离开，您成为了新房主'],
    [{ type: 'room_lost', code: 'ROOM_NOT_FOUND' }, '房间不存在，可能已被销毁'],
    [{ type: 'signed_out' }, '登录状态已失效，请重新进入游戏']
  ])('explains %j', async (event, text) => {
    const { emit } = renderGomoku(inRoom(waitingRoom()))
    emit(event)
    expect(await screen.findByText(text)).toBeInTheDocument()
  })

  it('plays a sound for the stones of others only', () => {
    // The player's own stone has already sounded when it was placed.
    const playStoneSound = vi.spyOn(sound, 'playStoneSound').mockImplementation(() => {})
    const { emit } = renderGomoku(inRoom(waitingRoom()))

    emit({ type: 'stone_placed', bySelf: true })
    expect(playStoneSound).not.toHaveBeenCalled()
    emit({ type: 'stone_placed', bySelf: false })
    expect(playStoneSound).toHaveBeenCalledOnce()
  })
})
