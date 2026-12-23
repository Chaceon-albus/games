import { expect, it } from 'vitest'
import { bodyAt } from './cut'

it('has the half of its girdle in front that is closer to the eye', () => {
  const { nearGirdle } = bodyAt({ yaw: 20, pitch: 40, tilt: 8, detail: 1, life: 1 })
  const lengths = nearGirdle.slice(1).map(({ x, y, z }, index) => {
    const before = nearGirdle[index]
    return Math.hypot(x - before.x, y - before.y, z - before.z)
  })
  // Half the way around, for a girdle that is 20 units wide
  expect(lengths.reduce((sum, length) => sum + length)).toBeCloseTo(10 * Math.PI, 1)

  const depths = nearGirdle.map(({ z }) => z)
  expect(depths[0]).toBeCloseTo(depths[depths.length - 1])
  for (const depth of depths.slice(1, -1)) expect(depth).toBeGreaterThan(depths[0])
})
