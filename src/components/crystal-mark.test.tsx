import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { linesOf } from '@/test/svg-path'
import { CrystalMark } from './crystal-mark'

const FAVICON = join(import.meta.dirname, '../../public/favicon.svg')

/** What a drawing consists of, however it is divided into paths: its lines by their width. */
function strokesOf(svg: Element) {
  const strokes: Record<string, string[]> = {}
  for (const path of svg.querySelectorAll('path')) {
    const lines = linesOf(path.getAttribute('d')!).map(ends => ends.sort().join(' to '))
    const width = path.getAttribute('stroke-width')!
    strokes[width] = [...(strokes[width] ?? []), ...lines].sort()
  }
  return strokes
}

it('has the lines of the favicon', () => {
  const favicon = new DOMParser().parseFromString(readFileSync(FAVICON, 'utf8'), 'image/svg+xml')
  const { container } = render(<CrystalMark />)

  const strokes = strokesOf(container)
  expect(strokes).toEqual(strokesOf(favicon.documentElement))
  expect(strokes['1.6']).toHaveLength(5)
  expect(strokes['1.1']).toHaveLength(10)
})
