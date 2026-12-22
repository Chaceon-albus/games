import { serverFrameSchema, type ServerFrame, type ServerFrameType } from '@shared/gomoku/protocol'
import { parseJson } from '@/lib/realtime/http'

const KNOWN_TYPES: Record<ServerFrameType, true> = {
  authenticated: true,
  room_list: true,
  room_state: true,
  chat_message: true,
  action_ack: true,
  error_message: true
}

/**
 * A newer server may send types that this page does not know, and those are no reason to give up on
 * the connection. A known type with the wrong content is.
 */
export function readServerFrame(text: string): ServerFrame | 'unknown' | 'invalid' {
  const json = parseJson(text)
  const frame = serverFrameSchema.safeParse(json)
  if (frame.success) return frame.data
  const type = typeof json === 'object' && json !== null && 'type' in json ? json.type : null
  return typeof type === 'string' && !Object.hasOwn(KNOWN_TYPES, type) ? 'unknown' : 'invalid'
}
