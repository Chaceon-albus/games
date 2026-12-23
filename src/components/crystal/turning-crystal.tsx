import { useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import { useMediaQuery } from '@/hooks/use-media-query'
import { cn } from '@/lib/utils'
import { CRYSTAL_LINES, CRYSTAL_OUTLINE } from '../crystal-mark'
import { Drawing } from './drawing'
import { Inspection } from './inspection'
import './crystal.css'

interface TurningCrystalProps {
  isTurning: boolean
  className?: string
}

/**
 * The crystal of the favicon in its own colours. While it turns, one sees it from all sides. After
 * that it comes home and is a plain drawing again.
 */
export function TurningCrystal({ isTurning, className }: TurningCrystalProps) {
  const id = useId()
  const isStill = useMediaQuery('(prefers-reduced-motion: reduce)')
  const turns = isTurning && !isStill
  // It goes on moving until it is home.
  const [isMoving, setIsMoving] = useState(false)
  if (turns && !isMoving) setIsMoving(true)

  const paint = `url(#${id})`
  return (
    <svg
      viewBox="0 0 24 24"
      fill={paint}
      stroke={paint}
      aria-hidden
      className={cn('crystal', className)}
    >
      <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={2} y1={5} x2={22} y2={21.5}>
        <stop offset={0} stopColor="var(--crystal-from)" />
        <stop offset={1} stopColor="var(--crystal-to)" />
      </linearGradient>
      <g display={isMoving ? 'none' : undefined}>
        <path className="crystal-facet" d={CRYSTAL_OUTLINE} />
        <path className="crystal-lines" d={CRYSTAL_LINES} />
        <path className="crystal-outline" d={CRYSTAL_OUTLINE} />
      </g>
      {isMoving && <MovingPicture isTurning={turns} onHome={() => setIsMoving(false)} />}
    </svg>
  )
}

/** Begins and ends with a picture that looks like the resting crystal. */
function MovingPicture({ isTurning, onHome }: { isTurning: boolean; onHome: () => void }) {
  const groupRef = useRef<SVGGElement>(null)

  const show = useEffectEvent((inspection: Inspection, drawing: Drawing, seconds: number) => {
    const picture = inspection.next(seconds, isTurning)
    if (picture) drawing.draw(picture)
    else onHome()
  })

  useLayoutEffect(() => {
    const group = groupRef.current!
    const inspection = new Inspection()
    const drawing = new Drawing(group)
    let last = performance.now()
    // Goes on when the crystal is home. Until React has removed this, it can be told to turn again.
    const tick = (now: number) => {
      // After a pause of the page, it goes on from where it was.
      const seconds = Math.min(0.05, Math.max(0, now - last) / 1000)
      last = now
      show(inspection, drawing, seconds)
      frame = requestAnimationFrame(tick)
    }
    show(inspection, drawing, 0)
    let frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      group.replaceChildren()
    }
  }, [])

  return <g ref={groupRef} />
}
