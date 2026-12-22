import { useState } from 'react'

/**
 * Whether a confirmation is open. It belongs to the match it was opened in: when that one is over or
 * another one takes its place, it closes for good instead of coming back in the next match.
 */
export function useMatchConfirmation(
  matchId: string | null
): [isOpen: boolean, setIsOpen: (isOpen: boolean) => void] {
  const [openIn, setOpenIn] = useState<string | null>(null)
  if (openIn !== null && openIn !== matchId) setOpenIn(null)
  return [openIn !== null && openIn === matchId, isOpen => setOpenIn(isOpen ? matchId : null)]
}
