import { CHAT_MAX_LENGTH } from '@shared/gomoku/limits'
import { SendHorizontal } from 'lucide-react'
import { useState, type RefObject, type SubmitEvent } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { useGomokuClient, useGomokuState } from '../client/react'
import { reportFailure } from '../errors'

interface ChatComposerProps {
  /** Survives the chat sheet closing on a phone. */
  draftRef: RefObject<string>
}

export function ChatComposer({ draftRef }: ChatComposerProps) {
  const client = useGomokuClient()
  const isMuted = useGomokuState(state => state.room?.config.disableChat ?? false)
  const isSpectator = useGomokuState(state => state.room?.self.role === 'spectator')
  const isBlocked = useGomokuState(
    state => state.connection.status !== 'synced' || state.pendingActions.has('send_chat')
  )
  const [text, setText] = useState(draftRef.current)

  const change = (value: string) => {
    draftRef.current = value
    setText(value)
  }

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault()
    const message = text.trim()
    if (!message) return
    const isSent = await reportFailure(client.sendChat(message))
    // Whatever was typed in the meantime stays.
    if (isSent && draftRef.current === text) change('')
  }

  const isClosed = isMuted || isSpectator
  return (
    <form className="flex items-center gap-1 border-t p-2" onSubmit={handleSubmit}>
      <input
        aria-label="聊天消息"
        className="h-10 min-w-0 grow rounded-lg bg-transparent px-2 text-sm -outline-offset-2 placeholder:text-muted-foreground pointer-coarse:text-base"
        placeholder={isMuted ? '房间已禁用聊天' : isSpectator ? '观棋不语真君子' : '说点什么'}
        disabled={isClosed}
        maxLength={CHAT_MAX_LENGTH}
        autoComplete="off"
        enterKeyHint="send"
        value={isClosed ? '' : text}
        onChange={event => change(event.target.value)}
      />
      {!isClosed && (
        <IconButton type="submit" label="发送" blocked={isBlocked || !text.trim()}>
          <SendHorizontal />
        </IconButton>
      )}
    </form>
  )
}
