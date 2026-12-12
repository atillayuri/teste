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
  const limited = await rateLimit(clientKey(request, 'rooms-join'), 40, 60_000)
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
  if (!room || !isHostOnline(room)) {
    return json({ error: 'room_not_found' }, 404)
  }

  try {
    const issued = await issueCallToken(code, stage)
    return json({
      code,
      peerId: room.peer_id,
      callToken: issued.callToken,
      relayTicket: issued.relayTicket,
      hostOnline: true,
    })
  } catch {
    return json({ error: 'join_failed' }, 500)
  }
}
