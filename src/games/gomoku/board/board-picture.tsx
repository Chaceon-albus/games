import { BOARD_SIZE } from '@shared/gomoku/limits'
import type { Coord, Move } from '@shared/gomoku/protocol'
import { memo } from 'react'
import { BoardLines } from './board-lines'
import { COLUMN_NAMES, coordName, isSameCoord, ROW_NAMES } from './coordinates'
import { Stones, type PlacedStone } from './stone'
import { WinningLight } from './winning-light'

interface BoardPictureProps {
  moves: Move[]
  winningLine: Coord[]
  /** The match was over before this player came back, so its result is simply there. */
  isRestored: boolean
  /** Shown at once, before the server has confirmed it. */
  pendingMove: Move | null
  /** A chosen point that still has to be confirmed. */
  draft: Move | null
}

/** Everything visible on the board. The cells on top of it take the input. */
export const BoardPicture = memo(function BoardPicture({
  moves,
  winningLine,
  isRestored,
  pendingMove,
  draft
}: BoardPictureProps) {
  const lastMove = pendingMove ?? moves.at(-1)
  const isWon = winningLine.length > 0

  const stones = moves.map((move): PlacedStone => {
    if (!isWon) return move
    if (!winningLine.some(coord => isSameCoord(coord, move))) return { ...move, state: 'faded' }
    return { ...move, state: 'winning', distance: distanceBetween(move, winningLine[0]) }
  })
  if (pendingMove) stones.push({ ...pendingMove, state: 'pending' })
  if (draft) stones.push({ ...draft, state: 'draft' })

  return (
    <svg
      viewBox={`0 0 ${BOARD_SIZE} ${BOARD_SIZE}`}
      aria-hidden
      className="board-picture"
      data-restored={isRestored || undefined}
    >
      {isWon && <WinningLight stones={stones.filter(stone => stone.state === 'winning')} />}
      <BoardLines />
      <Coordinates />
      {draft && <Guides at={draft} />}
      <Stones stones={stones} />
      {/* A new one for every move, which appears together with its stone */}
      {lastMove && <LastMoveMark key={coordName(lastMove)} move={lastMove} />}
    </svg>
  )
})

/** Counts the steps along a row, a column or a diagonal. */
function distanceBetween(a: Coord, b: Coord): number {
  return Math.max(Math.abs(a.row - b.row), Math.abs(a.col - b.col))
}

/** Printed on the wood for the eye only. The cells carry their names for screen readers. */
const Coordinates = memo(function Coordinates() {
  return (
    <g className="board-coordinates">
      <g className="board-rows">
        {ROW_NAMES.map((name, row) => (
          <text key={name} y={row + 0.5}>
            {name}
          </text>
        ))}
      </g>
      <g className="board-columns">
        {COLUMN_NAMES.map((name, col) => (
          <text key={name} x={col + 0.5}>
            {name}
          </text>
        ))}
      </g>
    </g>
  )
})

/** Leads the eye from the edges to a point that a finger is covering. */
function Guides({ at }: { at: Coord }) {
  return (
    <path
      className="board-guides"
      d={`M0 ${at.row + 0.5}H${BOARD_SIZE}M${at.col + 0.5} 0V${BOARD_SIZE}`}
    />
  )
}

function LastMoveMark({ move }: { move: Move }) {
  return (
    <circle
      className="last-move"
      cx={move.col + 0.5}
      cy={move.row + 0.5}
      r={0.115}
      fill={`var(--mark-on-${move.player})`}
    />
  )
}
