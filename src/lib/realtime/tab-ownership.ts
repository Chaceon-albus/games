import { createRandomId } from './random-id'

export type Ownership =
  | 'kept' // no other tab has claimed the session since this one did
  | 'vacant' // free to be claimed, but a tab that has closed since may have used it in between
  | 'taken' // another tab has claimed it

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

  /** Takes the session over. Only while it is vacant, or for something the user does in this tab. */
  claim(): void {
    try {
      localStorage.setItem(this.#key, this.#tabId)
      // Storage that forgets at once must not look as if another tab came by at every check.
      this.#isRecorded = this.#read() !== null
    } catch {
      this.#isRecorded = false
    }
  }

  /** Has to be asked before anything that affects the session without taking it over. */
  check(): Ownership {
    if (!this.#isRecorded) return 'kept'
    const owner = this.#read()
    if (owner === null) return 'vacant'
    return owner === this.#tabId ? 'kept' : 'taken'
  }

  /** The tab is about to close, or cannot use the session any more. */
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
