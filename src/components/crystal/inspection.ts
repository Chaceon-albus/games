import { EIGHT, type Pose } from './cut'
import type { Picture } from './drawing'
import { Glide, Spring } from './easing'
import { smooth } from './maths'

/*
 * The crystal as one inspects a stone. It turns around its own axis, leans over until one looks
 * straight at its table with eight arrows and eight stars, and rises again. All that repeats is
 * told in shares of a round, so the pace lies in ROUND alone.
 */

/** Seconds of one round */
export const ROUND = 7
/** The shape of the crystal repeats after this many degrees around its axis. */
const STEP = 45
/** Degrees around its axis in one round */
const TURN = 9 * STEP
/** Degrees by which it gets ahead of an even turn: fastest when upright, slowest seen from above */
const HURRY = 12
/** Degrees to the side, and only when it leans far over: upright it must not sway. */
const SWAY = 6
/**
 * This share of a round before the first one, it begins to turn. It is upright then, and the lines
 * that the mark leaves out can come in.
 */
const LEAD = 0.06

const TAU = 2 * Math.PI

type Angles = Pick<Pose, 'yaw' | 'pitch' | 'tilt'>
const UPRIGHT: Angles = { yaw: 0, pitch: 0, tilt: 0 }

/** From 0, upright, to 1, seen from above, and back */
const over = (share: number) => (1 - Math.cos(TAU * share)) / 2
/** Stays upright for longer than above, and leaves both without a jolt */
const lean = (part: number) => part * part * (2.5 - 1.5 * part)

/** Where it is after this share of a round */
function anglesAt(share: number): Angles {
  const sine = Math.sin(TAU * share)
  return {
    yaw: TURN * share + HURRY * sine,
    pitch: 90 * lean(over(share)),
    tilt: -SWAY * sine * over(share) ** 2
  }
}

/** In degrees a second */
function speedBetween(from: Angles, to: Angles, seconds: number): Angles {
  return {
    yaw: (to.yaw - from.yaw) / seconds,
    pitch: (to.pitch - from.pitch) / seconds,
    tilt: (to.tilt - from.tilt) / seconds
  }
}
const speedAt = (share: number) =>
  speedBetween(anglesAt(share - 0.001), anglesAt(share + 0.001), 0.002 * ROUND)
const UPRIGHT_SPEED = speedAt(0).yaw

/** The share of a round after which it leans over so far for the first time */
function shareOf(pitch: number): number {
  let [low, high] = [0, 1]
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2
    if (90 * lean(middle) < pitch) low = middle
    else high = middle
  }
  return Math.acos(1 - 2 * low) / TAU
}

/**
 * Where on the dial a part of the crystal is when one looks at it from straight above: from 0 at
 * the upper left once around to 1. The angle is that before the round.
 */
function placeOf(angle: number): number {
  return ((((angle + anglesAt(0.5).yaw - 225) % 360) + 360) % 360) / 360
}

/**
 * A light that goes around the dial in the direction in which the crystal turns. At a place on it,
 * the light comes and goes these shares of a round before or after one looks from straight above.
 */
function passing(place: number, share: number, from: number, until: number): number {
  const late = 0.5 + 0.1 * place
  const comes = smooth(late + from, late + from + 0.06, share)
  const goes = smooth(late + until, late + until + 0.06, share)
  return comes * (1 - goes)
}

/** Leads the crystal from the mark into its rounds and home again, from wherever it is. */
export class Inspection {
  #isActive = false
  #shown = UPRIGHT
  #speed = UPRIGHT

  /** The share of this round that has passed */
  #share = 0
  /** How far it had turned when this round began */
  #start = 0
  /** How far it is still behind the turn of the round */
  readonly #late = new Spring(5)

  /** The turn on the way home, and the step at which it comes to rest */
  readonly #yaw = new Spring(4)
  #goal = 0

  /** What is left of the pose in which it has joined the round, or has left for home */
  readonly #pitch = new Glide()
  readonly #tilt = new Glide()

  readonly #life = new Spring(5)
  readonly #detail = new Spring(2.4)
  // These follow what they should be a little later, so that an interruption never switches them.
  readonly #arrows = EIGHT.map(() => 0.35)
  readonly #stars = EIGHT.map(() => ({ strength: 0, shade: 0, alone: 0 }))

