import type { ChatMessage } from '@shared/gomoku/protocol'
import { ArrowDown } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { useLostFocus } from '@/hooks/use-lost-focus'
import { cn } from '@/lib/utils'

const BOTTOM_TOLERANCE_PX = 24

/**
 * How long a size has to last until it counts. On the way to another one, Safari can show a frame in
 * the new width but the old height.
 */
const SETTLED_MS = 200

const TIME_FORMAT = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' })

interface ChatLogProps {
  /** For whoever has to hand the keyboard over to the log. */
  logRef: RefObject<HTMLDivElement | null>
  messages: ChatMessage[]
  selfId?: string
}

interface Place {
  isAtBottom: boolean
  /** The first message in view. An empty log has none. */
  message: HTMLElement | undefined
  /** How far down the log it begins */
  offset: number
  /** How far into it the view begins */
  depth: number
}

export function ChatLog({ logRef, messages, selfId }: ChatLogProps) {
  // Someone reading further up is left alone until they come back down.
  const [isAtBottom, setIsAtBottom] = useState(true)
  const placeRef = useRef<Place | null>(null)
  // Where the log has come to since then, which does not count yet
  const nextPlaceRef = useRef<Place | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const lastId = messages.at(-1)?.id
  // The button goes away as soon as the end is in view, however the reader has got there.
  const focusProps = useLostFocus(() => logRef.current?.focus())

  const acceptPlace = () => {
    const place = nextPlaceRef.current
    if (!place) return
    placeRef.current = place
    nextPlaceRef.current = null
    setIsAtBottom(place.isAtBottom)
  }

  /** Notes where the log has come to. That counts in a moment, unless another size comes first. */
  const notePlace = (delay?: number) => {
    if (logRef.current) nextPlaceRef.current = findPlace(logRef.current)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(acceptPlace, delay)
  }

  /** Leads everyone back to where they were: to the end, or to the message they were reading. */
  const keepPlace = () => {
    const log = logRef.current
    if (!log) return
    const place = placeRef.current
    if (!place || place.isAtBottom) {
      log.scrollTop = log.scrollHeight
    } else if (place.message?.isConnected) {
      const { offsetTop } = place.message
      // If nothing has moved, the log is left alone, because even a scroll by nothing could stop one
      // under way.
      if (offsetTop !== place.offset || nextPlaceRef.current) {
        log.scrollTop = offsetTop + place.depth
      }
      place.offset = offsetTop
    } else {
      // The message itself had to go, so the next one takes its part.
      notePlace()
    }
  }

  const goToEnd = () => {
    placeRef.current = null
    setIsAtBottom(true)
    keepPlace()
  }

  // A log of another size can scroll by itself, and Safari reports that before the size. So a scroll
  // counts only after the observer below had the chance to lead everyone back.
  const handleScroll = () => notePlace()

  useLayoutEffect(() => {
    // A scroll that still waits was the reader's. The observer would have undone any other by now.
    acceptPlace()
    // The oldest messages make room for new ones. Where the log is now does not matter here, because
    // the browser may have scrolled it for another size and not have reported that yet.
    keepPlace()
  }, [lastId])

  useEffect(() => {
    const log = logRef.current
    if (!log) return
    // In a window of another size, or on a phone that has been turned, lines break elsewhere, and the
    // end can come into view or leave it.
    const observer = new ResizeObserver(() => {
      keepPlace()
      notePlace(SETTLED_MS)
    })
    observer.observe(log)
    return () => observer.disconnect()
  }, [logRef])

  return (
    <div className="relative min-h-0 grow" {...focusProps}>
      <div
        ref={logRef}
        role="log"
        aria-label="聊天记录"
        tabIndex={0}
        className="chat-log flex h-full flex-col gap-2 overflow-y-auto overscroll-contain px-4 -outline-offset-2"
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
          className="chat-log-end absolute left-1/2 -translate-x-1/2 bg-popover text-xs"
          onClick={goToEnd}
        >
          <ArrowDown /> 回到最新消息
        </Button>
      )}
    </div>
  )
}

function findPlace(log: HTMLElement): Place {
  const { scrollTop, scrollHeight, clientHeight } = log
  const message = Array.from(log.children)
    .filter(child => child instanceof HTMLElement)
    .find(child => child.offsetTop + child.offsetHeight > scrollTop)
  const offset = message?.offsetTop ?? 0
  return {
    isAtBottom: scrollHeight - scrollTop - clientHeight < BOTTOM_TOLERANCE_PX,
    message,
    offset,
    depth: scrollTop - offset
  }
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
          isOwn ? 'bg-secondary' : 'chat-bubble-other'
        )}
      >
        {message.text}
      </p>
    </div>
  )
})
