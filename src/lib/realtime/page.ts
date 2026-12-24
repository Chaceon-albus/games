/** The page is on screen again, or the network is back. */
export type WakeReason = 'visible' | 'online'

export interface WatchedPage {
  /** For how long nobody has been able to see the page. 0 while it is on screen. */
  hiddenForMs(): number
  unwatch(): void
}

/**
 * Reports every moment at which a connection may have died unnoticed or may work again, and whether
 * the page is in use.
 */
export function watchPage(handlers: {
  onOffline(): void
  onWake(reason: WakeReason): void
  /** Somebody is using the page. Comes with every movement of the pointer. */
  onActivity(): void
  /** The page is closing, or going into the back-forward cache, from where it may return. */
  onHide(): void
}): WatchedPage {
  const listening = new AbortController()
  const { signal } = listening
  // A page can also be opened in the background.
  let hiddenSince = Date.now()

  window.addEventListener('offline', () => handlers.onOffline(), { signal })
  window.addEventListener('online', () => handlers.onWake('online'), { signal })
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'visible') handlers.onWake('visible')
      else hiddenSince = Date.now()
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
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel']) {
    window.addEventListener(type, () => handlers.onActivity(), {
      signal,
      capture: true,
      passive: true
    })
  }
  return {
    hiddenForMs: () => (document.visibilityState === 'hidden' ? Date.now() - hiddenSince : 0),
    unwatch: () => listening.abort()
  }
}
