import { NICKNAME_MAX_WIDTH, ROOM_NAME_MAX_WIDTH } from './limits'

// Control characters, lone surrogates and the marks that reorder surrounding text. Whitespace
// controls such as a line break are left for the whitespace pass, so that they separate words
// instead of joining them.
const UNSAFE_CHARACTERS = /(?!\s)[\p{Cc}\p{Cs}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu
const WHITESPACE_RUNS = /\s+/gu
const VISIBLE_CHARACTER = /[^\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/u

function characterWidth(character: string): number {
  return character.codePointAt(0)! > 127 ? 2 : 1
}

/** Display units of a text: 1 for an ASCII code point, 2 for any other. */
export function displayWidth(text: string): number {
  let width = 0
  for (const character of text) width += characterWidth(character)
  return width
}

/**
 * Removes control and bidi-override characters, collapses whitespace and trims. Returns an empty
 * string when nothing visible remains, so a name made of zero-width characters counts as missing.
 */
export function cleanDisplayText(text: string): string {
  const cleaned = text.replace(UNSAFE_CHARACTERS, '').replace(WHITESPACE_RUNS, ' ').trim()
  return VISIBLE_CHARACTER.test(cleaned) ? cleaned : ''
}

/**
 * Cleans a nickname and cuts it to the maximum width. An empty result means the nickname is
 * invalid.
 */
export function normalizeNickname(nickname: string): string {
  let result = ''
  let width = 0
  for (const character of cleanDisplayText(nickname)) {
    width += characterWidth(character)
    if (width > NICKNAME_MAX_WIDTH) break
    result += character
  }
  return cleanDisplayText(result)
}

/**
 * A room name is valid when something is left after the clean-up and it fits. It is never
 * truncated.
 */
export function isValidRoomName(name: string): boolean {
  const cleaned = cleanDisplayText(name)
  return cleaned !== '' && displayWidth(cleaned) <= ROOM_NAME_MAX_WIDTH
}
