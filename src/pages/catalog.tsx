import { ArrowRight } from 'lucide-react'
import { Link } from 'react-router'
import { CrystalMark } from '@/components/crystal-mark'
import { ROUND } from '@/components/crystal/inspection'
import { TurningCrystal } from '@/components/crystal/turning-crystal'
import { ThemeMenu } from '@/components/theme-menu'
import { GomokuCover } from '@/games/gomoku/cover'
import { loadGomokuPage } from '@/games/gomoku/load'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { useHoverOrTap } from '@/hooks/use-hover-or-tap'

export function CatalogPage() {
  useDocumentTitle('Crystal Games')
  return (
    <div className="mx-auto flex min-h-svh max-w-4xl flex-col px-4 sm:px-6">
      <header className="flex h-14 items-center justify-between sm:h-20">
        <h1 className="flex items-center gap-2.5 text-lg font-semibold">
          <CrystalMark className="size-7 text-primary" />
          Crystal Games
        </h1>
        <ThemeMenu />
      </header>
      <main className="grid grow content-center gap-5 py-6 sm:grid-cols-2">
        <GomokuCard />
        <ComingSoonCard />
      </main>
      <footer className="py-6 text-center text-xs text-muted-foreground">
        © {new Date().getFullYear()} Crystal Games. All Rights Reserved.
      </footer>
    </div>
  )
}

function GomokuCard() {
  // The game is a chunk of its own. By the time of the click it has usually arrived.
  // If it has not, following the link asks again and shows what went wrong.
  const preload = () => void loadGomokuPage().catch(() => {})
  return (
    <Link
      to="/gomoku/"
      className="group flex flex-col overflow-hidden rounded-xl border bg-card transition-colors duration-150 hover:border-primary"
      onFocus={preload}
      onPointerEnter={preload}
    >
      <GomokuCover className="aspect-8/5 w-full" />
      <div className="p-5">
        <h2 className="text-xl font-semibold">五子棋</h2>
        <p className="mt-2 text-sm/6 text-muted-foreground">
          胜固欣然，败亦可喜。方寸博弈，看谁先落子成线。
        </p>
        <p className="mt-4 flex items-center gap-1.5 text-sm font-medium text-primary">
          开始游戏
          <ArrowRight
            aria-hidden
            className="size-4 transition-transform duration-150 group-hover:translate-x-1"
          />
        </p>
      </div>
    </Link>
  )
}

function ComingSoonCard() {
  const [isPointedAt, pointerProps] = useHoverOrTap(ROUND * 1000)
  return (
    <section
      className="flex flex-col items-center justify-center rounded-xl border border-dashed border-input/60 px-6 py-10 text-center"
      {...pointerProps}
    >
      <TurningCrystal isTurning={isPointedAt} className="size-16" />
      <h2 className="mt-4 text-base font-medium">更多内容敬请期待</h2>
      <p className="mt-2 text-sm/6 text-balance text-muted-foreground">
        “面包会有的，牛奶会有的，一切都会有的。”
      </p>
    </section>
  )
}
