import {
  enterResponseSchema,
  errorResponseSchema,
  PROTOCOL_VERSION,
  registerResponseSchema,
  roomsResponseSchema,
  ticketResponseSchema,
  verifyResponseSchema,
  type EnterRequest,
  type EnterResponse,
  type LeaveRequest,
  type RegisterRequest,
  type RegisterResponse,
  type RoomsResponse,
  type TicketRequest,
  type TicketResponse,
  type VerifyResponse
} from '@shared/gomoku/protocol'
import { getJson, postJson, type HttpAnswer } from '@/lib/realtime/http'
import type { ClientErrorCode } from './types'

const HTTP_TIMEOUT_MS = 10_000

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: ClientErrorCode }

export interface GomokuApi {
  register(nickname: string, signal: AbortSignal): Promise<ApiResult<RegisterResponse>>
  verify(signal: AbortSignal): Promise<ApiResult<VerifyResponse>>
  issueTicket(target: TicketRequest, signal: AbortSignal): Promise<ApiResult<TicketResponse>>
  listRooms(signal: AbortSignal): Promise<ApiResult<RoomsResponse>>
  enter(request: EnterRequest, signal: AbortSignal): Promise<ApiResult<EnterResponse>>
  leave(request: LeaveRequest, signal: AbortSignal): Promise<ApiResult<null>>
  logout(signal: AbortSignal): Promise<ApiResult<null>>
}

export function createGomokuApi(options: { fetch: typeof fetch; origin: string }): GomokuApi {
  const base = `${options.origin}/api/v1/gomoku`
  const optionsWith = (signal: AbortSignal) => ({
    fetch: options.fetch,
    signal,
    timeoutMs: HTTP_TIMEOUT_MS
  })
  const post = (action: string, body: unknown, signal: AbortSignal) =>
    postJson(`${base}/${action}`, body, optionsWith(signal))

  return {
    register: async (nickname, signal) => {
      const body: RegisterRequest = { protocolVersion: PROTOCOL_VERSION, nickname }
      return readAnswer(await post('register', body, signal), registerResponseSchema)
    },
    verify: async signal =>
      readAnswer(await post('verify', undefined, signal), verifyResponseSchema),
    issueTicket: async (target, signal) =>
      readAnswer(await post('ticket', target, signal), ticketResponseSchema),
    listRooms: async signal => {
      const url = `${base}/rooms?protocolVersion=${PROTOCOL_VERSION}`
      return readAnswer(await getJson(url, optionsWith(signal)), roomsResponseSchema)
    },
    enter: async (request, signal) =>
      readAnswer(await post('enter', request, signal), enterResponseSchema),
    leave: async (request, signal) => readEmptyAnswer(await post('leave', request, signal)),
    logout: async signal => readEmptyAnswer(await post('logout', undefined, signal))
  }
}

interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false }
}

/**
 * Only an answer in the agreed form counts. Anything else comes from something in between, such as
 * the login page of a hotel network, and must not be mistaken for the end of the session.
 */
function readAnswer<T>(answer: HttpAnswer | null, schema: Schema<T>): ApiResult<T> {
  if (answer?.status !== 200) return readFailure(answer)
  const parsed = schema.safeParse(answer.body)
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, code: 'NETWORK_ERROR' }
}

function readEmptyAnswer(answer: HttpAnswer | null): ApiResult<null> {
  return answer?.status === 204 ? { ok: true, data: null } : readFailure(answer)
}

function readFailure(answer: HttpAnswer | null): { ok: false; code: ClientErrorCode } {
  // Cloudflare can refuse a flood by itself, with a page instead of JSON.
  if (answer?.status === 429) return { ok: false, code: 'RATE_LIMITED' }
  const parsed = errorResponseSchema.safeParse(answer?.body)
  return { ok: false, code: parsed.success ? parsed.data.error.code : 'NETWORK_ERROR' }
}
