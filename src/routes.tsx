import type { RouteObject } from 'react-router'
import { loadGomokuPage } from '@/games/gomoku/load'
import { CatalogPage } from '@/pages/catalog'
import { ErrorPage } from '@/pages/error'
import { NotFoundPage } from '@/pages/not-found'

// React Router ignores a trailing slash when it matches, so /gomoku also covers /gomoku/.
export const routes: RouteObject[] = [
  {
    // Not loaded on demand like the game: it has to be there when a chunk is not.
    ErrorBoundary: ErrorPage,
    children: [
      { path: '/', Component: CatalogPage },
      {
        path: '/gomoku',
        lazy: async () => ({ Component: (await loadGomokuPage()).GomokuPage }),
        // Shown while the chunk loads on a direct visit
        HydrateFallback: () => null
      },
      { path: '*', Component: NotFoundPage }
    ]
  }
]
