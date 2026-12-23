import { BOARD_SIZE } from '@shared/gomoku/limits'
import type { Coord, StoneColor } from '@shared/gomoku/protocol'
import {
  memo,
  useId,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref
} from 'react'
import { coordName, isSameCoord, STONE_NAMES } from './coordinates'

const LAST = BOARD_SIZE - 1
const CENTRE: Coord = { row: LAST / 2, col: LAST / 2 }
const INDEXES = Array.from({ length: BOARD_SIZE }, (_, index) => index)

/** Takes the keyboard to where it last was on the board. */
export function focusCurrentCell(grid: HTMLElement | null): void {
  grid?.querySelector<HTMLElement>('[data-cell][tabindex="0"]')?.focus()
}

interface BoardCellsProps {
  gridRef?: Ref<HTMLDivElement>
  board: (StoneColor | null)[][]
  lastMove: Coord | null
  winningLine: Coord[]
  pendingMove: Coord | null
  draft: Coord | null
  /** The colour this player may place now. Null keeps the board readable but takes no moves. */
  playColor: StoneColor | null
  onChoose: (coord: Coord) => void
}

/** The transparent grid that takes pointer, keyboard and screen reader input. */
export function BoardCells({
  gridRef,
  board,
  lastMove,
  winningLine,
  pendingMove,
  draft,
  playColor,
  onChoose
}: BoardCellsProps) {
  // Only one cell is in the tab order, the arrow keys move from there.
  const [tabStop, setTabStop] = useState(CENTRE)
  const hintId = useId()

  const isPlayable = ({ row, col }: Coord) => playColor !== null && board[row][col] === null

  const labelOf = (coord: Coord) => {
    const stone = board[coord.row][coord.col]
    const parts = [coordName(coord), stone ? STONE_NAMES[stone] : '空']
    if (isSameCoord(lastMove, coord)) parts.push('最后一手')
    if (winningLine.some(winning => isSameCoord(winning, coord))) parts.push('五子连珠')
    if (isSameCoord(pendingMove, coord)) parts[1] = '正在落子'
    if (isSameCoord(draft, coord)) parts.push('已选中，再按一次落子')
    return parts.join('，')
  }

  const handleClick = (event: MouseEvent) => {
    const coord = coordOf(event.target)
    if (coord && isPlayable(coord)) onChoose(coord)
  }

  const handleFocus = (event: FocusEvent) => {
    const coord = coordOf(event.target)
    if (coord) setTabStop(coord)
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    // A key that is held down may have been meant for a button that is gone, with the focus here now.
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
    const from = coordOf(event.target)
    const to = from && destination(from, event)
    if (!to) return
    event.preventDefault()
    event.currentTarget.querySelector<HTMLElement>(`[data-cell="${to.row} ${to.col}"]`)?.focus()
  }

  return (
    <>
      <p id={hintId} className="sr-only">
        方向键移动，Home 和 End 跳到行首和行尾，回车或空格落子
      </p>
      <Aim isPlayable={isPlayable}>
        <div
          ref={gridRef}
          role="grid"
          aria-label="棋盘"
          aria-describedby={hintId}
          className="board-cells"
          onClick={handleClick}
          onFocus={handleFocus}
          onKeyDown={handleKeyDown}
        >
          {INDEXES.map(row => (
            <div key={row} role="row" className="contents">
              {INDEXES.map(col => (
                <Cell
                  key={col}
                  row={row}
                  col={col}
                  label={labelOf({ row, col })}
                  isPlayable={isPlayable({ row, col })}
                  isTabStop={tabStop.row === row && tabStop.col === col}
                />
              ))}
            </div>
          ))}
        </div>
      </Aim>
    </>
  )
}

interface AimProps {
  isPlayable: (coord: Coord) => boolean
  children: ReactNode
}

/**
 * Frames the point at the mouse and glides along with it. It keeps that point to itself, so that the
 * cells do not render when the mouse moves.
 */
function Aim({ isPlayable, children }: AimProps) {
  const [aim, setAim] = useState({ at: CENTRE, isInside: false, isGliding: false })

  const leave = () => setAim(last => (last.isInside ? { ...last, isInside: false } : last))

  const follow = (event: PointerEvent) => {
    // A finger hides the point that it touches, and it is gone as soon as it is lifted.
    const at = event.pointerType === 'touch' ? null : coordOf(event.target)
    if (!at) return leave()
    setAim(last => {
      if (last.isInside && isSameCoord(last.at, at)) return last
      return { at, isInside: true, isGliding: last.isInside }
    })
  }

  return (
    // The board can also scroll under a mouse that rests, and after a finger, the mouse can move on
    // without coming to another point.
    <div className="contents" onPointerOver={follow} onPointerMove={follow} onPointerLeave={leave}>
      <div
        aria-hidden
        className="board-aim"
        data-shown={(aim.isInside && isPlayable(aim.at)) || undefined}
        data-gliding={aim.isGliding || undefined}
        style={{ '--row': aim.at.row, '--col': aim.at.col } as CSSProperties}
      />
      {children}
    </div>
  )
}

const Cell = memo(function Cell({
  row,
  col,
  label,
  isPlayable,
  isTabStop
}: Coord & { label: string; isPlayable: boolean; isTabStop: boolean }) {
  return (
    <div role="gridcell" className="contents">
      <button
        type="button"
        className="board-cell"
        data-cell={`${row} ${col}`}
        aria-label={label}
        aria-disabled={!isPlayable}
        tabIndex={isTabStop ? 0 : -1}
      />
    </div>
  )
})

function coordOf(target: EventTarget): Coord | null {
  const cell = target instanceof HTMLElement ? target.dataset.cell : undefined
  if (!cell) return null
  const [row, col] = cell.split(' ').map(Number)
  return { row, col }
}

function destination({ row, col }: Coord, event: KeyboardEvent): Coord | null {
  const wholeBoard = event.ctrlKey || event.metaKey
  switch (event.key) {
    case 'ArrowUp':
      return { row: Math.max(row - 1, 0), col }
    case 'ArrowDown':
      return { row: Math.min(row + 1, LAST), col }
    case 'ArrowLeft':
      return { row, col: Math.max(col - 1, 0) }
    case 'ArrowRight':
      return { row, col: Math.min(col + 1, LAST) }
    case 'Home':
      return { row: wholeBoard ? 0 : row, col: 0 }
    case 'End':
      return { row: wholeBoard ? LAST : row, col: LAST }
    default:
      return null
  }
}
