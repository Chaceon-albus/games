import { toast } from 'sonner'
import { useGomokuEvents } from './client/react'
import type { GomokuEvent } from './client/types'
import { errorMessage } from './errors'
import { playStoneSound } from './sound'

/** Sounds and brief notices for what the screen itself does not explain. */
export function useGameNotices(): void {
  useGomokuEvents(event => {
    // A player's own stone sounds as soon as it is placed, see useStonePlacement().
    if (event.type === 'stone_placed' && !event.bySelf) playStoneSound()

    const text = describeEvent(event)
    if (!text) return
    // This happens to players who have left the page open and walked away.
    if (event.type === 'room_lost' && event.code === 'ROOM_IDLE') showUntilSeen(text)
    else toast(text)
  })
}

/** Stays until the player does something, and from then on for as long as any other notice. */
function showUntilSeen(text: string): void {
  const id = toast(text, { duration: Infinity })
  const waiting = new AbortController()
  for (const type of ['pointerdown', 'keydown']) {
    window.addEventListener(
      type,
      () => {
        waiting.abort()
        toast(text, { id, duration: undefined })
      },
      { signal: waiting.signal }
    )
  }
}

function describeEvent(event: GomokuEvent): string | null {
  switch (event.type) {
    case 'match_voided':
      return '有玩家离开，本局作废'
    case 'retract_answered':
      return event.agreed ? '对方同意了悔棋' : '对方拒绝了悔棋'
    case 'seat_taken':
      // The colour is open in random mode and while a finished match is still on the board.
      if (event.color === null) return '您已入座，准备后即可开局'
      return `您已入座，执${event.color === 'black' ? '黑先手' : '白后手'}，准备后即可开局`
    case 'became_host':
      return '房主已离开，您成为了新房主'
    case 'room_lost':
      return event.code ? errorMessage(event.code) : '您已离开房间'
    case 'signed_out':
      return errorMessage('INVALID_SESSION')
    default:
      return null
  }
}
