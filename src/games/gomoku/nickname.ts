import { NICKNAME_MAX_WIDTH } from '@shared/gomoku/limits'
import { cleanDisplayText, displayWidth } from '@shared/gomoku/text'

/** A generic name with a random number, so that one click is enough to start. */
export function randomNickname(): string {
  return `五子棋玩家#${Math.floor(100 + Math.random() * 900)}`
}

/** The server would cut a longer name short. Better to let its owner do that. */
export function fitsNickname(name: string): boolean {
  return displayWidth(cleanDisplayText(name)) <= NICKNAME_MAX_WIDTH
}
