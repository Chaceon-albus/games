import { between, mix, RAD } from './maths'

/*
 * The crystal as a body in space: a round brilliant with eight stars and eight arrows. At rest it
 * is, line by line, the mark of the favicon, which is this cut seen from the side.
 */

/** How the crystal stands, in degrees, and how far it has come from the mark to a real stone. */
export interface Pose {
  /** Around its own axis */
  yaw: number
  /** Over towards the eye: 0 from the side, 90 from above */
  pitch: number
  /** To the right */
  tilt: number
  /** From the few facets of the mark (0) to those of a brilliant (1) */
  detail: number
  /** From the flat drawing (0) to a body in the light (1) */
  life: number
}

/** From the middle of the crystal: to the right, down and towards the eye */
export interface Point {
  x: number
  y: number
  z: number
}

// In the units of the mark
export const AXIS = 12
export const MIDDLE = 13.25
const TABLE_Y = 5
export const GIRDLE_Y = 9.23498
const CULET_Y = 21.5
const TABLE_R = 5.6 / Math.cos(22.5 * RAD)
const GIRDLE_R = 10

/*
 * Points: T on the table, S the tips of the stars, G and K on the girdle, H where the lower halves
 * end, C the culet. G, S and H stand at multiples of 45 degrees, T and K between them. M0 to M15
 * lie between G and K. They are no corners, but let the facets follow the curve of the girdle.
 *
 * The mark leaves out the halves, the facets along the girdle: without any detail, S lies in G, and
 * H on the straight line from G to C. With more detail, the tips of the stars rise from the girdle.
 */
type PointName = 'C' | `${'T' | 'S' | 'G' | 'K' | 'M' | 'H'}${number}`

export const EIGHT = [0, 1, 2, 3, 4, 5, 6, 7]
const next = (k: number) => (k + 1) % 8
const before = (k: number) => (k + 7) % 8
const STAR = { r: 7.89, y: 6.32 }
const HALF = { r: 4.1, y: 16.85 }
const HALF_OF_MARK_Y = mix(CULET_Y, GIRDLE_Y, HALF.r / GIRDLE_R)

export interface Facet {
  kind: 'table' | 'star' | 'kite' | 'main' | 'upper' | 'lower'
  /** Which one of its kind, around the axis */
  k: number
  points: PointName[]
  /** Points that tell where it faces, unless its own do */
  plane?: PointName[]
  /** Of a half: the index of the facet that it is cut from */
  whole?: number
}

const [KITES, MAINS] = [9, 17]
export const FACETS: Facet[] = [
  { kind: 'table', k: 0, points: EIGHT.map((k): PointName => `T${k}`) },
  ...EIGHT.map((k): Facet => ({ kind: 'star', k, points: [`T${before(k)}`, `T${k}`, `S${k}`] })),
  ...EIGHT.map((k): Facet => ({
    kind: 'kite',
    k,
    points: [`T${k}`, `S${next(k)}`, `K${k}`, `S${k}`]
  })),
  ...EIGHT.map((k): Facet => ({
    kind: 'main',
    k,
    points: ['C', `H${k}`, `K${k}`, `H${next(k)}`],
    plane: ['C', `G${k}`, `K${k}`, `G${next(k)}`]
  })),
  ...EIGHT.flatMap(k => [
    half('upper', k, k, 2 * k),
    half('upper', k, before(k), 2 * before(k) + 1),
    half('lower', k, k, 2 * k),
    half('lower', k, before(k), 2 * before(k) + 1)
  ])
]

function half(kind: 'upper' | 'lower', k: number, side: number, m: number): Facet {
  const tip: PointName = kind === 'upper' ? `S${k}` : `H${k}`
  return {
    kind,
    k,
    points: [tip, `K${side}`, `M${m}`, `G${k}`],
    plane: [tip, `K${side}`, `G${k}`],
    whole: (kind === 'upper' ? KITES : MAINS) + side
  }
}

interface Edge {
  ends: PointName[]
  /**
   * The facets that decide whether it is on the near side: the two beside it, but for the edges of
   * a star the star alone, and for those of the table the table. That way it lies on the outline
   * when it changes sides, and nobody sees how it turns from strong to faint.
   */
  judges: number[]
  /** Whether the mark has no such line */
  isFine: boolean
}

/** Every edge between two facets but the girdle, which is a curve. */
export const EDGES = edgesOf(FACETS)

function edgesOf(facets: Facet[]): Edge[] {
  const beside = new Map<string, { ends: PointName[]; indexes: number[] }>()
  facets.forEach(({ points }, index) => {
    points.forEach((point, i) => {
      const ends = [point, points[(i + 1) % points.length]].sort()
      if (ends.every(name => 'GKM'.includes(name[0]))) return
      const edge = beside.get(ends.join()) ?? { ends, indexes: [] }
      edge.indexes.push(index)
      beside.set(ends.join(), edge)
    })
  })

  return Array.from(beside.values(), ({ ends, indexes }) => {
    const has = (letter: string) => ends.some(name => name.startsWith(letter))
    const alone = indexes.filter(index => facets[index].kind === (has('S') ? 'star' : 'table'))
    return { ends, judges: alone.length > 0 ? alone : indexes, isFine: has('K') }
  })
}

/*
 * The mark spaces the points on the girdle evenly, which no view of a real body does. These tell
 * where it has them: how far to the side, by the angle from the line of sight.
 */
