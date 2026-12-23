import { FACETS, type Point } from './cut'
import { between, mix } from './maths'

/** What the facets mirror: windows on the left and on the right, and a bright table below them. */
const LIGHTS = [
  // For the crown, seen from above and from the side
  { x: -0.55, y: -0.64, z: 0.54, sharp: 7, power: 0.85 },
  { x: -0.4, y: -0.91, z: -0.1, sharp: 10, power: 0.7 },
  { x: 0.86, y: -0.12, z: 0.5, sharp: 14, power: 0.5 },
  // For the pavilion
  { x: -0.44, y: 0.89, z: 0.1, sharp: 12, power: 0.8 },
  { x: 0.61, y: 0.7, z: -0.37, sharp: 18, power: 0.4 }
]

/** How brightly a facet shines that faces in this direction, from 0 to 1. */
export function lightOn(normal: Point): number {
  const mirrored = mirror(normal)
  let light = 0
  for (const { x, y, z, sharp, power } of LIGHTS) {
    light += power * Math.max(0, mirrored.x * x + mirrored.y * y + mirrored.z * z) ** sharp
  }
  return Math.min(1, light)
}

/** Where the eye looks by way of a mirror that faces in this direction, of whatever length. */
function mirror({ x, y, z }: Point): Point {
  const twice = (2 * z) / (x * x + y * y + z * z || 1)
  return { x: twice * x, y: twice * y, z: twice * z - 1 }
}

/** A coloured flash: how strong it is, and where in the spectrum, from red (-1) to violet (1). */
export interface Flash {
  strength: number
  shade: number
}

/*
 * Small lamps all around, whose light a facet splits into its colours. While the crystal turns, a
 * facet passes a lamp from red to violet. As the light also takes ways through the inside of the
 * stone, every facet mirrors in a second direction, a little beside its own.
 */
const LAMP_COUNT = 7
const LAMPS = Array.from({ length: LAMP_COUNT }, (_, index) => {
  const y = 1 - (2 * index + 1) / LAMP_COUNT
  const r = Math.sqrt(1 - y * y)
  const angle = 2.39996 * index + 0.6
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)]
  // The colours lie side by side along a direction of their own, which is level.
  return { x: r * sin, y, z: r * cos, along: { x: cos, z: -sin } }
})
/** How far the colours of a lamp reach along that direction, and how far across it */
const SPREAD = 0.42
const WIDTH = 0.21
const STRAIGHT = [0, 0]
const INSIDE = FACETS.map((_, index) => [
  0.5 * Math.sin(7.13 * index + 1),
  0.5 * Math.cos(4.77 * index + 2)
])

/**
 * The strongest flash on a facet. The tangent is a direction within the facet, and the lamps have
 * gone along with the crystal by `lampsTurn`, in radians.
 */
export function flashOn(index: number, normal: Point, tangent: Point, lampsTurn: number): Flash {
  const flash: Flash = { strength: 0, shade: 0 }
  const [cos, sin] = [Math.cos(lampsTurn), Math.sin(lampsTurn)]
  const bitangent = {
    x: normal.y * tangent.z - normal.z * tangent.y,
    y: normal.z * tangent.x - normal.x * tangent.z,
    z: normal.x * tangent.y - normal.y * tangent.x
  }
  for (const [a, b] of [STRAIGHT, INSIDE[index]]) {
    const mirrored = mirror({
      x: normal.x + a * tangent.x + b * bitangent.x,
      y: normal.y + a * tangent.y + b * bitangent.y,
      z: normal.z + a * tangent.z + b * bitangent.z
    })
    const y = mirrored.y * cos - mirrored.z * sin
    const z = mirrored.z * cos + mirrored.y * sin
    for (const lamp of LAMPS) {
      const [dx, dy, dz] = [mirrored.x - lamp.x, y - lamp.y, z - lamp.z]
      const shade = (dx * lamp.along.x + dz * lamp.along.z) / SPREAD
      if (Math.abs(shade) >= 1) continue
      const across = (dx * dx + dy * dy + dz * dz - (shade * SPREAD) ** 2) / WIDTH ** 2
      const strength = (1 - shade ** 4) * Math.exp(-across)
      if (strength > flash.strength) Object.assign(flash, { strength, shade })
    }
  }
  return flash
}

/*
 * The colours of a flash, from rose over amber to blue and violet. Yellow is lighter, because it
 * would look dirty otherwise, and aqua is paler, because it would be too loud. Green is only
 * passed, as it hardly shows in a real stone.
 */
const COLOURS: [shade: number, hue: number, lighter: number, chroma: number][] = [
  [-1, 2, 0, 1],
  [-0.55, 38, 0.01, 1],
  [-0.2, 70, 0.05, 1],
  [-0.03, 86, 0.08, 0.9],
  [0.05, 200, 0.03, 0.68],
  [0.45, 245, 0, 0.85],
  [1, 312, 0, 0.9]
]

/** The hue of a flash, how much lighter it is than others, and its share of the full chroma. */
export function colourOf(shade: number) {
  const { from, to, share } = between(COLOURS, shade)
  return {
    hue: mix(from[1], to[1], share),
    lighter: mix(from[2], to[2], share),
    chroma: mix(from[3], to[3], share)
  }
}
