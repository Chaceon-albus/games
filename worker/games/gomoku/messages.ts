import { DISCONNECT_GRACE_MS } from '@shared/gomoku/limits'
import type { GameEvent } from './rules'

/** The system messages that announce an event in the room's chat. */
export function describeEvent(event: GameEvent): string[] {
  switch (event.type) {
    case 'member_joined':
      return [`【${event.name}】加入了房间。`]
    case 'member_left':
      return [`【${event.name}】离开了房间。`]
    case 'member_disconnected':
      return [
        `【${event.name}】连接断开！系统保留席位，等待重连（${DISCONNECT_GRACE_MS / 1_000}秒内有效）...`
      ]
    case 'member_reconnected':
      return [`【${event.name}】已重新连接。${event.isPlaying ? '对局继续！' : ''}`]
    case 'member_timed_out':
      return [`【${event.name}】由于掉线超时被移出房间。`]
    case 'host_changed':
      return [`提示：房主已离开，【${event.name}】成为了新房主！👑`]
    case 'spectator_promoted':
      return [`【${event.name}】已自动补位成为对局玩家。`]
    case 'seat_claimed':
      return [`【${event.name}】加入了对局席位。`]
    case 'ready_changed':
      return [`【${event.name}】已${event.isReady ? '准备' : '取消准备'}`]
    case 'match_started':
      return [
        '双方准备完毕，对局正式开始！',
        `【${event.blackName}】执黑（先手），【${event.whiteName}】执白（后手）。`
      ]
    case 'match_won':
      return [`对局结束！【${event.winnerName}】达成五子相连，获得胜利！🎉`]
    case 'match_drawn':
      return ['棋盘已满！本局对决以平局结束。🤝']
    case 'retract_requested':
      return [`【${event.name}】向对方提出了悔棋请求，等待对方同意...`]
    case 'retract_answered':
      return [
        `【${event.name}】${event.isAgreed ? '同意了' : '拒绝了'}【${event.requesterName}】的悔棋请求。`
      ]
    case 'player_resigned':
      return [`【${event.name}】认输。`]
  }
}
