import type { StoneColor } from '@shared/gomoku/protocol'
import { useId, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import './stone.css'

/** The gradients that light the stones of one drawing. */
export interface StonePaint {
  defs: ReactNode
  fill: Record<StoneColor | 'shadow', string>
}

export function useStonePaint(): StonePaint {
  const id = useId()
  return {
    defs: (
      <defs>
        {(['black', 'white'] as const).map(color => (
          <radialGradient key={color} id={`${id}${color}`} cx="0.36" cy="0.3" r="0.8">
            <stop offset="0" stopColor={`var(--stone-${color}-lit)`} />
            <stop offset="1" stopColor={`var(--stone-${color})`} />
          </radialGradient>
        ))}
        <radialGradient id={`${id}shadow`}>
          <stop offset="0.8" stopColor="var(--stone-shadow)" />
          <stop offset="1" stopColor="var(--stone-shadow)" stopOpacity="0" />
        </radialGradient>
      </defs>
    ),
    fill: { black: `url(#${id}black)`, white: `url(#${id}white)`, shadow: `url(#${id}shadow)` }
  }
}

/** A stone on a drawing where one unit is one cell of the board. */
export function Stone({
  x,
  y,
  color,
  paint,
  className
}: {
  x: number
  y: number
  color: StoneColor
  paint: StonePaint
  className?: string
}) {
  return (
    <g className={className}>
      <circle cx={x + 0.02} cy={y + 0.05} r={0.5} fill={paint.fill.shadow} />
      <circle
        cx={x}
        cy={y}
        r={0.44}
        fill={paint.fill[color]}
        stroke={`var(--stone-${color}-rim)`}
        strokeWidth={0.02}
      />
    </g>
  )
}

/** A small stone beside text. Without a colour it marks a seat whose colour is still open. */
export function StoneDisc({ color, className }: { color: StoneColor | null; className?: string }) {
  return <span aria-hidden className={cn('stone-disc', className)} data-color={color ?? 'none'} />
}
