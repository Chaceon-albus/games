import type { PlayerView } from '@shared/gomoku/protocol'
import { Eye } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

/** How many people watch, if any. The list opens on demand, since a room can hold 256 of them. */
export function Spectators({ spectators, selfId }: { spectators: PlayerView[]; selfId: string }) {
  if (spectators.length === 0) return null

  return (
    <Popover>
      <PopoverTrigger className="flex h-8 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors duration-150 hover:bg-accent aria-expanded:bg-accent pointer-coarse:h-10">
        <Eye aria-hidden className="size-4 shrink-0" />
        {spectators.length} 人观战
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="观战名单" className="max-h-64 w-60 py-3">
        <ul role="list" className="space-y-1.5">
          {spectators.map(({ id, name, isOffline }) => (
            <li key={id} className={cn('flex gap-1.5', isOffline && 'text-muted-foreground')}>
              <span className="truncate">{name}</span>
              {id === selfId && <span className="shrink-0 text-xs text-primary">我</span>}
              {isOffline && <span className="shrink-0 text-xs">离线</span>}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
