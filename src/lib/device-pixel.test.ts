import { expect, it, vi } from 'vitest'
import { setMedia } from '@/test/media'
import { watchDevicePixel } from './device-pixel'

const devicePixel = () =>
  Number.parseFloat(document.documentElement.style.getPropertyValue('--device-pixel'))

it.each([
  ['the density of the screen', () => setMedia()],
  // Safari says nothing else when a page is zoomed.
  ['the size of the viewport', () => window.dispatchEvent(new Event('resize'))]
])('follows changes of %s', (_, change) => {
  vi.stubGlobal('devicePixelRatio', 1.25)
  watchDevicePixel()
  expect(devicePixel()).toBe(0.8)

  // More than one of them
  for (const ratio of [2, 3, 1]) {
    vi.stubGlobal('devicePixelRatio', ratio)
    change()
    expect(devicePixel()).toBeCloseTo(1 / ratio)
  }
})
