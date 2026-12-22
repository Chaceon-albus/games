import { Link } from 'react-router'
import { AppHeader } from '@/components/app-header'
import { useDocumentTitle } from '@/hooks/use-document-title'

export function NotFoundPage() {
  useDocumentTitle('页面不存在')
  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader />
      <main className="flex grow flex-col items-center justify-center gap-4 px-4 pb-24 text-center">
        <h1 className="text-2xl font-semibold">页面不存在</h1>
        <Link
          to="/"
          className="flex h-10 items-center rounded-lg border bg-card px-4 text-sm font-medium transition-colors duration-150 hover:bg-accent"
        >
          返回首页
        </Link>
      </main>
    </div>
  )
}
