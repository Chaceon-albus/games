import { BOARD_SIZE } from '@shared/gomoku/limits'
import { memo, useId } from 'react'
import './board-lines.css'

const LAST = BOARD_SIZE - 0.5
const LINES = Array.from({ length: BOARD_SIZE }, (_, index) => index + 0.5)
  .map(at => `M0.5 ${at}H${LAST}M${at} 0.5V${LAST}`)
  .join('')
const BORDER = `M0.5 0.5H${LAST}V${LAST}H0.5Z`
const STAR_POINTS = [
  [3.5, 3.5],
  [11.5, 3.5],
  [7.5, 7.5],
  [3.5, 11.5],
  [11.5, 11.5]
]

/** The grid and its star points, drawn at one unit per cell. */
export const BoardLines = memo(function BoardLines() {
  const id = useId()
  return (
    <g fill="none" stroke="var(--board-line)">
      <path className="board-line" d={LINES} />
      {/* Makes the outer lines bolder on the outside only. */}
      <clipPath id={id}>
        <path d={`M0 0H${BOARD_SIZE}V${BOARD_SIZE}H0Z${BORDER}`} clipRule="evenodd" />
      </clipPath>
      <path className="board-line board-frame" d={BORDER} clipPath={`url(#${id})`} />
      <g fill="var(--board-line)" stroke="none">
        {STAR_POINTS.map(([x, y]) => (
          <circle key={`${x} ${y}`} cx={x} cy={y} r={0.095} />
        ))}
      </g>
    </g>
  )
})
