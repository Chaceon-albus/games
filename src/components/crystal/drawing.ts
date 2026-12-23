import {
  AXIS,
  bodyAt,
  EDGES,
  EIGHT,
  FACETS,
  GIRDLE_Y,
  MIDDLE,
  normalOf,
  type Body,
  type Facet,
  type Point,
  type Pose
} from './cut'
import { colourOf, flashOn, lightOn, type Flash } from './light'
import { mix, RAD, smooth } from './maths'

export interface Picture {
  pose: Pose
  /** How brightly each arrow is lit, from 0 to 1 */
  arrows: readonly number[]
  /** The light that each star has of its own, and how much it keeps other flashes away */
  stars: readonly (Flash & { alone: number })[]
  /** How far the flashes come towards what they should be in this picture, which keeps them calm */
  ease: number
}

/** What the crystal looks like from this angle, besides its shape. */
function lookFrom({ pitch, detail, life }: Pose) {
  const arrows = life * smooth(50, 86, pitch)
  return {
    arrows,
    // How much the halves are facets of their own. They wait until the stars have made room for
    // them. Otherwise a bundle of narrow facets would open and close along the girdle like a zip.
    // And from the side, the crystal is almost as simple as the mark.
    halves: smooth(0.35, 1, detail) * (0.35 + 0.65 * smooth(0, 20, pitch)),
    glow: life * (1 - 0.6 * arrows),
    // The table is large, and its reflection makes way for the arrows that appear in it.
    table: 0.7 * (1 - smooth(46, 70, pitch)),
    // The colours come as it leans over, and leave the view from above to the arrows and the stars.
    fire: 0.95 * life ** 2 * smooth(1, 26, pitch) * (1 - 0.85 * smooth(56, 86, pitch)),
    // The lamps go along with it. Otherwise it would pass them so fast that the colours flicker.
    lampsTurn: 1.4 * pitch * RAD,
    // The more lines there are, the quieter they get.
    lines: 1 - 0.2 * detail - 0.2 * arrows,
    linesBehind: 0.28 * (1 - 0.6 * arrows),
    zoom: 1 + (0.06 * pitch) / 90,
    // About the middle of what one sees, but without the corners that measuring it would have
    centre: -2.2 * Math.sin(2 * pitch * RAD)
  }
}
type Look = ReturnType<typeof lookFrom>

/** The arrows from above, each a shaft and a head: how far from the axis, and at which angle */
const ARROWS = EIGHT.map(k => {
  const at = (r: number, side: number) => ({
    r: Math.hypot(r, side),
    angle: (45 * k + 22.5) * RAD + Math.atan2(side, r)
  })
  return [
    [at(0.8, 0.14), at(4.6, 0.6), at(5.4, 0), at(4.6, -0.6), at(0.8, -0.14)],
    [at(5.95, 0), at(6.7, 1.36), at(9.5, 0), at(6.7, -1.36)]
  ]
})

/** Draws the moving crystal into an empty group, one picture after the other. */
export class Drawing {
  readonly #behind: SVGPathElement
  readonly #facets: SVGPathElement[]
  readonly #fires: SVGPathElement[]
  readonly #arrows: SVGPathElement[]
  readonly #fineBehind: SVGPathElement
  readonly #fineLines: SVGPathElement
  readonly #lines: SVGPathElement
  readonly #outline: SVGPathElement
  /** The coloured light on each facet in the last picture */
  readonly #flashes = FACETS.map((): Flash => ({ strength: 0, shade: 0 }))

