import type { RoomStateView } from '@shared/gomoku/protocol'
import { useMemo, useRef, useState } from 'react'
import { ThemeMenu } from '@/components/theme-menu'
import { useMediaQuery } from '@/hooks/use-media-query'
import { cn } from '@/lib/utils'
import { Board } from '../board/board'
import { useStonePlacement } from '../board/use-stone-placement'
import { RoomChat } from '../chat/room-chat'
import { useGomokuEvents, useGomokuState } from '../client/react'
import { deriveGameView } from '../client/view'
import { ConnectionNotice } from '../connection-notice'
import { useCanAct } from '../use-can-act'
import { CopyRoomNumber } from './copy-room-number'
import { LeaveButton } from './leave-button'
import { PlayActions } from './play-actions'
import { describePlay, LEAVING, ownMatchId, type PlayStatus } from './play-status'
import { PlayerSeats } from './player-seats'
import { RoomSettings } from './room-settings'
import { useTurnTitle } from './use-turn-title'
import './room.css'

// The same condition that puts the panel beside the board in room.css
const HAS_SIDE_PANEL = '(min-width: 64rem) and (min-height: 37.51rem)'

export function Room({ room }: { room: RoomStateView }) {
  const view = useMemo(() => deriveGameView(room), [room])
  const placement = useStonePlacement(room, view)
  const gridRef = useRef<HTMLDivElement>(null)
  const hasSidePanel = useMediaQuery(HAS_SIDE_PANEL)
  const isLeaving = useGomokuState(state => state.pendingActions.has('leave_room'))
  const status = isLeaving ? LEAVING : describePlay(room, view)
  // Nothing should call for a player who cannot act.
  const canAct = useCanAct()
  const needsPlayer = status.needsPlayer && canAct
  useTurnTitle(needsPlayer ? status.title : null)

  // The end of a match is played for those who are there, not after a reload or a reconnect.
  const [justEnded, setJustEnded] = useState<string | null>()
  useGomokuEvents(({ type }) => {
    if (type === 'match_ended') setJustEnded(room.matchId)
  })

  return (
    <div className="room">
      <div className="room-layout">
        <RoomHeader room={room} matchId={ownMatchId(room, view)} />
        <main className="room-main">
          <ConnectionNotice
            className={cn('room-notice', isLeaving && !hasSidePanel && 'room-notice-below-title')}
          />
          <PlayerSeats view={view} />
          <PlayStatusLine status={status} isActive={needsPlayer} />
          <Board
            gridRef={gridRef}
            board={view.board}
            moves={room.history}
            winningLine={room.winningLine}
            isRestored={view.stage === 'ended' && room.matchId !== justEnded}
            pendingMove={placement.pendingMove}
            draft={placement.draft}
            playColor={placement.playColor}
            onChoose={placement.choose}
          />
          <PlayActions room={room} view={view} placement={placement} gridRef={gridRef} />
          <RoomChat
            selfId={room.self.playerId}
            spectators={room.spectators}
            playTitle={status.title}
            isInline={hasSidePanel}
          />
        </main>
      </div>
    </div>
  )
}

function RoomHeader({ room, matchId }: { room: RoomStateView; matchId: string | null }) {
  return (
    <header className="room-header">
      <LeaveButton roomId={room.id} matchId={matchId} />
      <h1 className="truncate text-base font-semibold" title={room.name}>
        {room.name}
      </h1>
      <p className="ml-2 flex shrink-0 items-center text-sm text-muted-foreground tabular-nums">
        {room.id}
        <CopyRoomNumber roomId={room.id} />
      </p>
      <div className="grow" />
      <RoomSettings config={room.config} isHost={room.self.role === 'host'} />
      <ThemeMenu />
    </header>
  )
}

/** Always two lines, so that it never changes its height. */
function PlayStatusLine({ status, isActive }: { status: PlayStatus; isActive: boolean }) {
  return (
    <div role="status" aria-atomic className={cn('room-status', isActive && 'room-status-active')}>
      <StatusTitle title={status.title} />
      <p className="truncate text-xs text-muted-foreground" title={status.detail}>
        {status.detail}
      </p>
    </div>
  )
}

/** Shortens a long name inside the sentence, so that the words after it stay readable. */
function StatusTitle({ title }: { title: string }) {
  const [, before, name, after] = /^(.*【)(.+)(】.*)$/.exec(title) ?? [undefined, title, '', '']
  return (
    <p className="flex text-lg/7 font-semibold whitespace-nowrap" title={title}>
      <span className="shrink-0">{before}</span>
      <span className="truncate">{name}</span>
      <span className="shrink-0">{after}</span>
    </p>
  )
}
