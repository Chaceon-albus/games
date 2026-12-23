export const RAD = Math.PI / 180

export const mix = (from: number, to: number, share: number) => from + (to - from) * share

/** Rises from 0 to 1 between two values, without a jolt at either of them. */
export function smooth(from: number, to: number, value: number): number {
  const share = Math.min(1, Math.max(0, (value - from) / (to - from)))
  return share * share * (3 - 2 * share)
}

/** The two stops around a position, and how far it is on the way from one to the other. */
export function between<Stop extends [at: number, ...values: number[]]>(stops: Stop[], at: number) {
  let index = 0
  while (index < stops.length - 2 && at > stops[index + 1][0]) index++
  const [from, to] = [stops[index], stops[index + 1]]
  return { from, to, share: (at - from[0]) / (to[0] - from[0]) }
}
