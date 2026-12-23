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
  const onChoose = vi.fn<(coord: Coord) => void>()
  const boardWith = (points: Coord[], props: Partial<ComponentProps<typeof Board>>) => {
    const room = matchRoom(points)
    return (
      <Board
        board={deriveGameView(room).board}
        moves={room.history}
        winningLine={[]}
        isRestored={false}
        pendingMove={null}
        draft={null}
        playColor="black"
        onChoose={onChoose}
        {...props}
      />
    )
  }
  const { container, rerender } = render(boardWith(points, props))
  return {
    onChoose,
    user: userEvent.setup(),
    update: (...args: Parameters<typeof boardWith>) => rerender(boardWith(...args)),
    stones: () => Array.from(container.querySelectorAll('.stone')),
    picture: () => container.querySelector('.board-picture'),
    light: () => container.querySelector('.winning-light'),
    aim: () => {
      const { style, dataset } = container.querySelector<HTMLElement>('.board-aim')!
      const [row, col] = ['--row', '--col'].map(name => Number(style.getPropertyValue(name)))
      return { at: at(row, col), isShown: 'shown' in dataset, isGliding: 'gliding' in dataset }
    }
  }
}

const cell = (name: string | RegExp) => screen.getByRole('button', { name })

/** Unlike `user.hover`, this names the other element as browsers do, so React knows what was left. */
function moveMouse(from: Element, to: Element) {
  fireEvent.pointerOut(from, { relatedTarget: to, pointerType: 'mouse' })
  fireEvent.pointerOver(to, { relatedTarget: from, pointerType: 'mouse' })
}

