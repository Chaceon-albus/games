import type { Move, StoneColor } from '@shared/gomoku/protocol'
import { Fragment, useId, type CSSProperties } from 'react'
import { cn } from '@/lib/utils'
import { compareCoords } from './coordinates'
import { shapeOf, StoneShapes } from './stone-shapes'
import './stone.css'

export interface PlacedStone extends Move {
  /** Chosen, sent to the server, within the winning line or outside it. Others simply lie there. */
  state?: 'draft' | 'pending' | 'winning' | 'faded'
  /** Steps between a winning stone and the last one */
  distance?: number
}

/** Stones on a drawing where one unit is one cell of the board. */
export function Stones({ stones }: { stones: PlacedStone[] }) {
  const id = useId()
  return (
    <>
      <StoneShapes id={id} />
      {/* Shadows only fall to the right and down, where the next stones in reading order cover them. */}
      {stones.toSorted(compareCoords).map(stone => {
        const [x, y] = [stone.col + 0.5, stone.row + 0.5]
        return (
          <Fragment key={`${x} ${y}`}>
            {/* Neither the grid nor those shadows show through. A larger disc would show as a rim. */}
            {stone.state === 'faded' && <circle cx={x} cy={y} r={0.455} fill="var(--board)" />}
            <use
              href={`#${id}${shapeOf(stone)}`}
              x={x}
              y={y}
              className="stone"
              data-state={stone.state}
              style={
                {
                  '--distance': stone.distance,
                  // In Safari, the box of a <use> leaves out x and y, so CSS cannot find its centre.
                  transformOrigin: `${x}px ${y}px`
                } as CSSProperties
              }
            />
          </Fragment>
        )
      })}
    </>
  )
}

/** A small stone beside text, as large as its class says. Without a colour it marks a free seat. */
export function StoneDisc({ color, className }: { color: StoneColor | null; className?: string }) {
  return <span aria-hidden className={cn('stone-disc', className)} data-color={color ?? 'none'} />
}
