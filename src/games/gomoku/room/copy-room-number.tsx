import { Check, Copy } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { IconButton } from '@/components/ui/icon-button'

const CONFIRMATION_MS = 2_000

export function CopyRoomNumber({ roomId }: { roomId: string }) {
  const [isCopied, setIsCopied] = useState(false)

  useEffect(() => {
    if (!isCopied) return
    const timer = setTimeout(() => setIsCopied(false), CONFIRMATION_MS)
    return () => clearTimeout(timer)
  }, [isCopied])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(roomId)
      setIsCopied(true)
    } catch {
      toast.error(`无法访问剪贴板，请手动复制房间号 ${roomId}`)
    }
  }

  return (
    <IconButton label={isCopied ? '已复制' : '复制房间号'} onClick={copy}>
      {isCopied ? <Check className="text-primary" /> : <Copy />}
    </IconButton>
  )
}
