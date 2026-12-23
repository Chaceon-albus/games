import type { Move } from '@shared/gomoku/protocol'
import { cn } from '@/lib/utils'
import { BoardLines } from './board/board-lines'
import { Stones } from './board/stone'
import './board/wood.css'

// An opening around the centre
const STONES: Move[] = [
  { row: 7, col: 7, player: 'black' },
  { row: 6, col: 8, player: 'white' },
  { row: 8, col: 8, player: 'black' },
  { row: 6, col: 6, player: 'white' },
  { row: 8, col: 7, player: 'black' },
  { row: 6, col: 7, player: 'white' },
  { row: 6, col: 9, player: 'black' },
  { row: 8, col: 6, player: 'white' },
  { row: 7, col: 5, player: 'white' },
  { row: 5, col: 9, player: 'black' }
]

/** A few stones on a corner of the real board, in the colours of the current theme. */
export function GomokuCover({ className }: { className?: string }) {
  return (
    <svg
      viewBox="3 4 8.5 5.3"
      preserveAspectRatio="xMidYMid slice"
      role="img"
      aria-label="五子棋棋盘"
      className={cn('wood wood-corner', className)}
    >
      <BoardLines />
      <Stones stones={STONES} />
    </svg>
  )
}