type Spacing = [degrees: number, side: number][]
const ON_GIRDLE: Spacing = [
  [0, 0],
  [90, 1]
]
const ON_TABLE: Spacing = [
  [0, 0],
  [22.5, 2.6 / TABLE_R],
  [67.5, 5.6 / TABLE_R],
  [90, 1]
]

/** How far to the side a point on a circle is, from -1 to 1. */
function sideways(degrees: number, spacing: Spacing, life: number): number {
  const turn = ((((degrees + 180) % 360) + 360) % 360) - 180
  const away = Math.abs(turn) > 90 ? 180 - Math.abs(turn) : Math.abs(turn)
  const { from, to, share } = between(spacing, away)
  return mix(Math.sign(turn) * mix(from[1], to[1], share), Math.sin(turn * RAD), life)
}

export interface Body {
  points: Record<PointName, Point>
  /** The corners of all that one sees of it */
  outline: Point[]
  /** The half of the girdle that is on the near side */
  nearGirdle: Point[]
  /** Where a point of the upright crystal is now. Its height is that in the mark. */
  turn: (x: number, y: number, z: number) => Point
}

export function bodyAt({ yaw, pitch, tilt, detail, life }: Pose): Body {
  const [pitchCos, pitchSin] = [Math.cos(pitch * RAD), Math.sin(pitch * RAD)]
  const [tiltCos, tiltSin] = [Math.cos(tilt * RAD), Math.sin(tilt * RAD)]
  // To the side first, and then over towards the eye, so that its axis can pass the eye sideways
  const turn = (x: number, y: number, z: number): Point => {
    const down = x * tiltSin + (y - MIDDLE) * tiltCos
    return {
      x: x * tiltCos - (y - MIDDLE) * tiltSin,
      y: down * pitchCos + z * pitchSin,
      z: z * pitchCos - down * pitchSin
    }
  }

  const points: Body['points'] = { C: turn(0, CULET_Y, 0) }
  const put = (name: PointName, degrees: number, r: number, y: number, spacing = ON_GIRDLE) => {
    const x = sideways(degrees + yaw, spacing, life)
    // Where the mark moves a point to the side, it stays on its circle, and thus on the girdle.
    const z = Math.sqrt(Math.max(0, 1 - x * x))
    const isBehind = Math.cos((degrees + yaw) * RAD) < 0
    points[name] = turn(r * x, y, isBehind ? -r * z : r * z)
  }
  for (const k of EIGHT) {
    const degrees = 45 * k
    put(`T${k}`, degrees + 22.5, TABLE_R, TABLE_Y, ON_TABLE)
    put(`S${k}`, degrees, mix(GIRDLE_R, STAR.r, detail), mix(GIRDLE_Y, STAR.y, detail))
    put(`G${k}`, degrees, GIRDLE_R, GIRDLE_Y)
    put(`M${2 * k}`, degrees + 11.25, GIRDLE_R, GIRDLE_Y)
    put(`K${k}`, degrees + 22.5, GIRDLE_R, GIRDLE_Y)
    put(`M${2 * k + 1}`, degrees + 33.75, GIRDLE_R, GIRDLE_Y)
    put(`H${k}`, degrees, HALF.r, mix(HALF_OF_MARK_Y, HALF.y, detail))
  }

  /** Points along the girdle, close enough to look round: 60 of them go all the way. */
  const girdle = (from: number, count: number) =>
    Array.from({ length: count }, (_, index) => {
      const angle = (from + 6 * index) * RAD
      return turn(GIRDLE_R * Math.sin(angle), GIRDLE_Y, GIRDLE_R * Math.cos(angle))
    })
  /** Where on it one is closest to the eye */
  const nearest = Math.atan2(-tiltSin * pitchSin, pitchCos) / RAD

  return {
    points,
    outline: hull([
      ...girdle(0, 60),
      ...EIGHT.flatMap(k => [points[`T${k}`], points[`S${k}`], points[`H${k}`]]),
      points.C
    ]),
    nearGirdle: girdle(nearest - 90, 31),
    turn
  }
}

/** The points on the outline of all, in their order around it. */
function hull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
  return [...halfHull(sorted), ...halfHull(sorted.reverse())]
}

/** The outline on one side, without its last point, which begins the other side. */
function halfHull(points: Point[]): Point[] {
  const chain: Point[] = []
  for (const point of points) {
    while (chain.length > 1) {
      const [a, b] = [chain[chain.length - 2], chain[chain.length - 1]]
      if ((b.x - a.x) * (point.y - a.y) > (b.y - a.y) * (point.x - a.x)) break
      chain.pop()
    }
    chain.push(point)
  }
  return chain.slice(0, -1)
}

/** The direction in which a facet faces. It has no length if the facet has shrunk to a line. */
export function normalOf(corners: Point[]): Point {
  // Newell's method copes with corners that coincide.
  const normal = { x: 0, y: 0, z: 0 }
  const middle = { x: 0, y: 0, z: 0 }
  corners.forEach((a, index) => {
    const b = corners[(index + 1) % corners.length]
    normal.x += (a.y - b.y) * (a.z + b.z)
    normal.y += (a.z - b.z) * (a.x + b.x)
    normal.z += (a.x - b.x) * (a.y + b.y)
    middle.x += a.x
    middle.y += a.y
    middle.z += a.z
  })
  const length = Math.hypot(normal.x, normal.y, normal.z)
  if (length < 1e-3) return { x: 0, y: 0, z: 0 }
  const isInwards = normal.x * middle.x + normal.y * middle.y + normal.z * middle.z < 0
  const scale = (isInwards ? -1 : 1) / length
  return { x: scale * normal.x, y: scale * normal.y, z: scale * normal.z }
}
