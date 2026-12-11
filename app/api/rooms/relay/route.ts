import { json } from '../../../../src/lib/auth'
import { clientKey, rateLimit } from '../../../../src/lib/rateLimit'
import { readRelayChunks, saveRelayChunk } from '../../../../src/lib/relay'
import { normalizeRoomCode } from '../../../../src/lib/roomCodes'
import { resolveStage } from '../../../../src/lib/stage'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const limited = rateLimit(clientKey(request, 'rooms-relay-up'), 180, 60_000)
  if (!limited.ok) {
    return json({ error: 'rate_limited' }, 429)
  }

  let body: {
    code?: string
    hostToken?: string
    sessionId?: string
    seq?: number
    mime?: string
    chunk?: string
  }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return json({ error: 'invalid_body' }, 400)
  }

  const code = normalizeRoomCode(body.code ?? '')
  const hostToken = (body.hostToken ?? '').trim()
  if (!code || !hostToken) return json({ error: 'missing_fields' }, 400)

  const saved = await saveRelayChunk({
    stage: resolveStage(request),
    roomCode: code,
    hostToken,
    sessionId: (body.sessionId ?? '').trim(),
    seq: Number(body.seq),
    mime: (body.mime ?? '').trim(),
    payload: body.chunk ?? '',
  })
  if (!saved) return json({ error: 'not_found' }, 404)
  return json({ ok: true })
}

export async function GET(request: Request) {
  const limited = rateLimit(clientKey(request, 'rooms-relay-down'), 240, 60_000)
  if (!limited.ok) {
    return json({ error: 'rate_limited' }, 429)
  }

  const url = new URL(request.url)
  const code = normalizeRoomCode(url.searchParams.get('code') ?? '')
  const sessionId = (url.searchParams.get('sessionId') ?? '').trim()
  const afterSeq = Number(url.searchParams.get('after') ?? '-1')
  if (code.length < 4) return json({ error: 'code_required' }, 400)

  const data = await readRelayChunks({
    stage: resolveStage(request),
    roomCode: code,
    afterSession: sessionId,
    afterSeq: Number.isFinite(afterSeq) ? afterSeq : -1,
  })
  if (!data) return json({ error: 'room_not_found' }, 404)
  return json(data)
}
