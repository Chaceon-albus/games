import { createRandomId } from './random-id'

/**
 * Settles which of several tabs with the same session may connect by itself. The server tells a tab
 * that another one has replaced it, but not a tab that is offline at that moment. On its return that
 * tab would take the session back from the one in use.
 *
 * Without access to the storage every tab counts as the owner.
 */
export class TabOwnership {
  readonly #key: string
  readonly #tabId = createRandomId()
  #isRecorded = false

  constructor(key: string) {
    this.#key = key
  }

  /** Takes the session over. Only for something the user has done in this tab. */
  claim(): void {
    try {
      localStorage.setItem(this.#key, this.#tabId)
      this.#isRecorded = true
    } catch {
      this.#isRecorded = false
    }
  }

  /**
   * Has to be asked before connecting without the user. False if another tab has claimed the session
   * since. When that tab has closed again, the session is free and goes to the first tab that asks.
   */
  keep(): boolean {
    if (!this.#isRecorded) return true
    const owner = this.#read()
    if (owner === null) this.claim()
    return owner === null || owner === this.#tabId
  }

  /** The tab is about to close. */
  release(): void {
    if (this.#read() !== this.#tabId) return
    try {
      localStorage.removeItem(this.#key)
    } catch {
      // The storage has just become unavailable, and with it the claim.
    }
  }

  #read(): string | null {
    try {
      return localStorage.getItem(this.#key)
    } catch {
      return null
    }
  }
}
