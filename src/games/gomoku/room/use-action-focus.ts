import { useRef, type RefObject } from 'react'
import { useLostFocus } from '@/hooks/use-lost-focus'
import { focusCurrentCell } from '../board/board-cells'
import { useGomokuClient } from '../client/react'

/**
 * Keeps the keyboard in the game when the stage changes and the focused button goes with it. During a
 * match the focus moves to the board, otherwise to the action that comes first now. Whatever holds
 * such buttons takes the focusProps.
 */
export function useActionFocus(gridRef: RefObject<HTMLElement | null>) {
  const client = useGomokuClient()
  const rowRef = useRef<HTMLDivElement>(null)

  // Also called by a dialog that has already closed, so it asks for the present state.
  const moveFocusOn = () => {
    const isPlaying = client.getState().room?.status === 'playing'
    const button = isPlaying ? null : rowRef.current?.querySelector('button')
    if (button) button.focus()
    else focusCurrentCell(gridRef.current)
  }

  return { rowRef, focusProps: useLostFocus(moveFocusOn), moveFocusOn }
}

export type ActionFocus = ReturnType<typeof useActionFocus>
