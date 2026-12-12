import { json } from '../../../../src/lib/auth'
import { clientKey, rateLimit } from '../../../../src/lib/rateLimit'
import { readRelayChunks, saveRelayChunk } from '../../../../src/lib/relay'
import { authorizeRelayTicket } from '../../../../src/lib/rooms'
import { normalizeRoomCode } from '../../../../src/lib/roomCodes'
import { resolveStage } from '../../../../src/lib/stage'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const limited = await rateLimit(clientKey(request, 'rooms-relay-up'), 180, 60_000)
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

/** Relay playback requires the ticket issued when the viewer joined. */
export async function PUT(request: Request) {
  const limited = await rateLimit(clientKey(request, 'rooms-relay-down'), 240, 60_000)
  if (!limited.ok) {
    return json({ error: 'rate_limited' }, 429)
  }

  let body: {
    code?: string
    relayTicket?: string
    sessionId?: string
    after?: number
  }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return json({ error: 'invalid_body' }, 400)
  }

  const code = normalizeRoomCode(body.code ?? '')
  const relayTicket = (body.relayTicket ?? '').trim()
  if (code.length < 4 || !relayTicket) {
    return json({ error: 'missing_fields' }, 400)
  }

  const stage = resolveStage(request)
  const allowed = await authorizeRelayTicket({
    roomCode: code,
    relayTicket,
    stage,
  })
  if (!allowed) return json({ error: 'forbidden' }, 403)

  const afterSeq = Number(body.after ?? -1)
  const data = await readRelayChunks({
    stage,
    roomCode: code,
    afterSession: (body.sessionId ?? '').trim(),
    afterSeq: Number.isFinite(afterSeq) ? afterSeq : -1,
  })
  if (!data) return json({ error: 'room_not_found' }, 404)
  return json(data)
}

export async function GET() {
  return json({ error: 'method_not_allowed' }, 405)
}
