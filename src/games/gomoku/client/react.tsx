import {
  createContext,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import type { GomokuClient, GomokuEvent, GomokuState } from './types'

const GomokuClientContext = createContext<GomokuClient | null>(null)

/** Runs the client for as long as the provider is mounted. */
export function GomokuClientProvider({
  client,
  children
}: {
  client: GomokuClient
  children: ReactNode
}) {
  // Child effects run first, so every useGomokuEvents() below is subscribed before the start.
  useEffect(() => {
    client.start()
    return () => client.dispose()
  }, [client])

  return <GomokuClientContext value={client}>{children}</GomokuClientContext>
}

export function useGomokuClient(): GomokuClient {
  const client = use(GomokuClientContext)
  if (!client) throw new Error('useGomokuClient needs a GomokuClientProvider')
  return client
}

/**
 * Reads a part of the client state and renders again when that part changes. The selector may be an
 * inline function. One that builds a new object is safe, but renders on every state change.
 */
export function useGomokuState<T>(selector: (state: GomokuState) => T): T {
  const client = useGomokuClient()
  const subscribe = useCallback((listener: () => void) => client.subscribe(listener), [client])

  // React asks for the snapshot repeatedly and loops if the answer keeps changing, so the selector
  // runs once per state.
  const getSelection = useMemo(() => {
    let selected: { state: GomokuState; value: T } | null = null
    return () => {
      const state = client.getState()
      if (selected?.state !== state) selected = { state, value: selector(state) }
      return selected.value
    }
  }, [client, selector])

  return useSyncExternalStore(subscribe, getSelection)
}

/** Subscribes once for the lifetime of the component and always calls the latest handler. */
export function useGomokuEvents(handler: (event: GomokuEvent) => void): void {
  const client = useGomokuClient()
  const handleEvent = useEffectEvent(handler)
  useEffect(() => client.onEvent(event => handleEvent(event)), [client])
}
