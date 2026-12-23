import { useEffect, useState } from 'react'
import { toast } from 'sonner'

const CONFIRMATION_MS = 2_000

/** Copies the number that brings somebody else into the room. For a moment it tells that it did. */
export function useCopyRoomNumber(roomId: string) {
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

  return { isCopied, copy }
}
