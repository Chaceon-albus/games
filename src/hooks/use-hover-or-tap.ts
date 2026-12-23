import { useEffect, useState, type PointerEvent } from 'react'

/**
 * Whether a mouse is on an element. With a finger or a pen, a tap counts for a while instead,
 * unless a mouse is there. The element takes the returned props.
 */
export function useHoverOrTap(tapMs: number) {
  // Every tap has a symbol of its own, so that each of them counts for just as long.
  const [cause, setCause] = useState<'mouse' | symbol | null>(null)

  useEffect(() => {
    if (typeof cause !== 'symbol') return
    const timer = setTimeout(() => setCause(latest => (latest === cause ? null : latest)), tapMs)
    return () => clearTimeout(timer)
  }, [cause, tapMs])

  const props = {
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType === 'mouse') setCause('mouse')
    },
    onPointerLeave: (event: PointerEvent) => {
      if (event.pointerType === 'mouse') setCause(null)
    },
    // Does not come after a finger that has scrolled the page. After a click, the mouse is there.
    onPointerUp: () => {
      const tap = Symbol('tap')
      setCause(latest => (latest === 'mouse' ? latest : tap))
    }
  }
  return [cause !== null, props] as const
}
