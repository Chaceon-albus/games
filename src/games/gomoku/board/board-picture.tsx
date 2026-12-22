import { BOARD_SIZE } from '@shared/gomoku/limits'
import type { Coord, Move, StoneColor } from '@shared/gomoku/protocol'
import { memo } from 'react'
import { BoardLines } from './board-lines'
import { compareCoords, isSameCoord } from './coordinates'
import { Stones, type PlacedStone } from './stone'

interface BoardPictureProps {
  moves: Move[]
  winningLine: Coord[]
  /** Shown at once, before the server has confirmed it. */
  pendingMove: Move | null
  /** A chosen point that still has to be confirmed. */
  draft: Move | null
}

/** Everything visible on the board. The cells on top of it take the input. */
export const BoardPicture = memo(function BoardPicture({
  moves,
  winningLine,
  pendingMove,
  draft
}: BoardPictureProps) {
  const lastMove = pendingMove ?? moves.at(-1)
  const isFaded = (move: Move) =>
    winningLine.length > 0 && !winningLine.some(coord => isSameCoord(coord, move))

  const stones = moves.map((move): PlacedStone =>
    isFaded(move) ? { ...move, state: 'faded' } : move
  )
  if (pendingMove) stones.push({ ...pendingMove, state: 'pending' })
  if (draft) stones.push({ ...draft, state: 'draft' })

  return (
    <svg viewBox={`0 0 ${BOARD_SIZE} ${BOARD_SIZE}`} aria-hidden className="board-picture">
      <BoardLines />
      {draft && <Guides at={draft} />}
      <Stones stones={stones} />
      {winningLine.length > 0 ? (
        <WinningLine coords={winningLine} color={colorAt(moves, winningLine[0])} />
      ) : (
        lastMove && <LastMoveMark move={lastMove} />
      )}
    </svg>
  )
})

function colorAt(moves: Move[], coord: Coord): StoneColor {
  return moves.find(move => isSameCoord(move, coord))?.player ?? 'black'
}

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
      cx={move.col + 0.5}
      cy={move.row + 0.5}
      r={0.115}
      fill={`var(--mark-on-${move.player})`}
    />
  )
}

function WinningLine({ coords, color }: { coords: Coord[]; color: StoneColor }) {
  // The server lists the line outwards from the last stone, so its ends are not first and last.
  const ordered = coords.toSorted(compareCoords)
  const [from, to] = [ordered[0], ordered[ordered.length - 1]]
  return (
    <line
      x1={from.col + 0.5}
      y1={from.row + 0.5}
      x2={to.col + 0.5}
      y2={to.row + 0.5}
      stroke={`var(--win-on-${color})`}
      strokeWidth={0.09}
      strokeLinecap="round"
    />
  )
}
