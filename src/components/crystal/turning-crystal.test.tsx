import { act, render } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REDUCED_MOTION, setMedia } from '@/test/media'
import { TurningCrystal } from './turning-crystal'

const pass = (seconds: number) => act(() => vi.advanceTimersByTime(seconds * 1000))

function renderCrystal(isTurning = false) {
  const show = (turns: boolean) => (
    <StrictMode>
      <TurningCrystal isTurning={turns} />
    </StrictMode>
  )
  const { container, rerender, unmount } = render(show(isTurning))
  return {
    unmount,
    turn: (turns: boolean) => rerender(show(turns)),
    html: () => container.innerHTML,
    /** The groups with the resting crystal and the moving one */
    groups: () => Array.from(container.querySelectorAll('svg > g')),
    outline: () => container.querySelector('g:last-child > .crystal-outline')?.getAttribute('d')
  }
}

describe('TurningCrystal', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('moves in place of the mark, and is nothing but the mark again when it is home', () => {
    const crystal = renderCrystal()
    const atRest = crystal.html()
    expect(crystal.groups()).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)

    crystal.turn(true)
    const [mark, moving, ...others] = crystal.groups()
    expect(mark).toHaveAttribute('display', 'none')
    expect(others).toEqual([])
    expect(moving.querySelectorAll('.crystal-outline')).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(1)

    const first = crystal.outline()
    pass(3)
    expect(crystal.outline()).not.toBe(first)

    crystal.turn(false)
    pass(0.5)
    expect(crystal.groups()).toHaveLength(2)
    pass(4.5)
    expect(crystal.html()).toBe(atRest)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('turns again when it is told to just as it has come home', () => {
    const crystal = renderCrystal()
    const atRest = crystal.html()
    crystal.turn(true)
    pass(1)
    crystal.turn(false)
    act(() => {
      vi.advanceTimersByTime(5_000)
      crystal.turn(true)
    })
    const home = crystal.outline()
    pass(3)
    expect(crystal.outline()).not.toBe(home)

    crystal.turn(false)
    pass(5)
    expect(crystal.html()).toBe(atRest)
  })

  it('cancels its frame when it is removed', () => {
    const { unmount } = renderCrystal(true)
    pass(1)
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rests where less motion is asked for, and comes home when that is asked for later', () => {
    const crystal = renderCrystal()
    const atRest = crystal.html()
    crystal.turn(true)
    pass(1)
    act(() => setMedia(REDUCED_MOTION))
    pass(5)
    expect(crystal.html()).toBe(atRest)

    crystal.turn(false)
    crystal.turn(true)
    expect(crystal.html()).toBe(atRest)
    expect(vi.getTimerCount()).toBe(0)
  })
})
