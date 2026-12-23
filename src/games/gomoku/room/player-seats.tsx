import { Check, Copy, UserPlus, WifiOff } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { StoneBowl } from '../board/bowl'
import type { GameStage, GameView, MatchResult, SeatView } from '../client/view'
import type { ActionFocus } from './use-action-focus'
import { useCopyRoomNumber } from './use-copy-room-number'
import './player-seats.css'

interface PlayerSeatsProps {
  view: GameView
  roomId: string
  focusProps: ActionFocus['focusProps']
}

/**
 * This player always on the left and the opponent on the right, whatever the colours are. Everybody
 * else sees the host on the left.
 */
export function PlayerSeats({ view, roomId, focusProps }: PlayerSeatsProps) {
  const { stage, turn, host, opponent, result } = view
  const seats = opponent?.isSelf ? [opponent, host] : [host, opponent]

  return (
    <ul role="list" aria-label="对局双方" className="room-players" {...focusProps}>
      {seats.map((seat, index) =>
        seat ? (
          <PlayerSeat
            key={seat.id}
            seat={seat}
            stage={stage}
            isOnTurn={stage === 'playing' && seat.color === turn}
            seal={sealFor(seat, result)}
          />
        ) : (
          <li key={`empty ${index}`} className="room-seat">
            {view.selfRole === 'spectator' ? (
              <VacantSeat>还没有对手</VacantSeat>
            ) : (
              <Invitation roomId={roomId} />
            )}
          </li>
        )
      )}
    </ul>
  )
}

/** How the match ended for whoever sits there. A defeat is not stamped on anybody. */
function sealFor({ color }: SeatView, result: MatchResult | null): string | null {
  if (!result || !color) return null
  if (result.winner === 'draw') return '和'
  return result.winner === color ? '胜' : null
}

interface PlayerSeatProps {
  seat: SeatView
  stage: GameStage
  isOnTurn: boolean
  seal: string | null
}

function PlayerSeat({ seat, stage, isOnTurn, seal }: PlayerSeatProps) {
  return (
    <li className="room-seat" data-turn={isOnTurn ? (seat.isSelf ? 'self' : 'other') : undefined}>
      <span className="room-seat-bowl">
        <StoneBowl color={seat.color} className={cn('size-full', seat.isOffline && 'opacity-45')} />
        {seal && <span className="room-seal">{seal}</span>}
        <Badge seat={seat} stage={stage} />
      </span>
      <div className="room-seat-text">
        <p className="room-seat-name">
          <span className="truncate" title={seat.name}>
            {seat.name}
          </span>
          {seat.isSelf && (
            <span className="shrink-0 rounded-[0.3125rem] border border-button-border px-[0.3125rem] text-[0.6875rem]/4.25 font-medium text-muted-foreground">
              我
            </span>
          )}
        </p>
        <p className="h-5 truncate text-xs text-muted-foreground">
          {factsAbout(seat, stage).map(({ text, className }, index) => (
            <span key={text} className={className}>
              {index > 0 && ' · '}
              {text}
            </span>
          ))}
        </p>
      </div>
    </li>
  )
}

/** For the eye only. The line below the name says the same. */
function Badge({ seat, stage }: { seat: SeatView; stage: GameStage }) {
  if (seat.isOffline) {
    return (
      <span className="room-badge" data-offline>
        <WifiOff aria-hidden />
      </span>
    )
  }
  if (stage === 'playing' || !seat.isReady) return null
  return (
    <span className="room-badge">
      <Check aria-hidden />
    </span>
  )
}

interface Fact {
  text: string
  className?: string
}

/** The most important first, since a narrow line loses its end. */
function factsAbout({ color, role, isReady, isOffline }: SeatView, stage: GameStage): Fact[] {
  const facts: Fact[] = []
  if (color) facts.push({ text: color === 'black' ? '执黑' : '执白' })
  // The match on the board was played by others.
  else if (stage === 'ended') facts.push({ text: '新加入' })

  if (isOffline) facts.push({ text: '已离线', className: 'text-destructive' })
  else if (stage !== 'playing' && isReady) facts.push({ text: '已准备', className: 'text-primary' })
  else if (stage !== 'playing') facts.push({ text: '未准备' })

  if (role === 'host') facts.push({ text: '房主', className: 'room-seat-host' })
  return facts
}

/** Alone in a room, the next step is to bring somebody else in. */
function Invitation({ roomId }: { roomId: string }) {
  const { isCopied, copy } = useCopyRoomNumber(roomId)
  return (
    <button type="button" className="room-invite group" onClick={() => void copy()}>
      <VacantSeat icon={isCopied ? <Check aria-hidden /> : <UserPlus aria-hidden />}>
        <span className="flex items-center gap-1 font-medium text-primary underline-offset-4 group-hover:underline">
          {isCopied ? '已复制房间号' : '复制房间号'}
          {!isCopied && <Copy aria-hidden className="size-3.5" />}
        </span>
      </VacantSeat>
    </button>
  )
}

function VacantSeat({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <>
      <span className="room-seat-bowl">
        <span className="room-seat-vacant">{icon}</span>
      </span>
      <span className="room-seat-text">
        <span className="room-seat-name">
          <span className="font-medium text-muted-foreground">虚位以待</span>
        </span>
        <span className="block h-5 truncate text-xs text-muted-foreground">{children}</span>
      </span>
    </>
  )
}
