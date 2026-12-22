import { BOARD_SIZE } from '@shared/gomoku/limits'
import type { Coord, Move, StoneColor } from '@shared/gomoku/protocol'
import { memo } from 'react'
import { BoardLines } from './board-lines'
import { isSameCoord } from './coordinates'
import { Stone, useStonePaint } from './stone'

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
  const paint = useStonePaint()
  const lastMove = pendingMove ?? moves.at(-1)
  const stones = pendingMove ? [...moves, pendingMove] : moves
  const isWinning = (move: Move) => winningLine.some(coord => isSameCoord(coord, move))

  return (
    <svg viewBox={`0 0 ${BOARD_SIZE} ${BOARD_SIZE}`} aria-hidden className="board-picture">
      {paint.defs}
      <BoardLines />
      {draft && <Guides at={draft} />}

      {stones.map(move => (
        <Stone
          key={`${move.row} ${move.col}`}
          x={move.col + 0.5}
          y={move.row + 0.5}
          color={move.player}
          paint={paint}
          className={stoneClass(move === pendingMove, winningLine.length > 0 && !isWinning(move))}
        />
      ))}
      {draft && (
        <Stone
          x={draft.col + 0.5}
          y={draft.row + 0.5}
          color={draft.player}
          paint={paint}
          className="board-draft"
        />
      )}

      {winningLine.length > 0 ? (
        <WinningLine coords={winningLine} color={colorAt(moves, winningLine[0])} />
      ) : (
        lastMove && <LastMoveMark move={lastMove} />
      )}
    </svg>
  )
})

function stoneClass(isPending: boolean, isFaded: boolean): string {
  if (isPending) return 'board-stone board-stone-pending'
  return isFaded ? 'board-stone board-stone-faded' : 'board-stone'
}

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
  const ordered = coords.toSorted((a, b) => a.row - b.row || a.col - b.col)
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
