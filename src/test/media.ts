/** The parts of a media query that a test can switch on. */
type MediaFeature =
  | 'width >= 64rem'
  | 'pointer: coarse'
  | 'prefers-color-scheme: dark'
  | 'prefers-reduced-motion: reduce'

export const WIDE_SCREEN = 'width >= 64rem'
export const TOUCH = 'pointer: coarse'
export const DARK_SYSTEM = 'prefers-color-scheme: dark'
export const REDUCED_MOTION = 'prefers-reduced-motion: reduce'

let active: MediaFeature[] = []
const changes = new EventTarget()

/** Replaces the features that match. Without arguments this is a small screen with a mouse. */
export function setMedia(...features: MediaFeature[]): void {
  active = features
  changes.dispatchEvent(new Event('change'))
}

/** Stands in for window.matchMedia(). */
export function matchMedia(query: string): MediaQueryList {
  return {
    get matches() {
      return active.some(feature => query.includes(feature))
    },
    media: query,
    addEventListener: changes.addEventListener.bind(changes),
    removeEventListener: changes.removeEventListener.bind(changes)
  } as unknown as MediaQueryList
}
