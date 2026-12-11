export function normalizeRoomCode(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 12)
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

export async function apiJson<T>(
  path: string,
  init?: RequestInit,
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
  const response = await fetch(path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
    cache: 'no-store',
  })

  let payload: { error?: string } & T
  try {
    payload = (await response.json()) as { error?: string } & T
  } catch {
    return { ok: false, status: response.status, error: 'bad_response' }
  }

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: payload.error ?? 'request_failed',
    }
  }

  return { ok: true, data: payload }
}
