import { json } from '../../../../../src/lib/auth'
import { clientKey, rateLimit } from '../../../../../src/lib/rateLimit'
import { readRelayFrame, saveRelayFrame } from '../../../../../src/lib/relay'
import { authorizeRelayTicket } from '../../../../../src/lib/rooms'
import { normalizeRoomCode } from '../../../../../src/lib/roomCodes'
import { resolveStage } from '../../../../../src/lib/stage'

export const dynamic = 'force-dynamic'

/** Binary frame upload — no base64 tax. */
export async function POST(request: Request) {
  const limited = await rateLimit(clientKey(request, 'rooms-relay-bin-up'), 360, 60_000)
  if (!limited.ok) {
    return json({ error: 'rate_limited' }, 429)
  }

  const code = normalizeRoomCode(request.headers.get('x-lume-code') ?? '')
  const hostToken = (request.headers.get('x-lume-host-token') ?? '').trim()
  const sessionId = (request.headers.get('x-lume-session') ?? '').trim()
  const seq = Number(request.headers.get('x-lume-seq') ?? '')
  const mime = (request.headers.get('x-lume-mime') ?? 'image/jpeg').trim()
  if (!code || !hostToken || !sessionId || !Number.isInteger(seq)) {
    return json({ error: 'missing_fields' }, 400)
  }

  const bytes = Buffer.from(await request.arrayBuffer())
  const saved = await saveRelayFrame({
    stage: resolveStage(request),
    roomCode: code,
    hostToken,
    sessionId,
    seq,
    mime,
    bytes,
  })
  if (!saved) return json({ error: 'not_found' }, 404)
  return json({ ok: true })
}

/** Binary frame download for viewers. */
export async function GET(request: Request) {
  const limited = await rateLimit(clientKey(request, 'rooms-relay-bin-down'), 420, 60_000)
  if (!limited.ok) {
    return json({ error: 'rate_limited' }, 429)
  }

  const url = new URL(request.url)
  const code = normalizeRoomCode(url.searchParams.get('code') ?? '')
  const relayTicket = (url.searchParams.get('ticket') ?? '').trim()
  const afterSession = (url.searchParams.get('session') ?? '').trim()
  const afterSeq = Number(url.searchParams.get('after') ?? '-1')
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

  const frame = await readRelayFrame({
    stage,
    roomCode: code,
    afterSession,
    afterSeq: Number.isFinite(afterSeq) ? afterSeq : -1,
  })
  if (!frame) return json({ error: 'room_not_found' }, 404)
  if (!frame.sessionId || frame.bytes.byteLength === 0) {
    return new Response(null, {
      status: 204,
      headers: {
        'cache-control': 'no-store',
        'x-lume-session': frame.sessionId || '',
        'x-lume-seq': String(frame.seq),
      },
    })
  }

  return new Response(new Uint8Array(frame.bytes), {
    status: 200,
    headers: {
      'content-type': frame.mime || 'image/jpeg',
      'cache-control': 'no-store',
      'x-lume-session': frame.sessionId,
      'x-lume-seq': String(frame.seq),
    },
  })
}
