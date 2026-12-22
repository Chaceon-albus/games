import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, vi } from 'vitest'
import { matchMedia, setMedia } from './media'

// What jsdom leaves out because it has no layout, and Radix relies on
vi.stubGlobal('matchMedia', matchMedia)
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
)
Element.prototype.scrollIntoView = () => {}
Element.prototype.hasPointerCapture = () => false

afterEach(() => {
  // Testing Library only cleans up by itself when the test globals are enabled.
  cleanup()
  setMedia()
  localStorage.clear()
})
