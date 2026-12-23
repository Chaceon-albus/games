import { Check, Copy } from 'lucide-react'
import { IconButton } from '@/components/ui/icon-button'
import { useCopyRoomNumber } from './use-copy-room-number'

export function CopyRoomNumber({ roomId }: { roomId: string }) {
  const { isCopied, copy } = useCopyRoomNumber(roomId)
  return (
    <IconButton label={isCopied ? '已复制' : '复制房间号'} onClick={() => void copy()}>
      {isCopied ? <Check className="text-primary" /> : <Copy />}
    </IconButton>
  )
}
