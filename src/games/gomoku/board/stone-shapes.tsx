import type { StoneColor } from '@shared/gomoku/protocol'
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

/**
 * How the light is reflected. There is little that is brighter than a white stone, so on white the
 * reflection is smaller and has an outline. Otherwise the stone would look dull.
 */
const SHEEN: Record<StoneColor, { size: string; stops: Stops }> = {
  black: { size: '0.36 0.21', stops: SOFT },
  white: {
    size: '0.3 0.17',
    stops: [
      [0, 1],
      [0.3, 0.97],
      [0.45, 0.88],
      [0.6, 0.67],
      [0.74, 0.37],
      [0.86, 0.13],
      [0.94, 0.03],
      [1, 0]
    ]
  }
}

/**
 * The shapes that the stones of one drawing refer to by their colour, so that each stone is a
 * single element. They are polished and curved like a lens, in light from the upper left. One unit
 * is one cell.
 */
export const StoneShapes = memo(function StoneShapes({ id }: { id: string }) {
  const paint = (name: string) => `url(#${id}${name})`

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
            id={`${id}${color}-glow`}
            cx={0.44}
            cy={0.42}
            r={0.6}
            color={`var(--stone-${color}-glow)`}
            stops={[
              [0.85, 0],
              [0.94, 0.5],
              [1, 1]
            ]}
          />
          <Glaze
            id={`${id}${color}-sheen`}
            cx={0}
            cy={0}
            r={1}
            gradientTransform={`translate(0.35 0.285) rotate(-34) scale(${SHEEN[color].size})`}
            color={`var(--stone-${color}-sheen)`}
            stops={SHEEN[color].stops}
          />
          <g id={`${id}${color}`}>
            <circle cx={0.05} cy={0.09} r={0.56} fill={paint('cast')} />
            <circle cx={0.01} cy={0.026} r={0.505} fill={paint('contact')} />
            <circle r={RADIUS} fill={paint(`${color}-face`)} />
            <circle r={RADIUS} fill={paint(`${color}-glow`)} />
            <circle r={RADIUS} fill={paint(`${color}-sheen`)} />
          </g>
        </Fragment>
      ))}
    </defs>
  )
})

function towardsEdge(color: StoneColor, percent: number): string {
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