  /** The picture after some more seconds, or null as soon as the crystal is home. */
  next(seconds: number, isActive: boolean): Picture | null {
    if (isActive !== this.#isActive) {
      this.#isActive = isActive
      if (isActive) this.#join()
      else this.#leave()
    }
    const before = this.#shown
    // From this distance on, its speed runs out just as it arrives.
    const isTurning =
      isActive || this.#goal - this.#yaw.value > this.#yaw.speed / this.#yaw.stiffness + 0.01
    this.#shown = isActive ? this.#goRound(seconds) : this.#goHome(seconds, isTurning)
    if (seconds > 0) this.#speed = speedBetween(before, this.#shown, seconds)

    const life = this.#life.towards(isTurning ? 1 : 0, seconds)
    // On the way home the lines stay until it is almost upright.
    this.#detail.stiffness = isActive ? 2.4 : 5
    const detail = this.#detail.towards(isActive ? 1 : smooth(0, 10, this.#shown.pitch), seconds)
    const isHome =
      !isTurning &&
      this.#yaw.isAt(this.#goal, 0.01) &&
      this.#pitch.isOver &&
      this.#life.isAt(0, 0.002) &&
      this.#detail.isAt(0, 0.002)
    if (isHome) return null

    const ease = 1 - Math.exp(-12 * seconds)
    this.#light(ease)
    return {
      pose: { ...this.#shown, life, detail },
      arrows: this.#arrows,
      stars: this.#stars,
      ease
    }
  }

  /** Joins the round where the crystal is, whether it rests or is on its way home. */
  #join(): void {
    const { yaw, pitch, tilt } = this.#shown
    if (pitch < 2) this.#share = 1 - LEAD
    else this.#share = this.#speed.pitch > 0 ? shareOf(pitch) : 1 - shareOf(pitch)

    const angles = anglesAt(this.#share)
    const speed = speedAt(this.#share)
    // It gains speed evenly, and never turns faster than it will.
    this.#late.speed = this.#speed.yaw - speed.yaw
    this.#late.value = -this.#late.speed / this.#late.stiffness
    this.#start = yaw - angles.yaw - this.#late.value
    this.#pitch.begin(pitch - angles.pitch, this.#speed.pitch - speed.pitch, 0.9)
    this.#tilt.begin(tilt - angles.tilt, this.#speed.tilt - speed.tilt, 0.9)
  }

  /** Rises, and goes on turning until it is upright and a step is complete. */
  #leave(): void {
    const { yaw, pitch, tilt } = this.#shown
    // Not much faster than it rises in a round, also when it has to turn back first
    const duration = 1 + (pitch + 0.5 * Math.max(0, this.#speed.pitch)) / 55
    this.#pitch.begin(pitch, this.#speed.pitch, duration)
    this.#tilt.begin(tilt, this.#speed.tilt, duration)

    this.#yaw.value = yaw
    this.#yaw.speed = this.#speed.yaw
    const whileRising = pitch < 2 ? 0 : 0.8 * duration * UPRIGHT_SPEED
    const earliest = yaw + whileRising + this.#yaw.speed / this.#yaw.stiffness
    this.#goal = Math.ceil(earliest / STEP - 1e-6) * STEP
  }

  #goRound(seconds: number): Angles {
    this.#share += seconds / ROUND
    if (this.#share >= 1) {
      this.#share -= 1
      this.#start += TURN
    }
    const { yaw, pitch, tilt } = anglesAt(this.#share)
    return {
      yaw: this.#start + yaw + this.#late.towards(0, seconds),
      pitch: pitch + this.#pitch.next(seconds),
      tilt: tilt + this.#tilt.next(seconds)
    }
  }

  #goHome(seconds: number, isTurning: boolean): Angles {
    const yaw = this.#yaw
    if (isTurning) {
      yaw.speed += (UPRIGHT_SPEED - yaw.speed) * (1 - Math.exp(-3 * seconds))
      yaw.value += yaw.speed * seconds
    } else {
      yaw.towards(this.#goal, seconds)
    }
    return { yaw: yaw.value, pitch: this.#pitch.next(seconds), tilt: this.#tilt.next(seconds) }
  }

  /** Lights the arrows and the stars one after the other while one looks at them from above. */
  #light(ease: number): void {
    const share = this.#share
    for (const k of EIGHT) {
      const star = this.#stars[k]
      if (!this.#isActive) {
        // On the way home, the stars go out. The arrows keep their light and fade as it rises.
        star.strength -= star.strength * ease
        star.alone -= star.alone * ease
        continue
      }
      const arrow = 0.35 + 0.65 * passing(placeOf(45 * k + 22.5 + this.#start), share, -0.17, 0.055)
      this.#arrows[k] += (arrow - this.#arrows[k]) * ease

      const place = placeOf(45 * k + this.#start)
      // Each star has a colour of its own.
      star.shade = -0.95 + 1.9 * place
      star.strength += (0.85 * passing(place, share, -0.15, 0.07) - star.strength) * ease
      // Other flashes make room before that light comes, and until it has gone.
      star.alone += (passing(place, share, -0.21, 0.13) - star.alone) * ease
    }
  }
}
