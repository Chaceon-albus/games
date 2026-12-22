import type { RouteObject } from 'react-router'
import { CatalogPage } from '@/pages/catalog'
import { NotFoundPage } from '@/pages/not-found'

// React Router ignores a trailing slash when it matches, so /gomoku also covers /gomoku/.
export const routes: RouteObject[] = [
  { path: '/', Component: CatalogPage },
  {
    path: '/gomoku',
    lazy: async () => ({ Component: (await import('@/games/gomoku/page')).GomokuPage }),
    // Shown while the chunk loads on a direct visit
    HydrateFallback: () => null
  },
  { path: '*', Component: NotFoundPage }
]
