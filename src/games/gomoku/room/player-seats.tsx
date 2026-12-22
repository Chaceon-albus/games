import { WifiOff } from 'lucide-react'
import { cn } from '@/lib/utils'
import { StoneDisc } from '../board/stone'
import type { GameStage, GameView, SeatView } from '../client/view'

/** Both players, always this one first, so that nobody has to look for their own side. */
export function PlayerSeats({ view }: { view: GameView }) {
  const { stage, turn, host, opponent } = view
  const seats = opponent?.isSelf ? [opponent, host] : [host, opponent]

  return (
    <ul aria-label="对局双方" className="room-players">
      {seats.map((seat, index) =>
        seat ? (
          <PlayerSeat
            key={seat.id}
            seat={seat}
            stage={stage}
            isActive={stage === 'playing' && seat.color === turn}
          />
        ) : (
          <li key={`empty ${index}`} className="room-seat">
            <StoneDisc color={null} />
            <p className="text-sm text-muted-foreground">等待加入…</p>
          </li>
        )
      )}
    </ul>
  )
}

interface PlayerSeatProps {
  seat: SeatView
  stage: GameStage
  isActive: boolean
}

function PlayerSeat({ seat, stage, isActive }: PlayerSeatProps) {
  return (
    <li className={cn('room-seat', isActive && 'room-seat-active')}>
      <StoneDisc color={seat.color} />
      <div className="min-w-0 grow">
        <p className="flex items-baseline gap-1.5 text-sm font-medium">
          <span className="truncate" title={seat.name}>
            {seat.name}
          </span>
          {seat.isSelf && <span className="shrink-0 text-xs font-normal text-primary">我</span>}
        </p>
        {/* What does not fit on a phone wraps out of sight as a whole, the least important part first. */}
        <p className="flex h-5 flex-wrap overflow-hidden text-xs whitespace-pre text-muted-foreground">
          <span>{colorLabel(seat, stage)}</span>
          <SeatState seat={seat} stage={stage} isActive={isActive} />
          {seat.role === 'host' && <span> · 房主</span>}
        </p>
      </div>
    </li>
  )
}

function colorLabel({ color }: SeatView, stage: GameStage): string {
  if (color) return color === 'black' ? '执黑' : '执白'
  return stage === 'ended' ? '新加入' : '随机'
}

function SeatState({ seat, stage, isActive }: PlayerSeatProps) {
  if (seat.isOffline) {
    return (
      <span className="text-destructive">
        {' · '}
        <WifiOff aria-hidden className="mb-0.5 inline size-3.5" /> 离线
      </span>
    )
  }
  if (stage === 'playing') return isActive && <span className="text-primary"> · 落子中</span>
  return seat.isReady ? <span className="text-primary"> · 已准备</span> : <span> · 未准备</span>
}
