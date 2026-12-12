import { json } from '../../../src/lib/auth'
import { clientKey, rateLimit } from '../../../src/lib/rateLimit'
import { createRoom, endRoom } from '../../../src/lib/rooms'
import { resolveStage } from '../../../src/lib/stage'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const limited = await rateLimit(clientKey(request, 'rooms-create'), 8, 10 * 60_000)
  if (!limited.ok) {
    return json(
      { error: 'rate_limited', retryAfterSec: limited.retryAfterSec },
      429,
    )
  }

  try {
    const room = await createRoom(resolveStage(request))
    return json({
      code: room.code,
      peerId: room.peerId,
      hostToken: room.hostToken,
    })
  } catch {
    return json({ error: 'room_create_failed' }, 500)
  }
}

export async function DELETE(request: Request) {
  const limited = await rateLimit(clientKey(request, 'rooms-delete'), 30, 60_000)
  if (!limited.ok) return json({ error: 'rate_limited' }, 429)

  let body: { code?: string; hostToken?: string }
  try {
    body = (await request.json()) as { code?: string; hostToken?: string }
  } catch {
    return json({ error: 'invalid_body' }, 400)
  }

  const code = (body.code ?? '').trim().toUpperCase()
  const hostToken = (body.hostToken ?? '').trim()
  if (!code || !hostToken) return json({ error: 'missing_fields' }, 400)

  const ended = await endRoom(code, hostToken, resolveStage(request))
  if (!ended) return json({ error: 'not_found' }, 404)
  return json({ ok: true })
}
