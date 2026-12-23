import type { Move, RoomStateView, StoneColor } from '@shared/gomoku/protocol'
import { coordName } from '../board/coordinates'
import type { GameView, SeatView } from '../client/view'

export interface LastMove extends Move {
  /** The first stone of a match is number 1. */
  number: number
}

export interface PlayStatus {
  title: string
  /** While stones are placed and there is nothing else to say, this is the last one. */
  detail: string | LastMove
}

const OWN_TURN = '轮到您落子'
const RETRACT_REQUEST = '对方请求悔棋'
const OPPONENT_IS_READY = '对手已准备，等您开局'

/** Takes the place of the state of play once the player has asked to leave. */
export const LEAVING: PlayStatus = { title: '正在离开房间…', detail: '请稍候' }

export const COLOR_NAMES: Record<StoneColor, string> = { black: '黑', white: '白' }

/** The state of play in one sentence, with one quieter line below it. */
export function describePlay(room: RoomStateView, view: GameView): PlayStatus {
  if (isAskedToRetract(room, view)) {
    const move = view.lastMove ? ` ${coordName(view.lastMove)}` : '上一手'
    // Either player may ask at any time, so the one who answers is not always on turn.
    const choice = view.isMyTurn ? '也可直接落子' : '是否同意？'
    return { title: RETRACT_REQUEST, detail: `将撤回${move}，${choice}` }
  }
  return { title: titleOf(view), detail: offlineNotice(view) ?? detailOf(room, view) }
}

/** The requests that the player could send now. One that is already under way is not among them. */
interface OpenRequests {
  answer: boolean
  move: boolean
  start: boolean
}

/** What is waiting for this player, if anything: an answer, a move, or an opponent who is ready. */
export function summonsFor(room: RoomStateView, view: GameView, can: OpenRequests): string | null {
  if (can.answer && isAskedToRetract(room, view)) return RETRACT_REQUEST
  if (can.move) return OWN_TURN
  return can.start && isAwaited(view) ? OPPONENT_IS_READY : null
}

/** The match that this player is in the middle of, if any. */
export function ownMatchId(room: RoomStateView, view: GameView): string | null {
  return view.stage === 'playing' && view.selfRole !== 'spectator' ? room.matchId : null
}

/** Whether the opponent is waiting for this player to agree to a retract. */
export function isAskedToRetract(room: RoomStateView, view: GameView): boolean {
  return ownMatchId(room, view) !== null && room.retractPending && !room.retractRequestedBySelf
}

/** Whether the opponent is ready, so that the match starts as soon as this player is. */
function isAwaited(view: GameView): boolean {
  if (view.stage === 'playing') return false
  return otherSeat(view)?.isReady === true && selfSeat(view)?.isReady === false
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
      if (!isSeated) return `轮到${COLOR_NAMES[view.turn]}方落子`
      return view.isMyTurn ? OWN_TURN : '等待对方落子'
    case 'ended':
      return resultTitle(view)
  }
}

function readyTitle(view: GameView): string {
  if (selfSeat(view)?.isReady) return '等待对方准备'
  return isAwaited(view) ? OPPONENT_IS_READY : '对手已就位，请准备'
}

function resultTitle({ result }: GameView): string {
  switch (result?.outcome) {
    case 'won':
      return '恭喜获胜'
    case 'lost':
      return '惜败，再接再厉'
    case 'watched':
      return result.winner === 'draw' ? '本局平局' : `${COLOR_NAMES[result.winner]}方获胜`
    default:
      return '本局平局'
  }
}

function detailOf(room: RoomStateView, view: GameView): string | LastMove {
  switch (view.stage) {
    case 'idle':
      return view.selfRole === 'spectator'
        ? '加入后准备即可开局'
        : `把房间号 ${room.id} 发给朋友即可`
    case 'ready':
      return room.config.colorMode === 'random' ? '本局随机分配黑白' : openingLine(view)
    case 'playing':
      return playingDetail(room, view)
    case 'ended':
      return resultLine(view) + nextStep(view)
  }
}

function playingDetail(room: RoomStateView, view: GameView): string | LastMove {
  if (room.retractRequestedBySelf) return '已请求悔棋，等待对方同意'
  if (room.retractPending) return `【${room.retractRequesterName}】请求悔棋`
  if (!view.lastMove) return openingLine(view)
  return { ...view.lastMove, number: room.history.length }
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

/** What another match is waiting for, once anything has been done for it. */
function nextStep(view: GameView): string {
  if (view.selfRole === 'spectator') return ''
  if (!otherSeat(view)) return '，等待对手加入'
  if (isAwaited(view)) return '，对手已准备'
  return selfSeat(view)?.isReady ? '，等待对方准备' : ''
}

/** The seat itself shows who it is. A name could be so long that the rest would be cut off. */
function offlineNotice({ stage, host, opponent, selfRole }: GameView): string | null {
  const seat = [host, opponent].find(seat => seat?.isOffline && !seat.isSelf)
  if (!seat || stage === 'ended') return null
  const side = seat.color ? `${COLOR_NAMES[seat.color]}方` : '有玩家'
  return `${selfRole === 'spectator' ? side : '对方'}已离线，席位保留 60 秒`
}

function seatOf({ host, opponent }: GameView, color: StoneColor): SeatView | null {
  return [host, opponent].find(seat => seat?.color === color) ?? null
}
