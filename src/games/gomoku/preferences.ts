import { useMediaQuery } from '@/hooks/use-media-query'
import { createStoredChoice, useStoredChoice } from '@/lib/stored-choice'

const confirmChoice = createStoredChoice(
  'gomoku.confirm-move',
  ['auto', 'on', 'off'] as const,
  'auto'
)
const soundChoice = createStoredChoice('gomoku.sound', ['on', 'off'] as const, 'on')

/**
 * Whether a stone needs a second tap. Cells on a phone are about 24 px, and undoing a slip needs the
 * opponent's consent, so this is on for touch screens until the player decides otherwise.
 */
export function useConfirmMoves(): [boolean, (enabled: boolean) => void] {
  const choice = useStoredChoice(confirmChoice)
  const isTouch = useMediaQuery('(pointer: coarse)')
  const isEnabled = choice === 'auto' ? isTouch : choice === 'on'
  return [isEnabled, enabled => confirmChoice.set(enabled ? 'on' : 'off')]
}

export function useSoundPreference(): [boolean, (enabled: boolean) => void] {
  const choice = useStoredChoice(soundChoice)
  return [choice === 'on', enabled => soundChoice.set(enabled ? 'on' : 'off')]
}

export function isSoundEnabled(): boolean {
  return soundChoice.get() === 'on'
}
