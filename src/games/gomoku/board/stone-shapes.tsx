import type { Move } from '@shared/gomoku/protocol'
import { Fragment, memo, type SVGProps } from 'react'

const RADIUS = 0.46

type Stops = [offset: number, opacity: number][]

/** Light and shadow fade out along a curve. The ends of a straight ramp would show. */
export const SOFT: Stops = [
  [0, 1],
  [0.15, 0.93],
  [0.3, 0.76],
  [0.45, 0.53],
  [0.6, 0.31],
  [0.75, 0.135],
  [0.88, 0.035],
  [1, 0]
]

/** The growth lines of a shell are arcs around its hinge, this far from the centre of the stone. */
const HINGE = 1.5
const SHELL_LINES: [distanceFromEdge: number, strength: number][] = [
  [0.02, 0.6],
  [0.075, 1],
  [0.12, 0.5],
  [0.185, 0.9],
  [0.235, 0.55],
  [0.29, 1],
  [0.355, 0.7],
  [0.4, 0.45],
  [0.46, 1],
  [0.515, 0.6],
  [0.565, 0.85],
  [0.63, 1],
  [0.675, 0.5],
  [0.735, 0.9],
  [0.79, 0.65],
  [0.845, 1],
  [0.905, 0.6]
]
/** Written out line by line, because Safari does not repeat radial gradients. */
const SHELL: Stops = [
  [shellOffset(0), 0],
  ...SHELL_LINES.flatMap(([distance, strength], index): Stops => {
    const [next] = SHELL_LINES[index + 1] ?? [0.94]
    return [
      [shellOffset(distance), strength],
      [shellOffset((distance + next) / 2), 0]
    ]
  })
]
/** The directions the lines can take, in degrees. */
const SHELL_TURNS = [-68, -24, 21, 65]

function shellOffset(distanceFromEdge: number): number {
  return (HINGE - RADIUS + distanceFromEdge) / (HINGE + RADIUS)
}

/** Follows from the point alone. The lines of a white stone run unlike those of its neighbours. */
export function shapeOf({ row, col, player }: Move): string {
  return player === 'white' ? `white${(2 * row + col) % SHELL_TURNS.length}` : 'black'
}

/**
 * The shapes that the stones of one drawing refer to, so that each stone is a single element. They
 * are slate and clamshell, curved like a lens, in light from the upper left. One unit is one cell.
 */
export const StoneShapes = memo(function StoneShapes({ id }: { id: string }) {
  const paint = (name: string) => `url(#${id}${name})`
  const shadows = (
    <>
      <circle cx={0.05} cy={0.09} r={0.56} fill={paint('cast')} />
      <circle cx={0.01} cy={0.026} r={0.505} fill={paint('contact')} />
    </>
  )

  return (
    <defs>
      <Glaze
        id={`${id}cast`}
        color="var(--stone-shadow)"
        stops={SOFT.map(([offset, opacity]) => [0.55 + 0.45 * offset, opacity])}
      />
      <Glaze
        id={`${id}contact`}
        color="var(--stone-contact)"
        stops={[
          [0.84, 1],
          [0.91, 0.55],
          [0.96, 0.18],
          [1, 0]
        ]}
      />
      {(['black', 'white'] as const).map(color => (
        <Fragment key={color}>
          <radialGradient id={`${id}${color}-face`} cx={0.42} cy={0.39} r={0.635}>
            <stop offset={0} stopColor={`var(--stone-${color}-lit)`} />
            <stop offset={0.5} stopColor={`var(--stone-${color})`} />
            <stop offset={0.74} stopColor={towardsEdge(color, 16)} />
            <stop offset={0.88} stopColor={towardsEdge(color, 48)} />
            <stop offset={1} stopColor={`var(--stone-${color}-edge)`} />
          </radialGradient>
          <Glaze
            id={`${id}${color}-sheen`}
            cx={0}
            cy={0}
            r={1}
            gradientTransform="translate(0.35 0.285) rotate(-34) scale(0.36 0.21)"
            color={`var(--stone-${color}-sheen)`}
            stops={SOFT}
          />
        </Fragment>
      ))}
      <Glaze
        id={`${id}black-glow`}
        cx={0.44}
        cy={0.42}
        r={0.6}
        color="var(--stone-black-glow)"
        stops={[
          [0.85, 0],
          [0.94, 0.5],
          [1, 1]
        ]}
      />
      <Glaze
        id={`${id}white-grain`}
        gradientUnits="userSpaceOnUse"
        cx={0}
        cy={-HINGE}
        r={HINGE + RADIUS}
        color="var(--stone-white-grain)"
        stops={SHELL}
      />
      <Glaze
        id={`${id}white-rim`}
        cx={0.49}
        cy={0.485}
        r={0.52}
        color="var(--stone-white-rim)"
        stops={[
          [0.88, 0],
          [0.935, 0.14],
          [0.965, 0.34],
          [1, 1]
        ]}
      />

      <g id={`${id}black`}>
        {shadows}
        <circle r={RADIUS} fill={paint('black-face')} />
        <circle r={RADIUS} fill={paint('black-glow')} />
        <circle r={RADIUS} fill={paint('black-sheen')} />
      </g>
      {SHELL_TURNS.map((turn, index) => (
        <g key={turn} id={`${id}white${index}`}>
          {shadows}
          <circle r={RADIUS} fill={paint('white-face')} />
          <circle r={RADIUS} fill={paint('white-grain')} transform={`rotate(${turn})`} />
          <circle r={RADIUS} fill={paint('white-sheen')} />
          <circle r={RADIUS} fill={paint('white-rim')} />
        </g>
      ))}
    </defs>
  )
})

function towardsEdge(color: string, percent: number): string {
  return `color-mix(in oklab, var(--stone-${color}), var(--stone-${color}-edge) ${percent}%)`
}

/** A gradient of one colour that changes in strength only. */
export function Glaze({
  color,
  stops,
  ...gradient
}: SVGProps<SVGRadialGradientElement> & { color: string; stops: Stops }) {
  return (
    <radialGradient {...gradient}>
      {stops.map(([offset, opacity]) => (
        <stop key={offset} offset={offset} stopColor={color} stopOpacity={opacity} />
      ))}
    </radialGradient>
  )
}
