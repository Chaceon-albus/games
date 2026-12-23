import type { ChatMessage } from '@shared/gomoku/protocol'
import { MessageCircle, X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import type { ReactNode } from 'react'
import { IconButton } from '@/components/ui/icon-button'

interface ChatSheetProps {
  isOpen: boolean
  onOpenChange: (isOpen: boolean) => void
  lastMessage: ChatMessage | undefined
  unreadCount: number
  /** The state of play stays readable while the chat covers the board. */
  playTitle: string
  children: ReactNode
}

/** The chat on small screens: one line with the latest message that opens the rest. */
export function ChatSheet({
  isOpen,
  onOpenChange,
  lastMessage,
  unreadCount,
  playTitle,
  children
}: ChatSheetProps) {
  return (
    <Dialog.Root open={isOpen} onOpenChange={onOpenChange}>
      <Dialog.Trigger
        aria-label={unreadCount > 0 ? `聊天，${unreadCount} 条未读` : '聊天'}
        className="room-chat-bar"
      >
        <MessageCircle aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="grow truncate text-left text-sm text-muted-foreground">
          {lastMessage ? preview(lastMessage) : '聊天'}
        </span>
        {unreadCount > 0 && (
          <span className="min-w-6 shrink-0 rounded-full bg-action px-1.5 text-center text-xs text-action-foreground">
            {unreadCount > 99 ? '99+' : unreadCount}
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
        >
          <div className="flex items-center gap-3 border-b py-1 pr-2 pl-4">
            <Dialog.Title className="text-sm font-semibold">聊天</Dialog.Title>
            <p className="grow truncate text-sm text-muted-foreground">{playTitle}</p>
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
