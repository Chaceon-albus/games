import { render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, it } from 'vitest'
import { routes } from './routes'

describe('routes', () => {
  it.each([
    ['/', 'Crystal Games'],
    ['/gomoku', '五子棋'],
    ['/gomoku/', '五子棋'],
    ['/nope', '页面不存在']
  ])('%s shows %s', async (path, heading) => {
    const router = createMemoryRouter(routes, { initialEntries: [path] })
    render(<RouterProvider router={router} />)
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument()
  })
})
