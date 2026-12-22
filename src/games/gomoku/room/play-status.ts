import type { RoomStateView, StoneColor } from '@shared/gomoku/protocol'
import { coordName } from '../board/coordinates'
import type { GameView, SeatView } from '../client/view'

export interface PlayStatus {
  title: string
  detail: string
  /** Something is waiting for this player: a move or an answer. */
  needsPlayer: boolean
}

/** Takes the place of the state of play once the player has asked to leave. */
export const LEAVING: PlayStatus = {
  title: '正在离开房间…',
  detail: '请稍候',
  needsPlayer: false
}

const COLOR_NAMES: Record<StoneColor, string> = { black: '黑', white: '白' }

/** The state of play in one sentence, with one quieter line below it. */
export function describePlay(room: RoomStateView, view: GameView): PlayStatus {
  if (isAskedToRetract(room, view)) {
    const move = view.lastMove ? ` ${coordName(view.lastMove)}` : '上一手'
    // Either player may ask at any time, so the one who answers is not always on turn.
    const choice = view.isMyTurn ? '也可直接落子' : '是否同意？'
    return {
      title: `【${room.retractRequesterName}】请求悔棋`,
      detail: `将撤回${move}，${choice}`,
      needsPlayer: true
    }
  }
  return {
    title: titleOf(view),
    detail: offlineNotice(view) ?? detailOf(room, view),
    needsPlayer: view.isMyTurn
  }
}

/** The match that this player is in the middle of, if any. */
export function ownMatchId(room: RoomStateView, view: GameView): string | null {
  return view.stage === 'playing' && view.selfRole !== 'spectator' ? room.matchId : null
}

/** Whether the opponent is waiting for this player to agree to a retract. */
export function isAskedToRetract(room: RoomStateView, view: GameView): boolean {
  return ownMatchId(room, view) !== null && room.retractPending && !room.retractRequestedBySelf
}

/** The seat this player holds, if any. */
export function selfSeat({ host, opponent }: GameView): SeatView | null {
  return [host, opponent].find(seat => seat?.isSelf) ?? null
}

/** The seat across the board from this player. */
export function otherSeat({ host, opponent }: GameView): SeatView | null {
  return host?.isSelf ? opponent : host
}

function titleOf(view: GameView): string {
  const isSeated = view.selfRole !== 'spectator'
  switch (view.stage) {
    case 'idle':
      return isSeated ? '等待对手加入' : '对局席位空缺'
    case 'ready':
      return isSeated ? readyTitle(view) : '等待双方准备'
    case 'playing':
      return view.isMyTurn ? '轮到您落子' : `等待【${seatOf(view, view.turn)?.name}】落子`
    case 'ended':
      return resultTitle(view)
  }
}

function readyTitle(view: GameView): string {
  const other = otherSeat(view)
  if (selfSeat(view)?.isReady) return `等待【${other?.name}】准备`
  return other?.isReady ? '对手已准备，等您开局' : '对手已就位，请准备'
}

function resultTitle({ result }: GameView): string {
  switch (result?.outcome) {
    case 'won':
      return '恭喜获胜！'
    case 'lost':
      return '惜败，请再接再厉！'
    case 'watched':
      return result.winnerName ? `【${result.winnerName}】获胜` : '本局平局'
    default:
      return '本局平局'
  }
}

function detailOf(room: RoomStateView, view: GameView): string {
  switch (view.stage) {
    case 'idle':
      return view.selfRole === 'spectator' ? '加入后准备即可开局' : `房间号 ${room.id}`
    case 'ready':
      return room.config.colorMode === 'random' ? '本局随机分配黑白' : openingLine(view)
    case 'playing':
      return playingDetail(room, view)
    case 'ended': {
      const isAlone = view.selfRole !== 'spectator' && !otherSeat(view)
      return isAlone ? `${resultLine(view)}，等待对手加入` : resultLine(view)
    }
  }
}

function playingDetail(room: RoomStateView, view: GameView): string {
  if (room.retractRequestedBySelf) return '已请求悔棋，等待对方同意'
  if (room.retractPending) return `【${room.retractRequesterName}】请求悔棋`
  if (!view.lastMove) return openingLine(view)
  return `上一手：${COLOR_NAMES[view.lastMove.player]} ${coordName(view.lastMove)}`
}

function openingLine(view: GameView): string {
  if (view.selfColor) return view.selfColor === 'black' ? '您执黑，先手' : '您执白，后手'
  return `【${seatOf(view, 'black')?.name}】执黑，先手`
}

function resultLine({ result }: GameView): string {
  if (!result) return ''
  if (result.winner === 'draw') return '棋盘已满，双方握手言和'
  if (!result.byResignation) return `${COLOR_NAMES[result.winner]}方五子连珠`
  if (result.outcome === 'won') return '对方认输'
  if (result.outcome === 'lost') return '您已认输'
  return `${COLOR_NAMES[result.winner === 'black' ? 'white' : 'black']}方认输`
}

function offlineNotice({ stage, host, opponent, selfRole }: GameView): string | null {
  const seat = [host, opponent].find(seat => seat?.isOffline && !seat.isSelf)
  if (!seat || stage === 'ended') return null
  return `${selfRole === 'spectator' ? `【${seat.name}】` : '对方'}已离线，席位保留 60 秒`
}

function seatOf({ host, opponent }: GameView, color: StoneColor): SeatView | null {
  return [host, opponent].find(seat => seat?.color === color) ?? null
}
