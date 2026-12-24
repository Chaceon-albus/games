import { act, render, screen } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { ArrowLeft } from 'lucide-react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HeaderButton } from './header-button'

const WAYS = {
  mouse: (user: UserEvent) => user.hover(screen.getByRole('button')),
  keyboard: (user: UserEvent) => user.tab()
}

beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }))
afterEach(() => void vi.useRealTimers())

it.each([
  ['mouse', 'narrow', '离开房间'],
  ['keyboard', 'narrow', '离开房间'],
  ['mouse', 'wide', undefined],
  ['keyboard', 'wide', undefined]
] as const)('says once what it does, reached by %s in a %s header', async (way, width, tooltip) => {
  render(
    <HeaderButton label="离开房间" text="离开">
      <ArrowLeft />
    </HeaderButton>
  )
  const button = screen.getByRole('button', { name: '离开房间' })
  // jsdom has no layout, so say here whether the text of the button is on the screen.
  Object.defineProperty(button, 'innerText', { value: width === 'wide' ? button.textContent : '' })

  await WAYS[way](userEvent.setup({ advanceTimers: ms => vi.advanceTimersByTime(ms) }))
  act(() => vi.advanceTimersByTime(1_000))
  expect(screen.queryByRole('tooltip')?.textContent).toBe(tooltip)
})
