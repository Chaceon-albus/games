/**
 * Keeps --device-pixel at the size of one pixel of the screen. A display scale such as 125 % or a
 * zoomed page makes that a fraction, and CSS cannot find out by itself which one.
 */
export function watchDevicePixel(): void {
  const apply = () => {
    document.documentElement.style.setProperty('--device-pixel', `${1 / window.devicePixelRatio}px`)
  }
  // The query stops matching when the window moves to a screen of another density.
  const waitForScreen = () => {
    const media = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    media.addEventListener('change', handleScreen, { once: true })
  }
  const handleScreen = () => {
    apply()
    waitForScreen()
  }

  handleScreen()
  // A zoomed page has a viewport of another size. In Safari that is the only sign of it.
  window.addEventListener('resize', apply)
}
