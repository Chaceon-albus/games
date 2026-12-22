import { CHAT_MAX_LENGTH } from '@shared/gomoku/limits'
import { SendHorizontal } from 'lucide-react'
import { useId, type Dispatch, type SetStateAction, type SubmitEvent } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { cn } from '@/lib/utils'
import { useGomokuClient, useGomokuState } from '../client/react'
import { reportFailure } from '../errors'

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
  const isBlocked = useGomokuState(
    state => state.connection.status !== 'synced' || state.pendingActions.has('send_chat')
  )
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
    <form className="flex items-center gap-1 border-t p-2" onSubmit={handleSubmit}>
      <div className="relative min-w-0 grow">
        {/* Always keeps room for the count. Otherwise the end of a pasted text would slip under it. */}
        <input
          aria-label="聊天消息"
          aria-describedby={length >= COUNT_FROM ? countId : undefined}
          aria-invalid={isTooLong || undefined}
          className="h-10 w-full rounded-lg bg-transparent pr-16 pl-2 text-sm -outline-offset-2 placeholder:text-muted-foreground pointer-coarse:text-base"
          placeholder={isMuted ? '房间已禁用聊天' : isSpectator ? '观棋不语真君子' : '说点什么'}
          disabled={isClosed}
          autoComplete="off"
          enterKeyHint="send"
          value={isClosed ? '' : draft}
          onChange={event => setDraft(event.target.value)}
        />
        {length >= COUNT_FROM && (
          <span
            id={countId}
            className={cn(
              'pointer-events-none absolute inset-y-0 right-2 flex items-center text-xs tabular-nums',
              isTooLong ? 'text-destructive' : 'text-muted-foreground'
            )}
          >
            {length}/{CHAT_MAX_LENGTH}
          </span>
        )}
      </div>
      <p role="status" className="sr-only">
        {isTooLong && `消息最多 ${CHAT_MAX_LENGTH} 个字`}
      </p>
      {!isClosed && (
        <IconButton type="submit" label="发送" blocked={isBlocked || !message || isTooLong}>
          <SendHorizontal />
        </IconButton>
      )}
    </form>
  )
}
