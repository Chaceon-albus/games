import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useHoverOrTap } from './use-hover-or-tap'

type PointerEventName = 'pointerOver' | 'pointerDown' | 'pointerUp' | 'pointerCancel' | 'pointerOut'

const TAP: PointerEventName[] = ['pointerOver', 'pointerDown', 'pointerUp', 'pointerOut']

function Card() {
  const [isActive, props] = useHoverOrTap(1000)
  return <div {...props}>{isActive && 'active'}</div>
}

function renderCard() {
  const { container, unmount } = render(<Card />, { reactStrictMode: true })
  const card = container.firstElementChild!
  return {
    unmount,
    isActive: () => card.textContent === 'active',
    /** What a browser reports of a pointer */
    report: (pointerType: string, ...names: PointerEventName[]) => {
      for (const name of names) fireEvent[name](card, { pointerType, relatedTarget: document.body })
    }
  }
}

const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))

describe('useHoverOrTap', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('lasts for as long as a mouse stays, whatever its buttons do', () => {
    const { isActive, report } = renderCard()
    expect(isActive()).toBe(false)
    report('mouse', 'pointerOver')
    pass(5000)
    expect(isActive()).toBe(true)
    report('mouse', 'pointerDown', 'pointerUp')
    pass(5000)
    expect(isActive()).toBe(true)
    report('mouse', 'pointerOut')
    expect(isActive()).toBe(false)
  })

  it.each(['touch', 'pen'])('lasts for a while after the last tap (%s)', pointerType => {
    const { isActive, report } = renderCard()
    report(pointerType, ...TAP)
    pass(600)
    report(pointerType, ...TAP)
    pass(999)
    expect(isActive()).toBe(true)
    pass(1)
    expect(isActive()).toBe(false)
  })

  it('lasts for just as long after a tap at the moment when the last one ends', () => {
    const { isActive, report } = renderCard()
    report('touch', ...TAP)
    act(() => {
      vi.advanceTimersByTime(1000)
      report('touch', ...TAP)
    })
    pass(999)
    expect(isActive()).toBe(true)
    pass(1)
    expect(isActive()).toBe(false)
  })

  it('does not take a finger that scrolls for a tap', () => {
    const { isActive, report } = renderCard()
    report('touch', 'pointerOver', 'pointerDown', 'pointerCancel', 'pointerOut')
    expect(isActive()).toBe(false)
  })

  it('goes by the mouse that has come after a tap, even at its last moment', () => {
    const { isActive, report } = renderCard()
    report('touch', ...TAP)
    act(() => {
      report('mouse', 'pointerOver')
      vi.advanceTimersByTime(1000)
    })
    pass(5000)
    expect(isActive()).toBe(true)
    report('mouse', 'pointerOut')
    expect(isActive()).toBe(false)
  })

  it('goes by the mouse that is there during a tap', () => {
    const { isActive, report } = renderCard()
    report('mouse', 'pointerOver')
    report('touch', ...TAP)
    pass(5000)
    expect(isActive()).toBe(true)
    report('touch', ...TAP)
    report('mouse', 'pointerOut')
    expect(isActive()).toBe(false)
  })

  it('leaves no timer behind', () => {
    const { report, unmount } = renderCard()
    report('touch', ...TAP)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
