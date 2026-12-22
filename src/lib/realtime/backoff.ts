/**
 * The delay before the next attempt after this many failed ones in a row. It doubles up to the
 * maximum, and half of it is random, so that a restart of the server does not bring every client
 * back in the same instant.
 */
export function backoffDelay(
  failures: number,
  { baseMs, maxMs }: { baseMs: number; maxMs: number },
  random: () => number
): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** (failures - 1))
  return (ceiling / 2) * (1 + random())
}
