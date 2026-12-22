/** The page is on screen again, or the network is back. */
export type WakeReason = 'visible' | 'online'

/** Reports every moment at which a connection may have died unnoticed, or may work again. */
export function watchPage(handlers: {
  onOffline(): void
  onWake(reason: WakeReason): void
  /** The page is closing, or going into the back-forward cache, from where it may return. */
  onHide(): void
}): () => void {
  const listening = new AbortController()
  const { signal } = listening

  window.addEventListener('offline', () => handlers.onOffline(), { signal })
  window.addEventListener('online', () => handlers.onWake('online'), { signal })
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'visible') handlers.onWake('visible')
    },
    { signal }
  )
  window.addEventListener(
    'pageshow',
    event => {
      if (event.persisted) handlers.onWake('visible')
    },
    { signal }
  )
  window.addEventListener('pagehide', () => handlers.onHide(), { signal })
  return () => listening.abort()
}
