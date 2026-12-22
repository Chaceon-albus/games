import { AppHeader } from '@/components/app-header'
import { Button } from '@/components/ui/button'
import { useDocumentTitle } from '@/hooks/use-document-title'

/**
 * Stands in for a page that could not load or broke. After a deployment the chunks of an open page
 * are gone, and only a reload finds the new ones. It is left to the player, so it can never loop.
 */
export function ErrorPage() {
  useDocumentTitle('页面无法显示')
  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader />
      <main className="flex grow flex-col items-center justify-center gap-4 px-4 pb-24 text-center">
        <h1 className="text-2xl font-semibold">页面无法显示</h1>
        <p className="text-sm/6 text-balance text-muted-foreground">
          可能是游戏刚刚更新，也可能是出了差错。刷新页面通常就能恢复。
        </p>
        <Button variant="outline" onClick={() => location.reload()}>
          刷新页面
        </Button>
      </main>
    </div>
  )
}
