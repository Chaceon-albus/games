import type { RoomStateView } from '@shared/gomoku/protocol'
import { useMemo, useRef, useState } from 'react'
import { ThemeMenu } from '@/components/theme-menu'
import { useMediaQuery } from '@/hooks/use-media-query'
import { Board } from '../board/board'
import { useStonePlacement } from '../board/use-stone-placement'
import { RoomChat } from '../chat/room-chat'
import { useGomokuEvents, useGomokuState } from '../client/react'
import { deriveGameView } from '../client/view'
import { ConnectionNotice } from '../connection-notice'
import { useIsBlocked } from '../use-can-act'
import { CopyRoomNumber } from './copy-room-number'
import { LeaveButton } from './leave-button'
import { PlayActions } from './play-actions'
import { describePlay, LEAVING, ownMatchId, summonsFor } from './play-status'
import { PlayStatusLine } from './play-status-line'
import { PlayerSeats } from './player-seats'
import { RoomSettings } from './room-settings'
import { useActionFocus } from './use-action-focus'
import { useTurnTitle } from './use-turn-title'
// Last, because the arrangements override what the parts of the room say about themselves
import './room.css'

// The same condition that puts a column with the chat beside the board in room.css
const HAS_SIDE_PANEL = '(width >= 64rem) and (height > 37.5rem)'

export function Room({ room }: { room: RoomStateView }) {
  const view = useMemo(() => deriveGameView(room), [room])
  const placement = useStonePlacement(room, view)
  const gridRef = useRef<HTMLDivElement>(null)
  const focus = useActionFocus(gridRef)
  const hasSidePanel = useMediaQuery(HAS_SIDE_PANEL)
  const isLeaving = useGomokuState(state => state.pendingActions.has('leave_room'))
  const status = isLeaving ? LEAVING : describePlay(room, view)
  // Nothing should call for a player who cannot act, or who has acted and waits for the server.
  const summons = summonsFor(room, view, {
    answer: !useIsBlocked('retract_respond'),
    move: placement.playColor !== null,
    start: !useIsBlocked('toggle_ready')
  })
  const needsPlayer = summons !== null
  useTurnTitle(summons)

  // The end of a match is played for those who are there, not after a reload or a reconnect.
  const [justEnded, setJustEnded] = useState<string | null>()
  useGomokuEvents(({ type }) => {
    if (type === 'match_ended') setJustEnded(room.matchId)
  })

  return (
    <div className="room">
      <div className="room-layout">
        <RoomHeader room={room} matchId={ownMatchId(room, view)} />
        <main className="room-main" data-needs-player={needsPlayer || undefined}>
          <ConnectionNotice className="room-notice" />
          <PlayerSeats view={view} roomId={room.id} focusProps={focus.focusProps} />
          <PlayStatusLine title={status.title} detail={status.detail} />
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
          <PlayActions room={room} view={view} placement={placement} focus={focus} />
          <RoomChat
            selfId={room.self.playerId}
            spectators={room.spectators}
            playStatus={status}
            needsPlayer={needsPlayer}
            isInline={hasSidePanel}
          />
        </main>
      </div>
    </div>
  )
}

function RoomHeader({ room, matchId }: { room: RoomStateView; matchId: string | null }) {
  return (
    <header className="room-header @container/header">
      <LeaveButton roomId={room.id} matchId={matchId} />
      {/* The narrowest header leaves out the name rather than the number, which others need to join.
          Enlarged text takes up more room and the buttons do not, hence the two limits. */}
      <h1
        className="truncate text-base font-semibold @max-[280px]/header:sr-only @max-[11rem]/header:sr-only @xl/header:ml-2"
        title={room.name}
      >
        {room.name}
      </h1>
      <p className="ml-2 flex shrink-0 items-center text-sm text-muted-foreground tabular-nums">
        <span className="hidden @xl/header:inline">房间号&nbsp;</span>
        {room.id}
        <CopyRoomNumber roomId={room.id} />
      </p>
      <div className="grow" />
      <RoomSettings config={room.config} isHost={room.self.role === 'host'} />
      <ThemeMenu />
    </header>
  )
}
