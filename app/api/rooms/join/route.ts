import { json } from '../../../../src/lib/auth'
import { normalizeRoomCode } from '../../../../src/lib/roomCodes'
import { clientKey, rateLimit } from '../../../../src/lib/rateLimit'
import {
  getActiveRoom,
  isHostOnline,
  issueCallToken,
} from '../../../../src/lib/rooms'
import { resolveStage } from '../../../../src/lib/stage'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const limited = rateLimit(clientKey(request, 'rooms-join'), 40, 60_000)
  if (!limited.ok) {
    return json(
      { error: 'rate_limited', retryAfterSec: limited.retryAfterSec },
      429,
    )
  }

  let body: { code?: string }
  try {
    body = (await request.json()) as { code?: string }
  } catch {
    return json({ error: 'invalid_body' }, 400)
  }

  const code = normalizeRoomCode(body.code ?? '')
  if (code.length < 4) return json({ error: 'code_required' }, 400)

  const stage = resolveStage(request)
  const room = await getActiveRoom(code, stage)
  if (!room) return json({ error: 'room_not_found' }, 404)

  if (!isHostOnline(room)) {
    return json({ error: 'host_offline', code }, 409)
  }

  try {
    const callToken = await issueCallToken(code, stage)
    return json({
      code,
      peerId: room.peer_id,
      callToken,
      hostOnline: true,
    })
  } catch {
    return json({ error: 'join_failed' }, 500)
  }
}
