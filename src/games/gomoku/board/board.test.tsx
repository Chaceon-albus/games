import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import type { Coord, Move } from '@shared/gomoku/protocol'
import { describe, expect, it, vi } from 'vitest'
import { matchRoom } from '@/test/fake-gomoku-client'
import { deriveGameView } from '../client/view'
import { Board } from './board'

const at = (row: number, col: number): Coord => ({ row, col })

function renderBoard(points: Coord[], props: Partial<ComponentProps<typeof Board>> = {}) {
  const room = matchRoom(points)
  const onChoose = vi.fn<(coord: Coord) => void>()
  render(
    <Board
      board={deriveGameView(room).board}
      moves={room.history}
      winningLine={[]}
      pendingMove={null}
      draft={null}
      playColor="black"
      onChoose={onChoose}
      {...props}
    />
  )
  return { onChoose, user: userEvent.setup() }
}

const cell = (name: string | RegExp) => screen.getByRole('button', { name })

describe('Board', () => {
  it('names every point the way players do', () => {
    renderBoard([at(7, 7), at(6, 8)])

    expect(screen.getAllByRole('gridcell')).toHaveLength(225)
    expect(cell('A15，空')).toBeInTheDocument()
    expect(cell('O1，空')).toBeInTheDocument()
    expect(cell('H8，黑子')).toBeInTheDocument()
    expect(cell('I9，白子，最后一手')).toBeInTheDocument()
  })

  it('names the winning line, the pending stone and the chosen point', () => {
    const pendingMove: Move = { ...at(0, 0), player: 'black' }
    const draft: Move = { ...at(0, 1), player: 'black' }
    renderBoard([at(7, 7)], { winningLine: [at(7, 7)], pendingMove, draft })

    expect(cell('H8，黑子，最后一手，五子连珠')).toBeInTheDocument()
    expect(cell('A15，正在落子')).toBeInTheDocument()
    expect(cell('B15，空，已选中，再按一次落子')).toBeInTheDocument()
  })

  it('reports the point that was clicked', async () => {
    const { user, onChoose } = renderBoard([])
    await user.click(cell('L4，空'))
    expect(onChoose).toHaveBeenCalledExactlyOnceWith(at(11, 11))
  })

  it('is one stop in the tab order and moves with the arrow keys', async () => {
    const { user, onChoose } = renderBoard([])

    await user.tab()
    expect(cell('H8，空')).toHaveFocus()
    await user.keyboard('{ArrowUp}{ArrowRight}{ArrowRight}')
    expect(cell('J9，空')).toHaveFocus()
    await user.keyboard('{Enter}')
    await user.keyboard('{ArrowDown}{ArrowLeft} ')
    expect(onChoose.mock.calls).toEqual([[at(6, 9)], [at(7, 8)]])

    await user.tab()
    expect(document.body).toHaveFocus()
    await user.tab({ shift: true })
    expect(cell('I8，空')).toHaveFocus()
  })

  it('plays once however long the key is held down', async () => {
    const { user, onChoose } = renderBoard([])
    await user.tab()
    await user.keyboard('{Enter>4/}')
    expect(onChoose).toHaveBeenCalledOnce()
    await user.keyboard('{ArrowRight>3/}')
    expect(cell('K8，空')).toHaveFocus()
  })

  it.each(['Enter', ' '])('ignores "%s" when it was pressed before the focus came', key => {
    renderBoard([])
    // The browser clicks a button for a keydown whose default was not prevented.
    expect(fireEvent.keyDown(cell('H8，空'), { key, repeat: true })).toBe(false)
    expect(fireEvent.keyDown(cell('H8，空'), { key })).toBe(true)
  })

  it('jumps to the edges and stops there', async () => {
    const { user } = renderBoard([])

    await user.tab()
    await user.keyboard('{Home}{ArrowLeft}')
    expect(cell('A8，空')).toHaveFocus()
    await user.keyboard('{End}{ArrowRight}')
    expect(cell('O8，空')).toHaveFocus()
    await user.keyboard('{Control>}{Home}{/Control}{ArrowUp}')
    expect(cell('A15，空')).toHaveFocus()
    await user.keyboard('{Control>}{End}{/Control}{ArrowDown}')
    expect(cell('O1，空')).toHaveFocus()
  })

  it('takes no stone on an occupied point', async () => {
    const { user, onChoose } = renderBoard([at(7, 7)])

    expect(cell(/^H8/)).toHaveAttribute('aria-disabled', 'true')
    expect(cell('A1，空')).toHaveAttribute('aria-disabled', 'false')
    await user.click(cell(/^H8/))
    expect(onChoose).not.toHaveBeenCalled()
  })

  it('stays readable with the keyboard while it takes no moves', async () => {
    const { user, onChoose } = renderBoard([at(7, 7)], { playColor: null })

    await user.tab()
    await user.keyboard('{ArrowRight}{Enter}')
    expect(cell('I8，空')).toHaveFocus()
    expect(cell('I8，空')).toHaveAttribute('aria-disabled', 'true')
    expect(onChoose).not.toHaveBeenCalled()
  })
})
