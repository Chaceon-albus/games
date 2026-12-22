import { useCallback, useSyncExternalStore } from 'react'

/** Whole seconds left until a moment in epoch milliseconds, 0 once it has passed. */
export function useCountdown(until: number | null): number {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (until === null || until <= Date.now()) return () => {}
      const timer = setInterval(() => {
        listener()
        if (Date.now() >= until) clearInterval(timer)
      }, 250)
      return () => clearInterval(timer)
    },
    [until]
  )

  return useSyncExternalStore(subscribe, () =>
    until === null ? 0 : Math.max(0, Math.ceil((until - Date.now()) / 1_000))
  )
}
