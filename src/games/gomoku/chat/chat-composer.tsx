import { CHAT_MAX_LENGTH, SLOW_CHAT_PACE } from '@shared/gomoku/limits'
import { chatPace, nextAllowedAt } from '@shared/gomoku/pace'
import { SendHorizontal } from 'lucide-react'
import { useEffect, useId, type SubmitEvent } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { cn } from '@/lib/utils'
import { useGomokuClient, useGomokuState } from '../client/react'
import type { GomokuState } from '../client/types'
import { reportFailure } from '../errors'
import { useCountdown } from '../room/use-countdown'
import { useIsBlocked } from '../use-can-act'
import type { Draft } from './use-draft'

/** From here on the player sees how much room is left. */
const COUNT_FROM = CHAT_MAX_LENGTH * 0.8

function describeField({ room }: GomokuState): string {
  if (room?.config.disableChat) return '房间已禁用聊天'
  if (room?.self.role === 'spectator') return '观棋不语真君子'
  if (room?.config.slowChat) return `慢速聊天，每 ${SLOW_CHAT_PACE.intervalMs / 1_000} 秒一条`
  return '说点什么'
}

/** When the server will take the next message of this player. */
function chatReadyAt({ room, chatBusyUntil }: GomokuState): number | null {
  return room && chatBusyUntil && nextAllowedAt(chatBusyUntil, chatPace(room.config))
}

export function ChatComposer({ draft }: { draft: Draft }) {
  const { text, setText, setUnsent, setIsComposing } = draft
  const client = useGomokuClient()
  const isMuted = useGomokuState(state => state.room?.config.disableChat ?? false)
  const isSpectator = useGomokuState(state => state.room?.self.role === 'spectator')
  const placeholder = useGomokuState(describeField)
  const cooldown = useCountdown(useGomokuState(chatReadyAt))
  const isBlocked = useIsBlocked('send_chat')
  const countId = useId()

  const isClosed = isMuted || isSpectator
  const isWaiting = !isClosed && cooldown > 0
  const message = isClosed ? '' : text.trim()
  // Characters rather than UTF-16 units, as in the schema of the protocol
  const length = Array.from(message).length
  const isTooLong = length > CHAT_MAX_LENGTH

  // A field that closes or goes away cuts off an input method, and no event has to say so.
  useEffect(() => () => setIsComposing(false), [isClosed, setIsComposing])

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault()
    // Free for the next message before the server has answered this one
    setText('')
    // Chrome does not report that this ends a composition.
    setIsComposing(false)
    const isSent = await reportFailure(client.sendChat(message))
    if (!isSent) setUnsent(text)
  }

  return (
    <form className="@container mx-3 mb-3" onSubmit={handleSubmit}>
      <p role="status" className="sr-only">
        {isTooLong ? `消息最多 ${CHAT_MAX_LENGTH} 个字` : isWaiting && '稍等几秒才能发送下一条消息'}
      </p>
      {/* The frame shows the focus of the field in it. */}
      <div
        className={cn(
          'flex flex-wrap items-center rounded-lg border border-button-border p-1 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-0',
          isClosed ? 'border-dashed' : 'bg-card'
        )}
      >
        <input
          aria-label="聊天消息"
          aria-describedby={length >= COUNT_FROM ? countId : undefined}
          aria-invalid={isTooLong || undefined}
          className="h-9 min-w-0 grow basis-0 bg-transparent px-2.5 text-sm outline-none placeholder:text-muted-foreground pointer-coarse:h-10 pointer-coarse:text-base"
          placeholder={placeholder}
          disabled={isClosed}
          autoComplete="off"
          enterKeyHint="send"
          value={isClosed ? '' : text}
          onChange={event => setText(event.target.value)}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={() => setIsComposing(false)}
        />
        {/* A narrow field has only room for it above the text. */}
        {length >= COUNT_FROM && (
          <p
            id={countId}
            className={cn(
              'order-first basis-full px-1.5 text-right text-xs tabular-nums @3xs:order-none @3xs:basis-auto',
              isTooLong ? 'text-destructive' : 'text-muted-foreground'
            )}
          >
            {length}/{CHAT_MAX_LENGTH}
          </p>
        )}
        {!isClosed && (
          <IconButton
            type="submit"
            label={isWaiting ? `发送（${cooldown} 秒后）` : '发送'}
            className={cn(
              'size-9 pointer-coarse:size-10',
              isWaiting && 'text-xs text-muted-foreground tabular-nums aria-disabled:opacity-100'
            )}
            blocked={isBlocked || isWaiting || !message || isTooLong}
          >
            {isWaiting ? `${cooldown}s` : <SendHorizontal />}
          </IconButton>
        )}
      </div>
    </form>
  )
}
