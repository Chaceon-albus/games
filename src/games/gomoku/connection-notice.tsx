import { cn } from '@/lib/utils'
import { useGomokuClient, useGomokuState } from './client/react'
import type { ConnectionState, GomokuClient } from './client/types'
import './connection-notice.css'

interface Action {
  label: string
  run: (client: GomokuClient) => void
}

interface Notice {
  text: string
  action?: Action
  /** Usually over within a moment, so it only appears when it is not. */
  isBrief?: boolean
}

const resume = (client: GomokuClient) => client.resume()

export const WAITING_NOTICE = {
  text: '连接已断开，正在自动重试',
  action: { label: '立即重试', run: resume }
}

const NOTICES: Record<ConnectionState['status'], Notice | null> = {
  idle: null,
  synced: null,
  // Nobody can see the page.
  resting: null,
  connecting: { text: '正在连接…', isBrief: true },
  waiting: WAITING_NOTICE,
  replaced: {
    text: '已在其他页面打开，本页已暂停',
    action: { label: '在此页继续', run: resume }
  },
  outdated: {
    text: '游戏已更新，刷新后即可继续',
    action: { label: '刷新页面', run: () => location.reload() }
  }
}

/** A departure goes on without a connection. The notice can cover the line that tells of it. */
const LEAVING_NOTICES: typeof NOTICES = {
  ...NOTICES,
  connecting: null,
  waiting: { ...WAITING_NOTICE, text: '正在离开房间，重新连接后完成' }
}

/**
 * One slim bar while the connection is not healthy. The layout keeps its place free, so it moves
 * nothing when it appears.
 */
export function ConnectionNotice({ className }: { className?: string }) {
  const notice = useGomokuState(({ connection, pendingActions }) => {
    const notices = pendingActions.has('leave_room') ? LEAVING_NOTICES : NOTICES
    return notices[connection.status]
  })

  return (
    <div role="status" className={cn('connection-notice', className)}>
      {notice && (
        <div className="connection-notice-bar" data-brief={notice.isBrief || undefined}>
          <span>{notice.text}</span>
          {notice.action && <NoticeAction {...notice.action} />}
        </div>
      )}
    </div>
  )
}

export function NoticeAction({ label, run }: Action) {
  const client = useGomokuClient()
  return (
    <button
      type="button"
      className="h-10 shrink-0 px-2 font-medium text-primary underline-offset-4 hover:underline"
      onClick={() => run(client)}
    >
      {label}
    </button>
  )
}
