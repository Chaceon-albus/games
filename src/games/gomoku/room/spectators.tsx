import type { PlayerView } from '@shared/gomoku/protocol'
import { Eye } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

/** One quiet line. The full list opens on demand, since a room can hold 256 spectators. */
export function Spectators({ spectators, selfId }: { spectators: PlayerView[]; selfId: string }) {
  if (spectators.length === 0) {
    return (
      <p className="flex h-10 shrink-0 items-center gap-2 border-b px-4 text-xs text-muted-foreground">
        <Eye aria-hidden className="size-4" />
        暂无观战人员
      </p>
    )
  }

  return (
    <Popover>
      <PopoverTrigger className="flex h-10 w-full shrink-0 items-center gap-2 border-b px-4 text-xs text-muted-foreground -outline-offset-2 transition-colors duration-150 hover:bg-accent aria-expanded:bg-accent">
        <Eye aria-hidden className="size-4 shrink-0" />
        <span className="shrink-0">观战 {spectators.length} 人</span>
        <span className="truncate">{spectators.map(({ name }) => name).join('、')}</span>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="观战名单" className="max-h-64 w-60 py-3">
        <ul className="space-y-1.5">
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
