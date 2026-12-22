import { render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routes } from './routes'

// The game asks the server who the player is as soon as it opens.
const fetchForever = () => new Promise<Response>(() => {})

describe('routes', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each([
    ['/', 'Crystal Games'],
    ['/gomoku', '五子棋'],
    ['/gomoku/', '五子棋'],
    ['/nope', '页面不存在']
  ])('%s shows %s', async (path, heading) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchForever)
    const router = createMemoryRouter(routes, { initialEntries: [path] })
    render(<RouterProvider router={router} />)
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument()
  })
})
