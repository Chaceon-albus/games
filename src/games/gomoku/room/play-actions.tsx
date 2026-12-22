import type { ClientAction, RoomStateView } from '@shared/gomoku/protocol'
import type { RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { coordName } from '../board/coordinates'
import type { StonePlacement } from '../board/use-stone-placement'
import { useGomokuClient, useGomokuState } from '../client/react'
import type { GameView } from '../client/view'
import { reportFailure } from '../errors'
import { isAskedToRetract, otherSeat, ownMatchId, selfSeat } from './play-status'
import { useActionFocus } from './use-action-focus'
import { useCountdown } from './use-countdown'
import { useMatchConfirmation } from './use-match-confirmation'

interface PlayActionsProps {
  room: RoomStateView
  view: GameView
  placement: StonePlacement
  gridRef: RefObject<HTMLElement | null>
}

/** What this person can do now, in one row that keeps its height in every stage. */
export function PlayActions({ room, view, placement, gridRef }: PlayActionsProps) {
  const client = useGomokuClient()
  const { rowProps, moveFocusOn } = useActionFocus(gridRef)
  // Lives out here, since a retract request takes the button away but not the question.
  const [isResigning, setIsResigning] = useMatchConfirmation(ownMatchId(room, view))

  return (
    <>
      <div role="group" aria-label="对局操作" className="room-actions" {...rowProps}>
        <StageActions
          room={room}
          view={view}
          placement={placement}
          onResign={() => setIsResigning(true)}
        />
      </div>
      <ConfirmDialog
        open={isResigning}
        onOpenChange={setIsResigning}
        title="确认认输吗？"
        description="认输后将直接判定对方获得本局胜利。"
        cancelLabel="继续对局"
        confirmLabel="确认认输"
        onConfirm={() => void reportFailure(client.resign())}
        onFocusLost={moveFocusOn}
      />
    </>
  )
}

interface StageActionsProps extends Omit<PlayActionsProps, 'gridRef'> {
  onResign: () => void
}

function StageActions({ room, view, placement, onResign }: StageActionsProps) {
  if (view.selfRole === 'spectator') return <SpectatorActions view={view} />
  if (view.stage !== 'playing') return <ReadyButton view={view} />
  return (
    <>
      {placement.needsConfirm && (
        <Button blocked={!placement.draft} onClick={placement.confirm}>
          落子{placement.draft && ` ${coordName(placement.draft)}`}
        </Button>
      )}
      {isAskedToRetract(room, view) ? (
        <RetractAnswer />
      ) : (
        <>
          <RetractButton room={room} />
          <ResignButton onClick={onResign} />
        </>
      )}
    </>
  )
}

function SpectatorActions({ view }: { view: GameView }) {
  const client = useGomokuClient()
  const isBlocked = useIsBlocked('claim_seat')

  if (view.isSeatOpen) {
    return (
      <Button blocked={isBlocked} onClick={() => void reportFailure(client.claimSeat())}>
        加入对局
      </Button>
    )
  }
  return (
    <p className="self-center text-sm text-muted-foreground">
      观战中
      {view.queuePosition !== null && ` · 自动补位队列第 ${view.queuePosition} 位`}
    </p>
  )
}

function ReadyButton({ view }: { view: GameView }) {
  const client = useGomokuClient()
  const isBlocked = useIsBlocked('toggle_ready')
  const isReady = selfSeat(view)?.isReady ?? false
  // Somebody seated after a match has not played it, although it is still on the board.
  const hasPlayed = view.result !== null && view.result.outcome !== 'watched'
  const isRematch = hasPlayed && otherSeat(view) !== null

  return (
    <Button
      variant={isReady ? 'outline' : 'primary'}
      blocked={isBlocked}
      onClick={() => void reportFailure(client.setReady(!isReady))}
    >
      {isReady ? '取消准备' : isRematch ? '再来一局' : '准备'}
    </Button>
  )
}

/**
 * Takes the place of the usual two buttons while the opponent waits for an answer. Refusing comes
 * first: a click that was meant for the player's own retract request then costs nothing, whereas an
 * agreement would take back a stone.
 */
function RetractAnswer() {
  const client = useGomokuClient()
  const isBlocked = useIsBlocked('retract_respond')
  const answer = (agree: boolean) => void reportFailure(client.respondRetract(agree))

  return (
    <>
      <Button variant="outline" blocked={isBlocked} onClick={() => answer(false)}>
        拒绝
      </Button>
      <Button blocked={isBlocked} onClick={() => answer(true)}>
        同意悔棋
      </Button>
    </>
  )
}

function RetractButton({ room }: { room: RoomStateView }) {
  const client = useGomokuClient()
  const isBlocked = useIsBlocked('request_retract')
  const cooldown = useCountdown(useGomokuState(state => state.retractReadyAt))
  const isUnavailable = room.history.length === 0 || room.retractPending || cooldown > 0

  return (
    <Button
      variant="outline"
      blocked={isBlocked || isUnavailable}
      onClick={() => void reportFailure(client.requestRetract())}
    >
      悔棋{cooldown > 0 && ` (${cooldown}s)`}
    </Button>
  )
}

function ResignButton({ onClick }: { onClick: () => void }) {
  const isBlocked = useIsBlocked('resign')
  return (
    <Button variant="outline" className="text-destructive" blocked={isBlocked} onClick={onClick}>
      认输
    </Button>
  )
}

/** Room actions need a live connection, and only one of a kind runs at a time. */
function useIsBlocked(action: ClientAction): boolean {
  return useGomokuState(
    state => state.connection.status !== 'synced' || state.pendingActions.has(action)
  )
}
