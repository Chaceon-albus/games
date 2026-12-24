import { toast } from 'sonner'
import type { ActionResult, ClientErrorCode } from './client/types'

const MESSAGES: Record<ClientErrorCode, string> = {
  INVALID_SESSION: '登录状态已失效，请重新进入游戏',
  INVALID_PAYLOAD: '操作无效，请重试',
  ALREADY_IN_ROOM: '请先离开当前房间',
  ROOM_NOT_FOUND: '房间不存在，可能已被销毁',
  ROOM_CAPACITY_REACHED: '房间观战人数已达到上限',
  ROOM_LIMIT_REACHED: '服务器房间数量已达到上限',
  NOT_ROOM_MEMBER: '您已不在该房间',
  PERMISSION_DENIED: '当前无法执行此操作',
  RATE_LIMITED: '操作太频繁，请稍后再试',
  CHAT_DISABLED: '房间已禁用聊天',
  SPECTATOR_CHAT_FORBIDDEN: '观战者不能发送聊天消息',
  INVALID_ROOM_CONFIG: '房间设置无效',
  INVALID_TICKET: '连接凭证已失效，请重试',
  PROTOCOL_MISMATCH: '游戏已更新，请刷新页面',
  STALE_STATE: '局面已经变化，请重新操作',
  ROOM_UNAVAILABLE: '房间暂时无法访问，请稍后再试',
  INVALID_NICKNAME: '昵称无效，请换一个',
  FORBIDDEN_ORIGIN: '当前页面无法连接到服务器',
  UPGRADE_REQUIRED: '当前网络不支持实时连接',
  NOT_FOUND: '请求的内容不存在',
  METHOD_NOT_ALLOWED: '操作无效，请重试',
  INTERNAL_ERROR: '服务器出错了，请稍后再试',
  TIMEOUT: '服务器没有响应，请重试',
  NOT_CONNECTED: '连接尚未恢复，请稍后再试',
  NETWORK_ERROR: '无法连接服务器，请检查网络',
  CANCELLED: '操作已取消',
  AWAY: '页面在后台停留太久，已离开房间',
  ROOM_IDLE: '长时间没有开始对局，房间已关闭'
}

export function errorMessage(code: ClientErrorCode): string {
  return MESSAGES[code]
}

/** Waits for an action, tells the player if it failed and returns whether it worked. */
export async function reportFailure(action: Promise<ActionResult>): Promise<boolean> {
  const result = await action
  // What the player has called off is no news to them.
  if (!result.ok && result.code !== 'CANCELLED') {
    // One toast per kind of error: impatient clicking must not pile them up.
    toast.error(errorMessage(result.code), { id: result.code })
  }
  return result.ok
}
