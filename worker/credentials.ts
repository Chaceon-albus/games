import { CREDENTIAL_BYTES } from '@shared/gomoku/limits'

function encodeBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

/** A session token or ticket: random bytes in unpadded base64url. */
export function createCredential(): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(CREDENTIAL_BYTES)))
}

export function isCredential(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value)
}

/** The only form in which a credential is ever stored. */
export async function digestCredential(credential: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credential))
  return encodeBase64Url(new Uint8Array(digest))
}

export function createPlayerId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return `player_${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
}

export function createRoomCode(): string {
  const [value] = crypto.getRandomValues(new Uint32Array(1))
  return String(value! % 1_000_000).padStart(6, '0')
}
