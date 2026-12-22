import { createStoredChoice } from './stored-choice'

export const THEMES = ['system', 'light', 'dark'] as const
export type Theme = (typeof THEMES)[number]

// index.html reads the same key to set the theme before the first paint.
export const themeChoice = createStoredChoice<Theme>('theme', THEMES, 'system')

/** Applies later theme changes, from this tab, another one or the system. */
export function watchTheme(): () => void {
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)')

  const apply = () => {
    const theme = themeChoice.get()
    const isDark = theme === 'dark' || (theme === 'system' && systemDark.matches)
    document.documentElement.classList.toggle('dark', isDark)
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    if (meta) meta.content = (isDark ? meta.dataset.dark : meta.dataset.light) ?? ''
  }

  apply()
  const unsubscribe = themeChoice.subscribe(apply)
  systemDark.addEventListener('change', apply)
  return () => {
    unsubscribe()
    systemDark.removeEventListener('change', apply)
  }
}