  constructor(group: SVGGElement) {
    const add = (className: string) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      node.setAttribute('class', className)
      return group.appendChild(node)
    }
    this.#behind = add('crystal-behind')
    this.#facets = FACETS.map(() => add('crystal-facet'))
    this.#fires = FACETS.map(() => add('crystal-fire'))
    this.#arrows = ARROWS.map(() => add('crystal-arrow'))
    // The lines that the mark leaves out, while they fade in or out
    this.#fineBehind = add('crystal-behind')
    this.#fineLines = add('crystal-lines')
    this.#lines = add('crystal-lines')
    this.#outline = add('crystal-outline')
  }

  draw({ pose, arrows, stars, ease }: Picture): void {
    const body = bodyAt(pose)
    const look = lookFrom(pose)
    const facings = this.#drawFacets(body, look, stars, ease)
    this.#drawLines(body, look, facings)
    this.#drawArrows(body, look, pose.yaw, arrows)
  }

  /** Returns how far each facet faces the eye. */
  #drawFacets({ points }: Body, look: Look, stars: Picture['stars'], ease: number): number[] {
    const sights = FACETS.map((facet, index) => {
      const normal = normalOf((facet.plane ?? facet.points).map(name => points[name]))
      const flash = flashOf(facet, index, normal, points, look, stars)
      return { facing: normal.z, light: lightOn(normal), flash }
    })
    return FACETS.map(({ kind, points: names, whole }, index) => {
      const own = sights[index]
      const { facing, light, flash } =
        whole === undefined ? own : blend(sights[whole], own, look.halves)
      const corners = names.map(name => points[name])
      const shape = own.facing > 1e-3 ? area(look, corners) : null

      fill(this.#facets[index], shape, light * look.glow * (kind === 'table' ? look.table : 1))
      const strength = flash.strength * smooth(0.02, 0.24, facing)
      this.#drawFlash(index, shape, { strength, shade: flash.shade }, ease)

      // The line from the tip of a star down to the girdle has only the upper halves beside it.
      return kind === 'upper' ? own.facing : facing
    })
  }

  /** Leads the coloured light on a facet towards what it should be. */
  #drawFlash(index: number, shape: string | null, { strength, shade }: Flash, ease: number): void {
    const flash = this.#flashes[index]
    // Another colour waits until the last one has faded.
    const waits = flash.strength > 0.06 && Math.abs(shade - flash.shade) > 0.25
    if (!waits && strength > 0.6 * flash.strength) flash.shade = shade
    flash.strength += ((waits ? 0 : strength) - flash.strength) * ease

    const node = this.#fires[index]
    const isLit = shape !== null && flash.strength > 0.01
    fill(node, isLit ? shape : null, flash.strength)
    if (!isLit) return
    const { hue, lighter, chroma } = colourOf(flash.shade)
    node.style.setProperty('--hue', hue.toFixed(1))
    node.style.setProperty('--lighter', number(lighter))
    node.style.setProperty('--strong', number(chroma))
  }

  #drawLines({ points, outline, nearGirdle }: Body, look: Look, facings: number[]): void {
    const drawn = { lines: line(look, nearGirdle), behind: '', fineLines: '', fineBehind: '' }
    for (const { ends, judges, isFine } of EDGES) {
      const [from, to] = ends.map(name => points[name])
      if (isFine && look.halves === 0) continue
      if (Math.hypot(from.x - to.x, from.y - to.y) < 0.02) continue
      const isSeen = judges.reduce((sum, index) => sum + facings[index], 0) > 1e-3
      const isFading = isFine && look.halves < 1
      if (isFading) drawn[isSeen ? 'fineLines' : 'fineBehind'] += line(look, [from, to])
      else drawn[isSeen ? 'lines' : 'behind'] += line(look, [from, to])
    }
    stroke(this.#behind, drawn.behind, look.linesBehind)
    stroke(this.#fineBehind, drawn.fineBehind, look.linesBehind * look.halves)
    stroke(this.#fineLines, drawn.fineLines, look.lines * look.halves)
    stroke(this.#lines, drawn.lines, look.lines)
    this.#outline.setAttribute('d', area(look, outline))
  }

  #drawArrows({ turn }: Body, look: Look, yaw: number, lights: Picture['arrows']): void {
    const place = ({ r, angle }: { r: number; angle: number }) => {
      const now = angle + yaw * RAD
      return turn(r * Math.sin(now), GIRDLE_Y, r * Math.cos(now))
    }
    const isSeen = look.arrows > 0.01
    ARROWS.forEach((shapes, k) => {
      const drawn = () => shapes.map(corners => area(look, corners.map(place))).join('')
      fill(this.#arrows[k], isSeen ? drawn() : null, look.arrows * lights[k])
    })
  }
}

/** The coloured light that a facet mirrors, or that a star has of its own */
function flashOf(
  { kind, k, points: [from, to] }: Facet,
  index: number,
  normal: Point,
  points: Body['points'],
  look: Look,
  stars: Picture['stars']
): Flash {
  if (kind === 'table' || look.fire === 0) return { strength: 0, shade: 0 }
  const tangent = direction(points[from], points[to])
  const { strength, shade } = flashOn(index, normal, tangent, look.lampsTurn)
  const alone = kind === 'star' ? stars[k].alone : 0
  const mirrored = strength * look.fire * (1 - alone)
  if (kind === 'star' && stars[k].strength > mirrored) return stars[k]
  return { strength: mirrored, shade }
}

interface Sight {
  /** From -1, away from the eye, to 1 */
  facing: number
  light: number
  flash: Flash
}

/** A half looks like the facet that it is cut from, until it is one of its own. */
function blend(whole: Sight, half: Sight, share: number): Sight {
  const [a, b] = [whole.flash.strength * (1 - share), half.flash.strength * share]
  return {
    facing: mix(whole.facing, half.facing, share),
    light: mix(whole.light, half.light, share),
    // The stronger colour. A mixture of both would be one that neither of them has.
    flash: { strength: Math.max(a, b), shade: (a > b ? whole : half).flash.shade }
  }
}

function direction(from: Point, to: Point): Point {
  const [x, y, z] = [to.x - from.x, to.y - from.y, to.z - from.z]
  const length = Math.hypot(x, y, z) || 1
  return { x: x / length, y: y / length, z: z / length }
}

/* Path data in the units of the mark, and what shows it */

const number = (value: number) => value.toFixed(6)

const position = ({ zoom, centre }: Look, { x, y }: Point) =>
  `${number(AXIS + zoom * x)} ${number(MIDDLE + zoom * (y - centre))}`

const line = (look: Look, points: Point[]) =>
  `M${points.map(point => position(look, point)).join('L')}`

const area = (look: Look, corners: Point[]) => `${line(look, corners)}Z`

function fill(node: SVGPathElement, shape: string | null, glow: number): void {
  node.style.display = shape === null ? 'none' : ''
  if (shape === null) return
  node.setAttribute('d', shape)
  node.style.setProperty('--glow', number(glow))
}

function stroke(node: SVGPathElement, lines: string, opacity: number): void {
  node.setAttribute('d', lines)
  node.style.opacity = number(opacity)
}
