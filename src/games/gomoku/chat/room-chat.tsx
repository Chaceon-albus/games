import type { PlayerView } from '@shared/gomoku/protocol'
import { useId, useRef, useState } from 'react'
import { useLostFocus } from '@/hooks/use-lost-focus'
import { useGomokuState } from '../client/react'
import type { PlayStatus } from '../room/play-status'
import { Spectators } from '../room/spectators'
import { ChatComposer } from './chat-composer'
import { ChatLog } from './chat-log'
import { ChatSheet } from './chat-sheet'
import { useDraft } from './use-draft'
import { useUnreadCount } from './use-unread-count'
import './chat.css'

interface RoomChatProps {
  selfId: string
  spectators: PlayerView[]
  playStatus: PlayStatus
  needsPlayer: boolean
  /** There is room for the chat beside the board. */
  isInline: boolean
}

export function RoomChat({ selfId, spectators, playStatus, needsPlayer, isInline }: RoomChatProps) {
  const messages = useGomokuState(state => state.chat)
  const [isOpen, setIsOpen] = useState(false)
  const unreadCount = useUnreadCount(messages, selfId, isInline || isOpen)
  // Kept here, because the sheet can close and open again before the server has answered.
  const draft = useDraft()
  const headingId = useId()
  const logRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLButtonElement>(null)
  // The last spectator can leave, the host can close the chat, and a window of another size can move
  // it to another place, while the focus is there.
  const focusProps = useLostFocus(() => (logRef.current ?? barRef.current)?.focus())
  // Otherwise it would come up over the board by itself as soon as the window gets narrow again.
  if (isInline && isOpen) setIsOpen(false)

  const audience = <Spectators spectators={spectators} selfId={selfId} />
  const conversation = (
    <>
      <ChatLog logRef={logRef} messages={messages} selfId={selfId} />
      <ChatComposer draft={draft} />
    </>
  )

  if (isInline) {
    return (
      <section aria-labelledby={headingId} className="room-chat" {...focusProps}>
        <div className="flex h-11 shrink-0 items-center justify-between pr-2 pl-4">
          <h2 id={headingId} className="text-xs font-medium text-muted-foreground">
            聊天
          </h2>
          {audience}
        </div>
        {conversation}
      </section>
    )
  }
  return (
    <ChatSheet
      barRef={barRef}
      isOpen={isOpen}
      onOpenChange={setIsOpen}
      lastMessage={messages.at(-1)}
      unreadCount={unreadCount}
      spectatorCount={spectators.length}
      playStatus={playStatus}
      needsPlayer={needsPlayer}
      focusProps={focusProps}
    >
      <div className="px-2">{audience}</div>
      {conversation}
    </ChatSheet>
  )
}
