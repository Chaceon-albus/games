import { useSyncExternalStore } from 'react'

/** One of a few string values, kept in localStorage and shared by every tab. */
export interface StoredChoice<T extends string> {
  get(): T
  set(value: T): void
  subscribe(listener: () => void): () => void
}

/** The fallback is what a missing or unknown stored value means. Choosing it removes the entry. */
export function createStoredChoice<T extends string>(
  key: string,
  choices: readonly T[],
  fallback: T
): StoredChoice<T> {
  const listeners = new Set<() => void>()
  // Used while storage is blocked, so that a choice at least lasts for this visit.
  let unsaved = fallback

  const handleStorage = (event: StorageEvent) => {
    // The key is null when another tab cleared the whole storage.
    if (event.key === key || event.key === null) listeners.forEach(listener => listener())
  }

  return {
    get() {
      try {
        const stored = localStorage.getItem(key)
        return choices.find(choice => choice === stored) ?? fallback
      } catch {
        return unsaved
      }
    },
    set(value) {
      unsaved = value
      try {
        if (value === fallback) localStorage.removeItem(key)
        else localStorage.setItem(key, value)
      } catch {
        // Kept in memory only.
      }
      listeners.forEach(listener => listener())
    },
    subscribe(listener) {
      if (listeners.size === 0) window.addEventListener('storage', handleStorage)
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) window.removeEventListener('storage', handleStorage)
      }
    }
  }
}

export function useStoredChoice<T extends string>(choice: StoredChoice<T>): T {
  return useSyncExternalStore(choice.subscribe, choice.get)
}
