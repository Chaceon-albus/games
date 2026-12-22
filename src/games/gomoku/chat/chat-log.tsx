import type { ChatMessage } from '@shared/gomoku/protocol'
import { ArrowDown } from 'lucide-react'
import { memo, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const BOTTOM_TOLERANCE_PX = 24

const TIME_FORMAT = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' })

export function ChatLog({ messages, selfId }: { messages: ChatMessage[]; selfId?: string }) {
  const logRef = useRef<HTMLDivElement>(null)
  // Someone reading further up is left alone until they come back down.
  const [isAtBottom, setIsAtBottom] = useState(true)
  const lastId = messages.at(-1)?.id

  const scrollToBottom = () => {
    const log = logRef.current
    if (log) log.scrollTop = log.scrollHeight
  }

  useLayoutEffect(() => {
    if (isAtBottom) scrollToBottom()
  }, [isAtBottom, lastId])

  const handleScroll = () => {
    const log = logRef.current
    if (!log) return
    setIsAtBottom(log.scrollHeight - log.scrollTop - log.clientHeight < BOTTOM_TOLERANCE_PX)
  }

  return (
    <div className="relative min-h-0 grow">
      <div
        ref={logRef}
        role="log"
        aria-label="聊天记录"
        tabIndex={0}
        className="flex h-full flex-col gap-2 overflow-y-auto overscroll-contain px-4 py-3 -outline-offset-2"
        onScroll={handleScroll}
      >
        {messages.map((message, index) => (
          <Message
            key={message.id}
            message={message}
            isOwn={message.senderId !== undefined && message.senderId === selfId}
            startsGroup={message.senderId !== messages[index - 1]?.senderId}
          />
        ))}
      </div>
      {!isAtBottom && (
        <Button
          variant="outline"
          className="absolute bottom-2 left-1/2 -translate-x-1/2 bg-popover text-xs"
          onClick={scrollToBottom}
        >
          <ArrowDown /> 回到最新消息
        </Button>
      )}
    </div>
  )
}

interface MessageProps {
  message: ChatMessage
  isOwn: boolean
  startsGroup: boolean
}

const Message = memo(function Message({ message, isOwn, startsGroup }: MessageProps) {
  if (message.isSystem) {
    return (
      <p className="self-center text-center text-xs text-balance text-muted-foreground">
        {message.text}
      </p>
    )
  }

  return (
    <div className={cn('flex max-w-[85%] flex-col', isOwn ? 'items-end self-end' : 'self-start')}>
      {startsGroup && (
        <p className="mb-1 max-w-full truncate text-xs text-muted-foreground">
          {isOwn ? '我' : message.senderName} · {TIME_FORMAT.format(new Date(message.timestamp))}
        </p>
      )}
      <p
        className={cn(
          'w-fit rounded-lg px-3 py-1.5 text-sm wrap-anywhere',
          isOwn ? 'bg-turn' : 'bg-secondary'
        )}
      >
        {message.text}
      </p>
    </div>
  )
})
