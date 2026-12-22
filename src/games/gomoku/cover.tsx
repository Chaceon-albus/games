import type { StoneColor } from '@shared/gomoku/protocol'
import { BoardLines } from './board/board-lines'
import { Stone, useStonePaint } from './board/stone'

// An opening around the centre, in the units of the board
const STONES: [col: number, row: number, color: StoneColor][] = [
  [7, 7, 'black'],
  [8, 6, 'white'],
  [8, 8, 'black'],
  [6, 6, 'white'],
  [7, 8, 'black'],
  [7, 6, 'white'],
  [9, 6, 'black'],
  [6, 8, 'white'],
  [5, 7, 'white'],
  [9, 5, 'black']
]

/** A few stones on a corner of the real board, in the colours of the current theme. */
export function GomokuCover({ className }: { className?: string }) {
  const paint = useStonePaint()
  return (
    <svg
      viewBox="3 4 8.5 5.3"
      preserveAspectRatio="xMidYMid slice"
      role="img"
      aria-label="五子棋棋盘"
      className={className}
    >
      {paint.defs}
      <rect width="15" height="15" fill="var(--board)" />
      <BoardLines />
      {STONES.map(([col, row, color]) => (
        <Stone key={`${row} ${col}`} x={col + 0.5} y={row + 0.5} color={color} paint={paint} />
      ))}
    </svg>
  )
}
