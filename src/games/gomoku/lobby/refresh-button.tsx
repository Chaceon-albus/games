import { Check, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useGomokuClient, useGomokuState } from '../client/react'
import { reportFailure } from '../errors'

/** The arrows turn once at least. Most answers come too fast to see that there was a request. */
const TURN_MS = 700
const CONFIRMATION_MS = 2_000

const LABELS = { ready: '刷新列表', refreshing: '正在刷新', refreshed: '已是最新' }

/**
 * Asks for the list of rooms at once. The page also does so by itself every few seconds, so a click
 * often changes nothing there. The button itself shows that it has worked, and so does the next one.
 */
export function RefreshButton() {
  const client = useGomokuClient()
  const isConnected = useGomokuState(state => state.connection.status === 'synced')
  const roomCount = useGomokuState(state => state.rooms?.length ?? 0)
  const [progress, setProgress] = useState<keyof typeof LABELS>('ready')
  const stage = isConnected ? progress : 'ready'

  useEffect(() => {
    if (progress !== 'refreshed') return
    const timer = setTimeout(() => setProgress('ready'), CONFIRMATION_MS)
    return () => clearTimeout(timer)
  }, [progress])

  const refresh = async () => {
    setProgress('refreshing')
    const turn = new Promise(resolve => setTimeout(resolve, TURN_MS))
    const [isRefreshed] = await Promise.all([reportFailure(client.refreshRooms()), turn])
    setProgress(isRefreshed ? 'refreshed' : 'ready')
  }

  return (
    <>
      <Button
        variant="ghost"
        className={cn(
          '-mr-3 px-3 text-muted-foreground',
          stage === 'refreshing' && 'hover:bg-accent aria-disabled:opacity-100'
        )}
        blocked={!isConnected || stage === 'refreshing'}
        onClick={() => void refresh()}
      >
        {stage === 'refreshed' ? (
          <Check className="animate-in text-primary duration-200 fade-in-0 zoom-in-50" />
        ) : (
          <RefreshCw
            className={cn(
              stage === 'refreshing' && 'motion-safe:animate-[spin_700ms_ease-in-out_infinite]'
            )}
          />
        )}
        {LABELS[stage]}
      </Button>
      <span aria-live="polite" className="sr-only">
        {stage === 'refreshed' && `房间列表已刷新，共 ${roomCount} 个房间`}
      </span>
    </>
  )
}
