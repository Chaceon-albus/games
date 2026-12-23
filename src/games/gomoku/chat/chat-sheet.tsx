import type { ChatMessage } from '@shared/gomoku/protocol'
import { Eye, MessageCircle, X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import type { ReactNode, RefObject } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import type { useLostFocus } from '@/hooks/use-lost-focus'
import type { PlayStatus } from '../room/play-status'
import { PlayStatusSummary } from '../room/play-status-line'

interface ChatSheetProps {
  /** The line that opens the chat. */
  barRef: RefObject<HTMLButtonElement | null>
  isOpen: boolean
  onOpenChange: (isOpen: boolean) => void
  lastMessage: ChatMessage | undefined
  unreadCount: number
  spectatorCount: number
  /** Stays readable while the chat covers the board. */
  playStatus: PlayStatus
  needsPlayer: boolean
  focusProps: ReturnType<typeof useLostFocus>
  children: ReactNode
}

/** The chat on small screens: one line with the latest message that opens the rest. */
export function ChatSheet({
  barRef,
  isOpen,
  onOpenChange,
  lastMessage,
  unreadCount,
  spectatorCount,
  playStatus,
  needsPlayer,
  focusProps,
  children
}: ChatSheetProps) {
  // The label takes the place of everything the bar shows.
  const label = ['聊天']
  if (unreadCount > 0) label.push(`${unreadCount} 条未读`)
  if (spectatorCount > 0) label.push(`${spectatorCount} 人观战`)

  return (
    <Dialog.Root open={isOpen} onOpenChange={onOpenChange}>
      <Dialog.Trigger
        ref={barRef}
        aria-label={label.join('，')}
        className="room-chat-bar flex h-12 items-center gap-2.5 border-t px-4 text-sm text-muted-foreground"
        {...focusProps}
      >
        <MessageCircle aria-hidden className="size-4 shrink-0" />
        <span className="grow truncate text-left">
          {lastMessage ? preview(lastMessage) : '聊天'}
        </span>
        {unreadCount > 0 && (
          <span className="min-w-6 shrink-0 rounded-full bg-action px-1.5 text-center text-xs text-action-foreground">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
        {spectatorCount > 0 && (
          <span className="flex shrink-0 items-center gap-1 tabular-nums">
            <Eye aria-hidden className="size-4" /> {spectatorCount}
          </span>
        )}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-scrim data-[state=open]:animate-in data-[state=open]:animation-duration-150 data-[state=open]:fade-in-0" />
        <Dialog.Content
          aria-describedby={undefined}
          className="room-chat-sheet data-[state=open]:animate-in data-[state=open]:animation-duration-200 data-[state=open]:fade-in-0"
          onOpenAutoFocus={event => {
            // Focusing the text field would open the keyboard of a phone right away.
            event.preventDefault()
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
          }}
          {...focusProps}
        >
          <div className="flex items-center gap-3 border-b py-1 pr-2 pl-4">
            <Dialog.Title className="text-sm font-semibold">聊天</Dialog.Title>
            <PlayStatusSummary {...playStatus} needsPlayer={needsPlayer} />
            <Dialog.Close asChild>
              <IconButton label="收起聊天">
                <X />
              </IconButton>
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function preview({ isSystem, senderName, text }: ChatMessage): string {
  return isSystem ? text : `${senderName}：${text}`
}
