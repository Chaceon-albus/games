import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { watchTheme } from '@/lib/theme'
import { DARK_SYSTEM, setMedia } from '@/test/media'
import { ThemeMenu } from './theme-menu'

const page = document.documentElement
const choose = async (option: string) => {
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: /^主题/ }))
  await user.click(screen.getByRole('menuitemradio', { name: option }))
}

describe('ThemeMenu', () => {
  let stop = () => {}
  beforeEach(() => (stop = watchTheme()))
  afterEach(() => stop())

  it('follows the system until the player decides', async () => {
    render(<ThemeMenu />)
    expect(page).not.toHaveClass('dark')
    act(() => setMedia(DARK_SYSTEM))
    expect(page).toHaveClass('dark')

    await choose('浅色')
    expect(page).not.toHaveClass('dark')
    expect(screen.getByRole('button', { name: '主题：浅色' })).toBeInTheDocument()
  })

  it('remembers the choice, and forgets it for 跟随系统', async () => {
    render(<ThemeMenu />)
    await choose('深色')
    expect(page).toHaveClass('dark')
    // index.html reads this entry before the first paint.
    expect(localStorage.getItem('theme')).toBe('dark')

    await choose('跟随系统')
    expect(page).not.toHaveClass('dark')
    expect(localStorage.getItem('theme')).toBeNull()
  })

  it('takes over a choice from another tab', () => {
    render(<ThemeMenu />)
    localStorage.setItem('theme', 'dark')
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'theme' })))
    expect(page).toHaveClass('dark')
    expect(screen.getByRole('button', { name: '主题：深色' })).toBeInTheDocument()
  })
})
