const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function createRoomCode(length = 6): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length))
  let code = ''
  for (const byte of bytes) {
    code += ALPHABET[byte % ALPHABET.length]
  }
  return code
}

export function peerIdFromCode(code: string): string {
  return `lume-${code.trim().toUpperCase()}`
}

export function codeFromPeerId(peerId: string): string {
  return peerId.replace(/^lume-/i, '').toUpperCase()
}

export function normalizeRoomCode(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8)
}

export function inviteUrl(code: string): string {
  const url = new URL(window.location.href)
  url.searchParams.set('sala', code)
  url.hash = ''
  return url.toString()
}

export function readSalaFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search)
  const sala = params.get('sala')
  if (!sala) return null
  const normalized = normalizeRoomCode(sala)
  return normalized.length >= 4 ? normalized : null
}
