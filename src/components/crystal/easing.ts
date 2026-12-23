/** Moves a value like a spring that comes to rest without swinging. */
export class Spring {
  value = 0
  speed = 0
  stiffness: number

  constructor(stiffness: number) {
    this.stiffness = stiffness
  }

  towards(target: number, seconds: number): number {
    const away = this.value - target
    const pull = (this.speed + this.stiffness * away) * seconds
    const decay = Math.exp(-this.stiffness * seconds)
    this.speed = (this.speed - this.stiffness * pull) * decay
    this.value = target + (away + pull) * decay
    return this.value
  }

  isAt(target: number, within: number): boolean {
    return Math.abs(this.value - target) < within && Math.abs(this.speed) < 10 * within
  }
}

/** Leads a value back to 0 in a given time, without a jolt at the start or at the end. */
export class Glide {
  #from = 0
  #speed = 0
  #duration = 0
  #time = 0

  begin(value: number, speed: number, duration: number): void {
    this.#from = value
    this.#speed = speed
    this.#duration = duration
    this.#time = 0
  }

  next(seconds: number): number {
    this.#time = Math.min(this.#duration, this.#time + seconds)
    if (this.isOver) return 0
    const t = this.#time / this.#duration
    const place = 1 - t ** 3 * (10 - 15 * t + 6 * t * t)
    const swing = t - t ** 3 * (6 - 8 * t + 3 * t * t)
    return this.#from * place + this.#speed * this.#duration * swing
  }

  get isOver(): boolean {
    return this.#time >= this.#duration
  }
}
