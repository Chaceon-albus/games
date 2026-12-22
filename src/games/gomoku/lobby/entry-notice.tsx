import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useGomokuClient, useGomokuState } from '../client/react'
import { NoticeAction, WAITING_NOTICE } from '../connection-notice'
import { reportFailure } from '../errors'

/** This page has asked for a place in a room. Nothing is lost by calling it off. */
export function JoiningNotice() {
  const client = useGomokuClient()
  return (
    <EntryNotice text="正在进入房间…">
      <Button variant="ghost" onClick={() => void reportFailure(client.leaveRoom())}>
        取消
      </Button>
    </EntryNotice>
  )
}

/**
 * The player already has a place in a room, for example after a reload, but the room does not answer
 * yet. Nobody can tell from here whether a match is running, so leaving takes a confirmation.
 */
export function ReturningNotice() {
  const client = useGomokuClient()
  const [isOpen, setIsOpen] = useState(false)
  return (
    <>
      <EntryNotice text="正在返回房间…">
        <Button variant="ghost" onClick={() => setIsOpen(true)}>
          离开房间
        </Button>
      </EntryNotice>
      <ConfirmDialog
        open={isOpen}
        onOpenChange={setIsOpen}
        title="确定离开房间吗？"
        description="如果对局仍在进行，您离开后本局将作废，不计胜负。"
        cancelLabel="继续返回"
        confirmLabel="离开房间"
        onConfirm={() => void reportFailure(client.leaveRoom())}
      />
    </>
  )
}

/** What the player is waiting for, and what is in the way while the connection is down. */
function EntryNotice({ text, children }: { text: string; children: ReactNode }) {
  const isWaiting = useGomokuState(state => state.connection.status === 'waiting')
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-x-2 px-2 text-center text-sm"
    >
      <span>{text}</span>
      {isWaiting && <span>{WAITING_NOTICE.text}</span>}
      {/* The buttons stay side by side when the line is too long. */}
      <span className="flex flex-wrap justify-center">
        {isWaiting && <NoticeAction {...WAITING_NOTICE.action} />}
        {children}
      </span>
    </div>
  )
}
