import { randomBytes } from 'node:crypto'

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function createRoomCode(length = 12): string {
  const bytes = randomBytes(length)
  let code = ''
  for (const byte of bytes) {
    code += ALPHABET[byte % ALPHABET.length]
  }
  return code
}

/** Opaque PeerJS id — never derived from the room code. */
export function createPeerId(): string {
  return `p${randomBytes(18).toString('hex')}`
}

export function createCallToken(): string {
  return randomBytes(24).toString('base64url')
}

export function createRelayTicket(): string {
  return randomBytes(24).toString('base64url')
}

/** Secret proving the caller created the room (no login). */
export function createHostToken(): string {
  return randomBytes(32).toString('base64url')
}

export function createViewerId(): string {
  return `v${randomBytes(16).toString('hex')}`
}

export function normalizeRoomCode(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 12)
}

export const ROOM_TTL_MS = 4 * 60 * 60 * 1000
export const TOKEN_TTL_MS = 15 * 60 * 1000
