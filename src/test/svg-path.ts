export type Line = [from: string, to: string]

/** How many numbers follow each command that `linesOf` can read. */
const COUNTS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, Z: 0 }

/**
 * The lines of a path with absolute commands, each of them written out. Their ends are coordinates
 * as they are written in it, such as `12 21.5`.
 */
export function linesOf(d: string): Line[] {
  const lines: Line[] = []
  let [x, y, start] = ['', '', '']
  for (const [part, command, values] of d.matchAll(/([a-z])([^a-z]*)/gi)) {
    const numbers: string[] = values.match(/-?[\d.]+/g) ?? []
    if (numbers.length !== COUNTS[command]) throw new Error(`Cannot read ${part} in a path`)
    const from = `${x} ${y}`
    if (command === 'H') x = numbers[0]
    else if (command === 'V') y = numbers[0]
    else if (command === 'Z') [x, y] = start.split(' ')
    else [x, y] = numbers

    if (command === 'M') start = `${x} ${y}`
    else lines.push([from, `${x} ${y}`])
  }
  return lines
}

const numbersOf = ([from, to]: Line) => [...from.split(' '), ...to.split(' ')].map(Number)

/** The area of closed shapes that all go around the same way. */
export function areaOf(lines: Line[]): number {
  const twice = lines.map(numbersOf).reduce((sum, [x1, y1, x2, y2]) => sum + x1 * y2 - x2 * y1, 0)
  return Math.abs(twice) / 2
}

/** Tells how far a point is from the nearest of these lines. */
export function distanceFrom(lines: Line[]): (point: string) => number {
  const ends = lines.map(numbersOf)
  return point => {
    const [x, y] = point.split(' ').map(Number)
    const distances = ends.map(([x1, y1, x2, y2]) => {
      const [dx, dy] = [x2 - x1, y2 - y1]
      const share = ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)
      const nearest = Math.min(1, Math.max(0, share))
      return Math.hypot(x - x1 - nearest * dx, y - y1 - nearest * dy)
    })
    return Math.min(...distances)
  }
}
