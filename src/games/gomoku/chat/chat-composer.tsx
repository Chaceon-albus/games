import { CHAT_MAX_LENGTH } from '@shared/gomoku/limits'
import { SendHorizontal } from 'lucide-react'
import { useId, type Dispatch, type SetStateAction, type SubmitEvent } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { cn } from '@/lib/utils'
import { useGomokuClient, useGomokuState } from '../client/react'
import { reportFailure } from '../errors'
import { useIsBlocked } from '../use-can-act'

/** From here on the player sees how much room is left. */
const COUNT_FROM = CHAT_MAX_LENGTH * 0.8

interface ChatComposerProps {
  draft: string
  setDraft: Dispatch<SetStateAction<string>>
}

export function ChatComposer({ draft, setDraft }: ChatComposerProps) {
  const client = useGomokuClient()
  const isMuted = useGomokuState(state => state.room?.config.disableChat ?? false)
  const isSpectator = useGomokuState(state => state.room?.self.role === 'spectator')
  const isBlocked = useIsBlocked('send_chat')
  const countId = useId()

  const isClosed = isMuted || isSpectator
  const message = isClosed ? '' : draft.trim()
  // Characters rather than UTF-16 units, as in the schema of the protocol
  const length = Array.from(message).length
  const isTooLong = length > CHAT_MAX_LENGTH

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault()
    const isSent = await reportFailure(client.sendChat(message))
    // Whatever was typed in the meantime stays.
    if (isSent) setDraft(current => (current === draft ? '' : current))
  }

  return (
    <form className="@container mx-3 mb-3" onSubmit={handleSubmit}>
      <p role="status" className="sr-only">
        {isTooLong && `消息最多 ${CHAT_MAX_LENGTH} 个字`}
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
          placeholder={isMuted ? '房间已禁用聊天' : isSpectator ? '观棋不语真君子' : '说点什么'}
          disabled={isClosed}
          autoComplete="off"
          enterKeyHint="send"
          value={isClosed ? '' : draft}
          onChange={event => setDraft(event.target.value)}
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
            label="发送"
            className="size-9 pointer-coarse:size-10"
            blocked={isBlocked || !message || isTooLong}
          >
            <SendHorizontal />
          </IconButton>
        )}
      </div>
    </form>
  )
}
