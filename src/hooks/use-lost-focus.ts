import { useLayoutEffect, useRef, type FocusEvent } from 'react'

/**
 * Hands the keyboard on when the focused element goes away or gets disabled. Whatever holds such
 * elements takes the returned props. A focus that is anywhere else is left alone.
 */
export function useLostFocus(moveFocusOn: () => void) {
  const focusedRef = useRef<HTMLElement | null>(null)

  // Runs after every change, because React reports no blur for an element that it removes itself.
  useLayoutEffect(() => {
    const element = focusedRef.current
    if (!element || (element.isConnected && !element.matches(':disabled'))) return
    focusedRef.current = null
    // If only a child had changed when the element went, this runs later than that. By now the focus
    // can be somewhere else.
    const { activeElement } = document
    const isLost = !activeElement || activeElement === document.body || activeElement === element
    if (isLost) moveFocusOn()
  })

  return {
    onFocus: (event: FocusEvent<HTMLElement>) => {
      focusedRef.current = event.target
    },
    onBlur: (event: FocusEvent<HTMLElement>) => {
      // When the whole window loses the focus, the element keeps its place in the document.
      if (document.activeElement !== event.target) focusedRef.current = null
    }
  }
}
