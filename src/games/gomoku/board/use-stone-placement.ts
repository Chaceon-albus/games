import type { Coord, Move, StoneColor } from '@shared/gomoku/protocol'
import { useCallback, useMemo, useState } from 'react'
import { useGomokuClient, useGomokuState } from '../client/react'
import type { GameView } from '../client/view'
import { reportFailure } from '../errors'
import { useConfirmMoves } from '../preferences'
import { playStoneSound } from '../sound'
import { isSameCoord } from './coordinates'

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

export function useStonePlacement(view: GameView, turnId: string): StonePlacement {
  const client = useGomokuClient()
  const isSynced = useGomokuState(state => state.connection.status === 'synced')
  const pendingCoord = useGomokuState(state => state.pendingMove)
  const [needsConfirm] = useConfirmMoves()
  // A draft belongs to one turn. After a retract or a new match the same point means something else.
  const [chosen, setChosen] = useState<{ coord: Coord; turnId: string } | null>(null)

  const playColor = isSynced && view.isMyTurn && !pendingCoord ? view.selfColor : null
  const canDraft = needsConfirm && playColor !== null
  const draftCoord = canDraft && chosen?.turnId === turnId ? chosen.coord : null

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
      if (needsConfirm && !isSameCoord(draftCoord, coord)) setChosen({ coord, turnId })
      else place(coord)
    },
    [needsConfirm, draftCoord, turnId, place]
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

/** Keeps its identity, so that the board only renders when the stone changes. */
function useMove(coord: Coord | null, color: StoneColor | null): Move | null {
  return useMemo(() => (coord && color ? { ...coord, player: color } : null), [coord, color])
}
