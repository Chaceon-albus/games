import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ROUND } from '@/components/crystal/inspection'
import { CatalogPage } from './catalog'

// Tells whether it is to turn. How it does that is tested with the crystal itself.
vi.mock('@/components/crystal/turning-crystal', () => ({
  TurningCrystal: ({ isTurning }: { isTurning: boolean }) => (isTurning ? 'turns' : 'rests')
}))

const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))

function renderCard() {
  render(<CatalogPage />, { wrapper: MemoryRouter })
  const title = screen.getByRole('heading', { name: '更多内容敬请期待' })
  return { title, card: title.closest('section')! }
}

describe('the card of what is to come', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('turns its crystal while a mouse is on it', () => {
    const { title, card } = renderCard()
    expect(card).toHaveTextContent('rests')
    fireEvent.pointerOver(title, { pointerType: 'mouse' })
    pass(3000 * ROUND)
    expect(card).toHaveTextContent('turns')
    fireEvent.pointerOut(title, { pointerType: 'mouse', relatedTarget: document.body })
    expect(card).toHaveTextContent('rests')
  })

  it('turns it for one round after a tap', () => {
    const { title, card } = renderCard()
    fireEvent.pointerUp(title, { pointerType: 'touch' })
    expect(card).toHaveTextContent('turns')
    pass(1000 * ROUND - 1)
    expect(card).toHaveTextContent('turns')
    pass(1)
    expect(card).toHaveTextContent('rests')
  })
})
