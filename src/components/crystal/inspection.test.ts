import { describe, expect, it } from 'vitest'
import { areaOf, distanceFrom, linesOf, type Line } from '@/test/svg-path'
import { CRYSTAL_LINES, CRYSTAL_OUTLINE } from '../crystal-mark'
import { AXIS, FACETS, MIDDLE, type Facet } from './cut'
import { Drawing, type Picture } from './drawing'
import { Inspection, ROUND } from './inspection'

const FRAME = 1 / 60
const OUTLINE = linesOf(CRYSTAL_OUTLINE)
const MARK = [...OUTLINE, ...linesOf(CRYSTAL_LINES)]

function start() {
  const group = document.createElementNS('http://www.w3.org/2000/svg', 'g')
  const drawing = new Drawing(group)
  const inspection = new Inspection()
  let last: Picture | null = null

  /** Returns whether the crystal still moves. */
  const next = (isActive: boolean, seconds = FRAME) => {
    const picture = inspection.next(seconds, isActive)
    last = picture ?? last
    return picture !== null
  }
  const paths = (kind: string) =>
    Array.from(group.querySelectorAll<SVGPathElement>(`.crystal-${kind}`))
  return {
    next,
    turnFor: (seconds: number) => {
      for (let time = 0; time < seconds - FRAME / 2; time += FRAME) next(true)
    },
    /** Draws every picture, as the coloured light comes and goes from one to the next. */
    watchFor: (seconds: number, isActive = true, look = () => {}) => {
      for (let time = 0; time < seconds - FRAME / 2; time += FRAME) {
        next(isActive)
        drawing.draw(last!)
        look()
      }
    },
    /** How it stood in the last picture */
    pose: () => last!.pose,
    /** Draws the last picture and returns its lines of these kinds. */
    draw: (...kinds: string[]) => {
      drawing.draw(last!)
      return kinds.flatMap(paths).flatMap(path => linesOf(path.getAttribute('d')!))
    },
    /** The shapes of a kind that one saw glow at least this much */
    shown: (kind: string, glow = 0) =>
      paths(kind).flatMap((path, index) => {
        const valueOf = (name: string) => parseFloat(path.style.getPropertyValue(name))
        if (path.style.display === 'none' || !(valueOf('--glow') >= glow)) return []
        const lines = linesOf(path.getAttribute('d')!)
        return areaOf(lines) > 0.1 ? [{ index, lines, hue: valueOf('--hue') }] : []
      })
  }
}

const facetsOf = (...kinds: Facet['kind'][]) =>
  FACETS.flatMap(({ kind }, index) => (kinds.includes(kind) ? [index] : []))

/** Where the corner of a shape is that is farthest from the middle, in degrees around it */
function directionOf(lines: Line[]): number {
  const corners = lines.map(([corner]) => corner.split(' ').map(Number))
  const spokes = corners.map(([x, y]) => [x - AXIS, y - MIDDLE])
  const [x, y] = spokes.reduce((a, b) => (Math.hypot(...a) > Math.hypot(...b) ? a : b))
  return (Math.atan2(y, x) * 180) / Math.PI
}

/** The steps between numbers, from the smallest to the largest */
function stepsOf(numbers: number[]): number[] {
  const sorted = numbers.toSorted((a, b) => a - b)
  return sorted.slice(1).map((number, index) => number - sorted[index])
}

/** How far the first lines are from the others, at most */
function farthest(lines: Line[], others: Line[]): number {
  const points = lines.flatMap(ends => {
    const [[x1, y1], [x2, y2]] = ends.map(end => end.split(' ').map(Number))
    return [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1].map(
      share => `${x1 + (x2 - x1) * share} ${y1 + (y2 - y1) * share}`
    )
  })
  return Math.max(...points.map(distanceFrom(others)))
}

function expectMark({ draw }: ReturnType<typeof start>, within: number): void {
  const outline = draw('outline')
  expect(farthest(outline, OUTLINE)).toBeLessThan(within)
  expect(farthest(OUTLINE, outline)).toBeLessThan(within)
  // Its near side has every line of the mark, and its far side shows none beside them.
  const near = [...outline, ...draw('lines')]
  expect(farthest(MARK, near)).toBeLessThan(within)
  expect(farthest([...near, ...draw('behind')], MARK)).toBeLessThan(within)
}

