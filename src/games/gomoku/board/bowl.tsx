import type { StoneColor } from '@shared/gomoku/protocol'
import { useId } from 'react'
import { cn } from '@/lib/utils'
import { Glaze, shapeOf, StoneShapes } from './stone-shapes'

/** A pile of stones seen from above, the lower ones first. */
const PILE: [x: number, y: number][] = [
  [-0.62, -0.72],
  [0.3, -0.92],
  [0.92, -0.3],
  [-0.98, 0.12],
  [0.82, 0.58],
  [-0.52, 0.86],
  [0.24, 0.98],
  [-0.2, -0.28],
  [0.44, 0.12],
  [-0.3, 0.42]
]
/** The stones of the pile are a little larger than the cells they would lie on. */
const STONE_SCALE = 1.12
const OPENING = 1.42

/**
 * The bowl that a player takes the stones from, which stands for the player. The lid stays on while
 * the colour is open. Words beside it have to say the same.
 */
export function StoneBowl({ color, className }: { color: StoneColor | null; className?: string }) {
  // Apart from the ids of the stones in it
  const id = `${useId()}bowl-`
  const paint = (name: string) => `url(#${id}${name})`

  return (
    <svg
      viewBox="-2 -2 4 4"
      aria-hidden
      className={cn('block shrink-0 overflow-visible', className)}
    >
      <defs>
        <Glaze
          id={`${id}shadow`}
          color="var(--stone-shadow)"
          stops={[
            [0.72, 1],
            [0.86, 0.4],
            [1, 0]
          ]}
        />
        <TurnedWood id={`${id}outside`} from="var(--bowl-lit)" to="var(--bowl-dark)" />
        <TurnedWood id={`${id}inside`} from="var(--bowl-dark)" to="var(--bowl-lit)" />
        <Glaze
          id={`${id}depth`}
          cx={0.56}
          cy={0.58}
          r={0.56}
          color="var(--bowl-inside)"
          stops={[
            [0.62, 0],
            [0.84, 0.32],
            [1, 0.85]
          ]}
        />
        <clipPath id={`${id}opening`}>
          <circle r={OPENING} />
        </clipPath>
      </defs>

      <circle cx={0.07} cy={0.12} r={1.86} fill={paint('shadow')} />
      <circle r={1.72} fill={paint('outside')} />
      {color ? (
        <>
          <circle r={OPENING} fill="var(--bowl-inside)" />
          <g clipPath={paint('opening')}>
            <Pile color={color} />
          </g>
          <circle r={OPENING} fill={paint('depth')} />
          <circle r={1.46} fill="none" stroke={paint('inside')} strokeWidth={0.09} />
        </>
      ) : (
        <g stroke="var(--bowl-dark)" strokeWidth={0.03}>
          <circle r={1.3} fill="none" opacity={0.7} />
          <circle r={0.86} fill="none" opacity={0.5} />
          <circle r={0.34} fill={paint('outside')} />
        </g>
      )}
    </svg>
  )
}

/** The two bowls of a game side by side, the emblem of Gomoku. */
export function Bowls({ className }: { className?: string }) {
  return (
    <span className={cn('flex gap-2', className)}>
      <StoneBowl color="black" />
      <StoneBowl color="white" />
    </span>
  )
}

function Pile({ color }: { color: StoneColor }) {
  const id = useId()
  return (
    <>
      <StoneShapes id={id} />
      {PILE.map(([x, y], index) => (
        <use
          key={index}
          href={`#${id}${shapeOf({ row: 0, col: index, player: color })}`}
          transform={`translate(${x} ${y}) scale(${STONE_SCALE})`}
        />
      ))}
    </>
  )
}

/** Lit from the upper left, an edge that faces outwards is bright where an inner one is dark. */
function TurnedWood({ id, from, to }: { id: string; from: string; to: string }) {
  return (
    <linearGradient id={id} x1={0.15} y1={0.1} x2={0.85} y2={0.9}>
      <stop offset={0} stopColor={from} />
      <stop offset={0.5} stopColor="var(--bowl)" />
      <stop offset={1} stopColor={to} />
    </linearGradient>
  )
}
