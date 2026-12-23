import { useId, type CSSProperties } from 'react'
import type { PlacedStone } from './stone'
import { Glaze, SOFT } from './stone-shapes'

/** Light on the wood around the stones that have won, spreading from the last one. */
export function WinningLight({ stones }: { stones: PlacedStone[] }) {
  const id = useId()
  return (
    <g className="winning-light">
      {/* At full strength up to the edge of the stone */}
      <Glaze
        id={id}
        color="var(--board-light)"
        stops={SOFT.map(([offset, opacity]) => [0.4 + 0.6 * offset, opacity])}
      />
      {stones.map(({ row, col, distance }) => (
        <circle
          key={`${row} ${col}`}
          cx={col + 0.5}
          cy={row + 0.5}
          r={1.2}
          fill={`url(#${id})`}
          style={{ '--distance': distance } as CSSProperties}
        />
      ))}
    </g>
  )
}
