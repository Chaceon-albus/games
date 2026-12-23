import { useLayoutEffect, useRef, type FocusEvent, type RefObject } from 'react'
import { focusCurrentCell } from '../board/board-cells'
import { useGomokuClient } from '../client/react'

/**
 * Keeps the keyboard in the game when the stage changes and the focused button goes with it. During a
 * match the focus moves to the board, otherwise to the action that comes first now. Whatever holds
 * such buttons takes the focusProps. A focus that is anywhere else is left alone.
 */
export function useActionFocus(gridRef: RefObject<HTMLElement | null>) {
  const client = useGomokuClient()
  const rowRef = useRef<HTMLDivElement>(null)
  const focusedRef = useRef<HTMLElement | null>(null)

  // Also called by a dialog that has already closed, so it asks for the present state.
  const moveFocusOn = () => {
    const isPlaying = client.getState().room?.status === 'playing'
    const button = isPlaying ? null : rowRef.current?.querySelector('button')
    if (button) button.focus()
    else focusCurrentCell(gridRef.current)
  }

  // Runs after every change, because React reports no blur for an element that it removes itself.
  useLayoutEffect(() => {
    if (!focusedRef.current || focusedRef.current.isConnected) return
    focusedRef.current = null
    moveFocusOn()
  })

  const focusProps = {
    onFocus: (event: FocusEvent<HTMLElement>) => {
      focusedRef.current = event.target
    },
    onBlur: (event: FocusEvent<HTMLElement>) => {
      // When the whole window loses the focus, the element keeps its place in the document.
      if (document.activeElement !== event.target) focusedRef.current = null
    }
  }
  return { rowRef, focusProps, moveFocusOn }
}

export type ActionFocus = ReturnType<typeof useActionFocus>
