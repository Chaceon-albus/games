import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { CrystalMark } from './crystal-mark'
import { ThemeMenu } from './theme-menu'

/** The bar above every page but the room, which needs its own controls there. */
export function AppHeader({ title, children }: { title?: string; children?: ReactNode }) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-1 px-4">
      <Link
        to="/"
        aria-label="Crystal Games 首页"
        className="-ml-2 flex h-10 shrink-0 items-center rounded-lg px-2 text-primary transition-colors duration-150 hover:bg-accent"
      >
        <CrystalMark className="size-6" />
      </Link>
      {title && <h1 className="shrink-0 text-base font-semibold">{title}</h1>}
      <div className="ml-auto flex min-w-0 items-center gap-1 pl-4">
        {children}
        <ThemeMenu />
      </div>
    </header>
  )
}
