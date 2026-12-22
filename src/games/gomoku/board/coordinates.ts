import { BOARD_SIZE } from '@shared/gomoku/limits'
import type { Coord, StoneColor } from '@shared/gomoku/protocol'

/** Columns A to O from the left. */
export const COLUMN_NAMES = Array.from({ length: BOARD_SIZE }, (_, col) =>
  String.fromCharCode(65 + col)
)

/** Rows 15 to 1 from the top. */
export const ROW_NAMES = Array.from({ length: BOARD_SIZE }, (_, row) => String(BOARD_SIZE - row))

export const STONE_NAMES: Record<StoneColor, string> = { black: '黑子', white: '白子' }

/** The name players use for a point, such as H8 for the centre. */
export function coordName({ row, col }: Coord): string {
  return `${COLUMN_NAMES[col]}${ROW_NAMES[row]}`
}

/** Sorts points into reading order, row by row from the top left. */
export function compareCoords(a: Coord, b: Coord): number {
  return a.row - b.row || a.col - b.col
}

export function isSameCoord(a: Coord | null, b: Coord | null): boolean {
  return a !== null && b !== null && a.row === b.row && a.col === b.col
}
