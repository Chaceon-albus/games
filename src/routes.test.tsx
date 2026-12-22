import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { loadGomokuPage } from '@/games/gomoku/load'
import { routes } from './routes'

// Takes the place of the real loader. Not a mock function, because Vitest handles the rejections of
// those, and then nobody would notice that the page does not.
const loader = vi.hoisted(() => ({ load: null as typeof loadGomokuPage | null }))
vi.mock('@/games/gomoku/load', async importOriginal => {
  const original = await importOriginal<{ loadGomokuPage: typeof loadGomokuPage }>()
  return { loadGomokuPage: () => (loader.load ?? original.loadGomokuPage)() }
})

// The game asks the server who the player is as soon as it opens.
const fetchForever = () => new Promise<Response>(() => {})
/** What a browser says about a chunk that a deployment has replaced */
const CHUNK_IS_GONE = new TypeError('Failed to fetch dynamically imported module')

function open(path: string) {
  render(<RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />)
  return userEvent.setup()
}

const heading = (name: string) => screen.findByRole('heading', { name })

describe('routes', () => {
  afterEach(() => {
    loader.load = null
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each([
    ['/', 'Crystal Games'],
    ['/gomoku', '五子棋'],
    ['/gomoku/', '五子棋'],
    ['/nope', '页面不存在']
  ])('%s shows %s', async (path, name) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchForever)
    open(path)
    expect(await heading(name)).toBeInTheDocument()
  })

  it('offers a reload when the game cannot be loaded any more', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { ...location, reload })
    loader.load = () => Promise.reject(CHUNK_IS_GONE)

    const user = open('/')
    await user.click(screen.getByRole('link', { name: /五子棋/ }))
    expect(await heading('页面无法显示')).toBeInTheDocument()
    expect(reload).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: '刷新页面' }))
    expect(reload).toHaveBeenCalledOnce()
  })

  it('shows the same page when the game breaks while it is on screen', async () => {
    // React and React Router both report the error, which is of no interest here.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const GomokuPage = () => {
      throw new Error('Broken')
    }
    loader.load = () => Promise.resolve({ GomokuPage })

    open('/gomoku')
    expect(await heading('页面无法显示')).toBeInTheDocument()
    expect(screen.queryByText(/Broken/)).not.toBeInTheDocument()
  })

  it('keeps quiet when loading the game ahead of the click fails', async () => {
    const onUnhandled = vi.fn()
    process.on('unhandledRejection', onUnhandled)
    let attempts = 0
    loader.load = () => {
      attempts++
      return Promise.reject(CHUNK_IS_GONE)
    }

    const user = open('/')
    await user.hover(screen.getByRole('link', { name: /五子棋/ }))
    expect(attempts).toBe(1)
    // Node reports a rejection once the microtasks are done.
    await new Promise(resolve => setTimeout(resolve))
    process.off('unhandledRejection', onUnhandled)

    expect(onUnhandled).not.toHaveBeenCalled()
    expect(await heading('Crystal Games')).toBeInTheDocument()
  })
})
