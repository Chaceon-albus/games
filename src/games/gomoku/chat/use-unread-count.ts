import type { ChatMessage } from '@shared/gomoku/protocol'
import { useEffect, useState } from 'react'

/**
 * Messages from other people since the chat was last on screen. Those already there when the room
 * opened count as read.
 */
export function useUnreadCount(
  messages: ChatMessage[],
  selfId: string | undefined,
  isVisible: boolean
): number {
  const lastId = messages.at(-1)?.id
  const [seenId, setSeenId] = useState(lastId)

  useEffect(() => {
    if (isVisible) setSeenId(lastId)
  }, [isVisible, lastId])

  if (isVisible) return 0
  // An index of -1 means that the oldest messages, the seen one among them, have been dropped.
  const seenIndex = messages.findIndex(message => message.id === seenId)
  return messages
    .slice(seenIndex + 1)
    .filter(message => !message.isSystem && message.senderId !== selfId).length
}
