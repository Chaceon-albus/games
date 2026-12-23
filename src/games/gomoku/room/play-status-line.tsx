import { coordName } from '../board/coordinates'
import { StoneDisc } from '../board/stone'
import { COLOR_NAMES, type LastMove, type PlayStatus } from './play-status'

/** Always two lines, so that nothing moves when they change. */
export function PlayStatusLine({ title, detail }: PlayStatus) {
  return (
    <div role="status" aria-atomic className="room-status">
      <p className="room-status-title truncate text-lg/6.5 font-semibold transition-colors duration-200 sm:text-xl/7">
        {title}
      </p>
      <p
        className="room-status-detail truncate text-sm/5.5 text-muted-foreground"
        title={typeof detail === 'string' ? detail : undefined}
      >
        <Detail detail={detail} />
      </p>
    </div>
  )
}

interface PlayStatusSummaryProps extends PlayStatus {
  /** Something waits for this player. */
  needsPlayer: boolean
}

/** One line for where the state of play is covered. Only screen readers get the rest as well. */
export function PlayStatusSummary({ title, detail, needsPlayer }: PlayStatusSummaryProps) {
  return (
    <p
      role="status"
      aria-atomic
      data-needs-player={needsPlayer || undefined}
      className="grow truncate text-sm text-muted-foreground transition-colors duration-200 data-needs-player:font-medium data-needs-player:text-primary"
    >
      {title}
      <span className="sr-only">
        ，<Detail detail={detail} />
      </span>
    </p>
  )
}

function Detail({ detail }: Pick<PlayStatus, 'detail'>) {
  return typeof detail === 'string' ? detail : <LastMoveLine move={detail} />
}

/** Drawn with its stone, so that the eye finds it on the board as well. */
function LastMoveLine({ move }: { move: LastMove }) {
  return (
    <span className="flex items-center justify-center gap-1.5 tabular-nums">
      <span>第 {move.number} 手</span>
      <StoneDisc color={move.player} className="size-[1.2em]" />
      <span className="sr-only">{COLOR_NAMES[move.player]}方</span>
      <strong className="font-semibold text-foreground">{coordName(move)}</strong>
    </span>
  )
}