describe('Inspection', () => {
  it('begins with the mark', () => {
    const crystal = start()
    crystal.next(true, 0)
    expectMark(crystal, 1e-5)
  })

  it('only turns around its axis at first', () => {
    const crystal = start()
    let yaw = 0
    for (let time = 0; time < 1; time += FRAME) {
      crystal.next(true)
      const pose = crystal.pose()
      expect(pose.yaw).toBeGreaterThan(yaw)
      expect(Math.abs(pose.tilt)).toBeLessThan(0.1)
      expect(Math.abs(pose.pitch)).toBeLessThan(2)
      yaw = pose.yaw
    }
    expect(yaw).toBeGreaterThan(45)
  })

  it('looks straight at the table in the middle of a round, and ends it as it began', () => {
    const crystal = start()
    crystal.turnFor(5)
    const before = crystal.pose()
    let highest = 0
    for (let frame = 0; frame < ROUND * 60; frame++) {
      crystal.next(true)
      highest = Math.max(highest, crystal.pose().pitch)
    }
    const after = crystal.pose()
    expect(highest).toBeCloseTo(90, 1)
    expect(after.pitch).toBeCloseTo(before.pitch, 3)
    expect(after.tilt).toBeCloseTo(before.tilt, 3)
    // The shape of the crystal repeats every 45 degrees.
    const steps = (after.yaw - before.yaw) / 45
    expect(steps).toBeCloseTo(Math.round(steps), 3)
  })

  it('splits the light into its colours while it leans over', () => {
    const crystal = start()
    const hues = new Map<number, number>()
    crystal.watchFor(0.36 * ROUND, true, () => {
      for (const { index, hue } of crystal.shown('fire', 0.4)) hues.set(index, hue)
    })
    expect(crystal.pose().pitch).toBeLessThan(60)
    // From rose to violet, and not only in the stars, which have light of their own later
    const others = facetsOf('kite', 'main', 'upper', 'lower').flatMap(
      index => hues.get(index) ?? []
    )
    expect(others.length).toBeGreaterThan(8)
    expect(Math.min(...others)).toBeLessThan(40)
    expect(Math.max(...others)).toBeGreaterThan(270)
  })

  it('shows eight arrows and eight coloured stars from above', () => {
    const crystal = start()
    // To the middle of the first round
    crystal.watchFor(0.56 * ROUND)
    expect(crystal.pose().pitch).toBeCloseTo(90, 1)

    // Evenly all around
    const arrows = crystal.shown('arrow', 0.9)
    expect(arrows).toHaveLength(8)
    const turns = stepsOf(arrows.map(({ lines }) => directionOf(lines)))
    for (const degrees of turns) expect(degrees).toBeCloseTo(45, 1)

    // Each in a colour of its own
    const stars = crystal.shown('fire', 0.4)
    expect(stars.map(({ index }) => index)).toEqual(facetsOf('star'))
    for (const step of stepsOf(stars.map(({ hue }) => hue))) expect(step).toBeGreaterThan(10)

    // The crown is in front, and the edges of the pavilion show through it.
    const facets = crystal.shown('facet').map(({ index }) => index)
    expect(facets).toEqual(facetsOf('table', 'star', 'kite', 'upper'))
    expect(crystal.draw('behind')).toHaveLength(32)
  })

  it('puts out the stars before it rises on its way home', () => {
    const crystal = start()
    crystal.watchFor(0.56 * ROUND)
    crystal.watchFor(0.5, false)
    expect(crystal.pose().pitch).toBeGreaterThan(80)
    expect(crystal.shown('fire', 0.2)).toEqual([])
  })

  it('comes home to the mark from any moment', () => {
    for (let stay = FRAME; stay < 2 * ROUND; stay += 0.37) {
      const crystal = start()
      crystal.turnFor(stay)
      let time = 0
      while (time < 5 && crystal.next(false)) time += FRAME
      expect(time).toBeLessThan(5)
      expect(crystal.next(false)).toBe(false)
      expectMark(crystal, 0.01)
    }
  })

  it('never jumps or leaves its place, whenever the mouse comes and goes', () => {
    let seed = 11
    const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647
    const crystal = start()
    let before = OUTLINE
    let farthestMove = 0
    for (let visit = 0; visit < 60; visit++) {
      const isActive = visit % 2 === 0
      const seconds = (isActive ? 4 : 2) * random()
      for (let time = 0; time < seconds && crystal.next(isActive); time += FRAME) {
        const outline = crystal.draw('outline')
        const corners = outline.map(([corner]) => corner)
        farthestMove = Math.max(farthestMove, ...corners.map(distanceFrom(before)))
        before = outline

        const coordinates = corners.flatMap(corner => corner.split(' ').map(Number))
        expect(Math.min(...coordinates)).toBeGreaterThan(0)
        expect(Math.max(...coordinates)).toBeLessThan(24)
      }
    }
    expect(farthestMove).toBeGreaterThan(0.05)
    expect(farthestMove).toBeLessThan(0.3)
  })
})
