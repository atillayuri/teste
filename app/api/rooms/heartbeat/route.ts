import { json } from '../../../../src/lib/auth'
import { normalizeRoomCode } from '../../../../src/lib/roomCodes'
import { clientKey, rateLimit } from '../../../../src/lib/rateLimit'
import { heartbeatRoom } from '../../../../src/lib/rooms'
import { resolveStage } from '../../../../src/lib/stage'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const limited = await rateLimit(clientKey(request, 'rooms-heartbeat'), 120, 60_000)
  if (!limited.ok) {
    return json(
      { error: 'rate_limited', retryAfterSec: limited.retryAfterSec },
      429,
    )
  }

  let body: {
    code?: string
    hostToken?: string
    peerId?: string
    sharing?: boolean
    displayName?: string
  }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return json({ error: 'invalid_body' }, 400)
  }

  const code = normalizeRoomCode(body.code ?? '')
  const hostToken = (body.hostToken ?? '').trim()
  const peerId = (body.peerId ?? '').trim()
  if (!code || !hostToken || !peerId) {
    return json({ error: 'missing_fields' }, 400)
  }

  const updated = await heartbeatRoom({
    roomCode: code,
    hostToken,
    peerId,
    stage: resolveStage(request),
    sharing: body.sharing === true,
    displayName: body.displayName,
  })
  if (!updated) return json({ error: 'not_found' }, 404)
  return json({ ok: true, peerId: updated.peerId, expiresAt: updated.expiresAt })
}
