import type { ErrorCode } from '@shared/gomoku/protocol'

/** A command that was turned down. It had no effect. The message is for developers. */
export interface Refusal<Code extends ErrorCode = ErrorCode> {
  readonly ok: false
  readonly code: Code
  readonly message: string
}

export function refuse<Code extends ErrorCode>(code: Code, message: string): Refusal<Code> {
  return { ok: false, code, message }
}
