import { describe, expect, it } from 'vitest'
import { DARK_SYSTEM, setMedia } from '@/test/media'
import html from '../../index.html?raw'
import { watchTheme } from './theme'

const page = document.documentElement
const themeColor = () =>
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content

describe('theme before the first paint', () => {
  // The script in index.html cannot import theme.ts, so the two must be kept in step.
  const source = new DOMParser().parseFromString(html, 'text/html')
  const script = source.querySelector('script:not([src])')!.textContent
  const meta = source.querySelector('meta[name="theme-color"]')!

  it.each([
    ['system', null, false],
    ['system', null, true],
    ['light', 'light', true],
    ['dark', 'dark', false],
    ['unknown', 'sepia', true]
  ])('agrees with watchTheme() for %s (stored %s, dark system %s)', (_, stored, isSystemDark) => {
    if (stored) localStorage.setItem('theme', stored)
    if (isSystemDark) setMedia(DARK_SYSTEM)
    document.head.replaceChildren(document.importNode(meta, true))

    new Function(script)()
    const before = [page.classList.contains('dark'), themeColor()]

    const stop = watchTheme()
    expect([page.classList.contains('dark'), themeColor()]).toEqual(before)
    expect(before[0]).toBe(stored === 'dark' || (stored !== 'light' && isSystemDark))
    stop()
  })
})
