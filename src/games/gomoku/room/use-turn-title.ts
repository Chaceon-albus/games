import { useCallback, useSyncExternalStore } from 'react'
import { useDocumentTitle } from '@/hooks/use-document-title'

/** Calls the player back from another tab. The title stays calm while the page is in view. */
export function useTurnTitle(summons: string | null): void {
  const isHidden = useSyncExternalStore(
    useCallback((listener: () => void) => {
      document.addEventListener('visibilitychange', listener)
      return () => document.removeEventListener('visibilitychange', listener)
    }, []),
    () => document.hidden
  )
  useDocumentTitle(isHidden && summons ? `${summons} · 五子棋` : '五子棋')
}
