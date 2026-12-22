import type { PlayerView } from '@shared/gomoku/protocol'
import { useState } from 'react'
import { useGomokuState } from '../client/react'
import { Spectators } from '../room/spectators'
import { ChatComposer } from './chat-composer'
import { ChatLog } from './chat-log'
import { ChatSheet } from './chat-sheet'
import { useUnreadCount } from './use-unread-count'

interface RoomChatProps {
  selfId: string
  spectators: PlayerView[]
  playTitle: string
  /** There is room for the chat beside the board. */
  isInline: boolean
}

export function RoomChat({ selfId, spectators, playTitle, isInline }: RoomChatProps) {
  const messages = useGomokuState(state => state.chat)
  const [isOpen, setIsOpen] = useState(false)
  const unreadCount = useUnreadCount(messages, selfId, isInline || isOpen)
  // Kept here, because the sheet can close and open again before the server has answered.
  const [draft, setDraft] = useState('')

  const content = (
    <>
      <Spectators spectators={spectators} selfId={selfId} />
      <ChatLog messages={messages} selfId={selfId} />
      <ChatComposer draft={draft} setDraft={setDraft} />
    </>
  )

  if (isInline) {
    return (
      <section aria-label="聊天" className="room-chat">
        {content}
      </section>
    )
  }
  return (
    <ChatSheet
      isOpen={isOpen}
      onOpenChange={setIsOpen}
      lastMessage={messages.at(-1)}
      unreadCount={unreadCount}
      playTitle={playTitle}
    >
      {content}
    </ChatSheet>
  )
}
