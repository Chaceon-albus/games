import type { Coord, Move, RoomStateView, StoneColor } from '@shared/gomoku/protocol'
import { useCallback, useMemo, useState } from 'react'
import { useGomokuClient, useGomokuState } from '../client/react'
import type { GameView } from '../client/view'
import { reportFailure } from '../errors'
import { useConfirmMoves } from '../preferences'
import { playStoneSound } from '../sound'
import { coordName, isSameCoord } from './coordinates'

export interface StonePlacement {
  /** The colour this player may place right now, null while the board takes no moves. */
  playColor: StoneColor | null
  pendingMove: Move | null
  draft: Move | null
  /** Whether a stone needs a second tap or the confirm button. */
  needsConfirm: boolean
  choose: (coord: Coord) => void
  confirm: () => void
}

export function useStonePlacement(room: RoomStateView, view: GameView): StonePlacement {
  const client = useGomokuClient()
  const isSynced = useGomokuState(state => state.connection.status === 'synced')
  const pendingCoord = useGomokuState(state => state.pendingMove)
  const [needsConfirm] = useConfirmMoves()
  const [chosen, setChosen] = useState<{ coord: Coord; position: string } | null>(null)

  const playColor = isSynced && view.isMyTurn && !pendingCoord ? view.selfColor : null
  const canDraft = needsConfirm && playColor !== null
  const position = useMemo(() => positionOf(room), [room])
  const draftCoord = canDraft && chosen?.position === position ? chosen.coord : null
  // Forgotten rather than hidden: if it came back later, the first tap would place the stone.
  if (chosen && !draftCoord) setChosen(null)

  const place = useCallback(
    (coord: Coord) => {
      setChosen(null)
      playStoneSound()
      void reportFailure(client.placeStone(coord))
    },
    [client]
  )

  const choose = useCallback(
    (coord: Coord) => {
      if (needsConfirm && !isSameCoord(draftCoord, coord)) setChosen({ coord, position })
      else place(coord)
    },
    [needsConfirm, draftCoord, position, place]
  )

  const confirm = () => {
    if (draftCoord) place(draftCoord)
  }

  return {
    playColor,
    pendingMove: useMove(pendingCoord, view.selfColor),
    draft: useMove(draftCoord, view.selfColor),
    needsConfirm,
    choose,
    confirm
  }
}

/** The number of stones would not do: after a retract the next stone can go somewhere else. */
function positionOf({ matchId, history }: RoomStateView): string {
  return `${matchId} ${history.map(coordName).join(' ')}`
}

/** Keeps its identity, so that the board only renders when the stone changes. */
function useMove(coord: Coord | null, color: StoneColor | null): Move | null {
  return useMemo(() => (coord && color ? { ...coord, player: color } : null), [coord, color])
}
