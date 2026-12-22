import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { inRoom, matchRoom, player, SYNCED } from '@/test/fake-gomoku-client'
import { setMedia, TOUCH } from '@/test/media'
import { renderGomoku } from '@/test/render-gomoku'

const OPENING = [
  { row: 7, col: 7 },
  { row: 6, col: 8 }
]
const cell = (name: string | RegExp) => screen.getByRole('button', { name })
const confirmButton = () => screen.getByRole('button', { name: /^落子/ })

describe('placing a stone', () => {
  it('takes one click with a mouse', async () => {
    const { client, user } = renderGomoku(inRoom(matchRoom(OPENING)))

    await user.click(cell('J8，空'))
    expect(client.calls).toEqual([['placeStone', { row: 7, col: 9 }]])
    expect(screen.queryByRole('button', { name: /^落子/ })).not.toBeInTheDocument()
  })

  it('takes a second tap on the same point of a touch screen', async () => {
    setMedia(TOUCH)
    const { client, user } = renderGomoku(inRoom(matchRoom(OPENING)))

    await user.click(cell('J8，空'))
    await user.click(cell('K8，空'))
    expect(client.calls).toEqual([])
    expect(cell('J8，空')).toBeInTheDocument()

    await user.click(cell('K8，空，已选中，再按一次落子'))
    expect(client.calls).toEqual([['placeStone', { row: 7, col: 10 }]])
  })

  it('can be confirmed with a button that names the point', async () => {
    setMedia(TOUCH)
    const { client, user } = renderGomoku(inRoom(matchRoom(OPENING)))
    expect(confirmButton()).toHaveAttribute('aria-disabled', 'true')

    await user.click(cell('K8，空'))
    expect(confirmButton()).toHaveAccessibleName('落子 K8')
    await user.click(confirmButton())
    expect(client.calls).toEqual([['placeStone', { row: 7, col: 10 }]])
  })

  describe('forgets the chosen point', () => {
    const ELSEWHERE = matchRoom([OPENING[0], { row: 0, col: 1 }])

    /** The next tap on the chosen point has to choose it again instead of placing a stone. */
    const expectForgotten = async ({ client, user }: ReturnType<typeof renderGomoku>) => {
      expect(cell('K8，空')).toBeInTheDocument()
      expect(confirmButton()).toHaveAttribute('aria-disabled', 'true')
      await user.click(cell('K8，空'))
      expect(client.calls).toEqual([])
    }
    const choose = async () => {
      setMedia(TOUCH)
      const page = renderGomoku(inRoom(matchRoom(OPENING)))
      await page.user.click(cell('K8，空'))
      return page
    }

    it('when the opponent takes a stone back and places it elsewhere', async () => {
      const page = await choose()
      const { history, turn } = matchRoom(OPENING.slice(0, 1))
      page.updateRoom({ history, turn })
      page.updateRoom({ history: ELSEWHERE.history, turn: ELSEWHERE.turn })
      await expectForgotten(page)
    })

    it('when another position appears at once with as many stones', async () => {
      const page = await choose()
      page.updateRoom({ history: ELSEWHERE.history })
      await expectForgotten(page)
    })

    it('when the turn is over, even if the same position comes back', async () => {
      const page = await choose()
      page.updateRoom({ turn: 'white' })
      page.updateRoom({ turn: 'black' })
      await expectForgotten(page)
    })

    it('when the connection is lost', async () => {
      const page = await choose()
      page.update({ connection: { status: 'waiting', attempt: 1, retryAt: null } })
      page.update({ connection: SYNCED })
      await expectForgotten(page)
    })

    it('when a stone is on its way, even if it is refused', async () => {
      const page = await choose()
      page.update({ pendingMove: { row: 0, col: 0 } })
      page.update({ pendingMove: null })
      await expectForgotten(page)
    })

    it('when this player stops confirming stones, even if only for a moment', async () => {
      const page = await choose()
      await page.user.click(screen.getByRole('button', { name: '设置' }))
      await page.user.click(screen.getByRole('switch', { name: '落子确认' }))
      await page.user.click(screen.getByRole('switch', { name: '落子确认' }))
      await page.user.keyboard('{Escape}')
      await expectForgotten(page)
    })

    it('but not when only the room around the board changes', async () => {
      const { client, user, updateRoom } = await choose()
      updateRoom({ history: [...matchRoom(OPENING).history], spectators: [player('阿远')] })
      await user.click(confirmButton())
      expect(client.calls).toEqual([['placeStone', { row: 7, col: 10 }]])
    })
  })

  it('remembers whether this player wants to confirm', async () => {
    const { client, user } = renderGomoku(inRoom(matchRoom(OPENING)))

    await user.click(screen.getByRole('button', { name: '设置' }))
    await user.click(screen.getByRole('switch', { name: '落子确认' }))
    await user.keyboard('{Escape}')

    await user.click(cell('K8，空'))
    expect(client.calls).toEqual([])
    expect(confirmButton()).toHaveAccessibleName('落子 K8')
    expect(localStorage.getItem('gomoku.confirm-move')).toBe('on')
  })

  it('shows no chosen point to a player who no longer wants to confirm', async () => {
    setMedia(TOUCH)
    const { client, user } = renderGomoku(inRoom(matchRoom(OPENING)))
    await user.click(cell('K8，空'))

    await user.click(screen.getByRole('button', { name: '设置' }))
    await user.click(screen.getByRole('switch', { name: '落子确认' }))
    await user.keyboard('{Escape}')
    expect(cell('K8，空')).toBeInTheDocument()
    expect(client.calls).toEqual([])

    await user.click(cell('J8，空'))
    expect(client.calls).toEqual([['placeStone', { row: 7, col: 9 }]])
  })

  it('waits for the turn of this player', async () => {
    const { client, user, updateRoom } = renderGomoku(inRoom(matchRoom(OPENING.slice(0, 1))))

    expect(cell('J8，空')).toHaveAttribute('aria-disabled', 'true')
    await user.click(cell('J8，空'))
    expect(client.calls).toEqual([])

    updateRoom({ history: matchRoom(OPENING).history, turn: 'black' })
    expect(cell('J8，空')).toHaveAttribute('aria-disabled', 'false')
  })

  it('waits for the connection', async () => {
    const { client, user } = renderGomoku(
      inRoom(matchRoom(OPENING), { connection: { status: 'waiting', attempt: 1, retryAt: null } })
    )
    await user.click(cell('J8，空'))
    expect(client.calls).toEqual([])
  })

  it('shows the stone before the server has confirmed it, and places no second one', async () => {
    const { client, user, update } = renderGomoku(inRoom(matchRoom(OPENING)))

    update({ pendingMove: { row: 7, col: 9 } })
    expect(cell('J8，正在落子')).toBeInTheDocument()
    await user.click(cell('K8，空'))
    expect(client.calls).toEqual([])
  })

  it('explains a refusal', async () => {
    const { client, user } = renderGomoku(inRoom(matchRoom(OPENING)))
    client.results.placeStone = { ok: false, code: 'STALE_STATE' }

    await user.click(cell('J8，空'))
    expect(await screen.findByText('局面已经变化，请重新操作')).toBeInTheDocument()
  })
})