describe('Board', () => {
  it('names every point the way players do', () => {
    renderBoard([at(7, 7), at(6, 8)])

    expect(screen.getAllByRole('gridcell')).toHaveLength(225)
    expect(cell('A15，空')).toBeInTheDocument()
    expect(cell('O1，空')).toBeInTheDocument()
    expect(cell('H8，黑子')).toBeInTheDocument()
    expect(cell('I9，白子，最后一手')).toBeInTheDocument()
  })

  it('prints the coordinates at the lines that they name', () => {
    const { picture } = renderBoard([])
    const printed = (side: string, axis: string) =>
      Array.from(picture()!.querySelectorAll(`${side} text`), text => [
        text.textContent,
        Number(text.getAttribute(axis))
      ])
    expect(printed('.board-rows', 'y')).toEqual(
      Array.from({ length: 15 }, (_, row) => [String(15 - row), row + 0.5])
    )
    expect(printed('.board-columns', 'x')).toEqual(
      Array.from('ABCDEFGHIJKLMNO', (name, col) => [name, col + 0.5])
    )
  })

  it('names the winning line, the pending stone and the chosen point', () => {
    const pendingMove: Move = { ...at(0, 0), player: 'black' }
    const draft: Move = { ...at(0, 1), player: 'black' }
    renderBoard([at(7, 7)], { winningLine: [at(7, 7)], pendingMove, draft })

    expect(cell('H8，黑子，最后一手，五子连珠')).toBeInTheDocument()
    expect(cell('A15，正在落子')).toBeInTheDocument()
    expect(cell('B15，空，已选中，再按一次落子')).toBeInTheDocument()
  })

  it('draws the stones in reading order, so that none lies in the shadow of another', () => {
    const { stones } = renderBoard([at(7, 7), at(6, 8), at(8, 0)], {
      pendingMove: { ...at(7, 6), player: 'white' },
      draft: { ...at(6, 9), player: 'white' }
    })

    const points = stones().map(stone => [stone.getAttribute('y'), stone.getAttribute('x')])
    expect(points).toEqual([
      ['6.5', '8.5'],
      ['6.5', '9.5'],
      ['7.5', '6.5'],
      ['7.5', '7.5'],
      ['8.5', '0.5']
    ])
  })

  it('lets no shadow of another stone show through a faded one', () => {
    const { stones } = renderBoard([at(6, 7), at(7, 7)], { winningLine: [at(6, 7)] })

    const [winning, faded] = stones()
    const disc = faded.previousElementSibling
    expect(disc?.tagName).toBe('circle')
    expect(disc?.previousElementSibling).toBe(winning)
  })

  it('lets the winning stones stand out one after another from the last one', () => {
    const line = [at(7, 6), at(7, 7), at(7, 8), at(7, 5), at(7, 4)]
    const { stones, light } = renderBoard([at(7, 4), at(0, 0), ...line.slice(0, 4)], {
      winningLine: line
    })

    const distance = (element: Element) =>
      (element as SVGElement).style.getPropertyValue('--distance')
    expect(stones().map(stone => [stone.getAttribute('data-state'), distance(stone)])).toEqual([
      ['faded', ''],
      ['winning', '2'],
      ['winning', '1'],
      ['winning', '0'],
      ['winning', '1'],
      ['winning', '2']
    ])
    expect(Array.from(light()!.querySelectorAll('circle'), distance).sort()).toEqual([
      '0',
      '1',
      '1',
      '2',
      '2'
    ])
  })

  it('shows a restored result without any motion', () => {
    const won = { winningLine: [at(7, 7)] }
    const { picture, light, update } = renderBoard([at(7, 7)], { ...won, isRestored: true })
    expect(picture()).toHaveAttribute('data-restored')

    // The next match on the same board
    update([], {})
    expect(light()).toBeNull()
    expect(picture()).not.toHaveAttribute('data-restored')
    update([at(7, 7)], won)
    expect(light()).not.toBeNull()
    expect(picture()).not.toHaveAttribute('data-restored')
  })

  it('keeps the element of a stone from the choice of its point to the end of the match', () => {
    const before = [at(9, 9), at(5, 5)]
    const chosen: Move = { ...at(7, 7), player: 'black' }
    const { stones, update } = renderBoard(before, { draft: chosen })
    const stone = stones()[1]
    expect(stone).toHaveAttribute('data-state', 'draft')

    update(before, { pendingMove: chosen })
    expect(stones()[1]).toBe(stone)
    expect(stone).toHaveAttribute('data-state', 'pending')

    update([...before, chosen], {})
    expect(stones()[1]).toBe(stone)
    expect(stone).not.toHaveAttribute('data-state')

    // One more stone before it in the drawing
    update([...before, chosen, at(5, 6)], { winningLine: [at(9, 9)] })
    expect(stones()[2]).toBe(stone)
    expect(stone).toHaveAttribute('data-state', 'faded')
  })

  it('reports the point that was clicked', async () => {
    const { user, onChoose } = renderBoard([])
    await user.click(cell('L4，空'))
    expect(onChoose).toHaveBeenCalledExactlyOnceWith(at(11, 11))
  })

  it('frames the point at the mouse and glides along with it', () => {
    const { aim } = renderBoard([])
    expect(aim().isShown).toBe(false)

    moveMouse(document.body, cell('L4，空'))
    expect(aim()).toEqual({ at: at(11, 11), isShown: true, isGliding: false })
    moveMouse(cell('L4，空'), cell('M4，空'))
    expect(aim()).toEqual({ at: at(11, 12), isShown: true, isGliding: true })

    // Off the board and back at another point
    moveMouse(cell('M4，空'), document.body)
    expect(aim()).toMatchObject({ at: at(11, 12), isShown: false })
    moveMouse(document.body, cell('A1，空'))
    expect(aim()).toEqual({ at: at(14, 0), isShown: true, isGliding: false })
  })

  it('frames a point only while it takes a stone', () => {
    const { aim, update } = renderBoard([at(7, 7)])
    moveMouse(document.body, cell(/^H8/))
    expect(aim().isShown).toBe(false)
    moveMouse(cell(/^H8/), cell('I8，空'))
    expect(aim()).toEqual({ at: at(7, 8), isShown: true, isGliding: true })

    // The mouse rests there while the opponent has the turn.
    update([at(7, 7)], { playColor: null })
    expect(aim().isShown).toBe(false)
    update([at(7, 7), at(6, 6)], {})
    expect(aim()).toMatchObject({ at: at(7, 8), isShown: true })
  })

  it('frames nothing for a finger, but the mouse again once it moves', async () => {
    const { user, aim, onChoose } = renderBoard([])
    moveMouse(document.body, cell('H8，空'))

    await user.pointer({ keys: '[TouchA>]', target: cell('L4，空') })
    expect(aim().isShown).toBe(false)
    await user.pointer({ keys: '[/TouchA]', target: cell('L4，空') })
    expect(onChoose).toHaveBeenCalledExactlyOnceWith(at(11, 11))
    expect(aim().isShown).toBe(false)

    fireEvent.pointerMove(cell('H8，空'), { pointerType: 'mouse' })
    expect(aim()).toEqual({ at: at(7, 7), isShown: true, isGliding: false })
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
