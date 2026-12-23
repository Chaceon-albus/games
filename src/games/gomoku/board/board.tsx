import type { Coord, Move, StoneColor } from '@shared/gomoku/protocol'
import { memo, type Ref } from 'react'
import { BoardCells } from './board-cells'
import { BoardPicture } from './board-picture'
import './board.css'
import './wood.css'

interface BoardProps {
  /** The grid of cells, for whoever has to hand the keyboard over to the board. */
  gridRef?: Ref<HTMLDivElement>
  board: (StoneColor | null)[][]
  moves: Move[]
  winningLine: Coord[]
  isRestored: boolean
  pendingMove: Move | null
  draft: Move | null
  playColor: StoneColor | null
  onChoose: (coord: Coord) => void
}

export const Board = memo(function Board({
  gridRef,
  board,
  moves,
  winningLine,
  isRestored,
  pendingMove,
  draft,
  playColor,
  onChoose
}: BoardProps) {
  return (
    <div className="board wood">
      <BoardPicture
        moves={moves}
        winningLine={winningLine}
        isRestored={isRestored}
        pendingMove={pendingMove}
        draft={draft}
      />
      <BoardCells
        gridRef={gridRef}
        board={board}
        lastMove={moves.at(-1) ?? null}
        winningLine={winningLine}
        pendingMove={pendingMove}
        draft={draft}
        playColor={playColor}
        onChoose={onChoose}
      />
    </div>
  )
})
