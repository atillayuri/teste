import { json } from '../../../../src/lib/auth'
import { clientKey, rateLimit } from '../../../../src/lib/rateLimit'
import { ensurePublicRoom, PUBLIC_ROOM_CODE } from '../../../../src/lib/rooms'
import { resolveStage } from '../../../../src/lib/stage'

export const dynamic = 'force-dynamic'

/** Enter the permanent public room — become host if empty, else join as viewer. */
export async function POST(request: Request) {
  const limited = await rateLimit(clientKey(request, 'rooms-public'), 30, 60_000)
  if (!limited.ok) {
    return json(
      { error: 'rate_limited', retryAfterSec: limited.retryAfterSec },
      429,
    )
  }

  try {
    const room = await ensurePublicRoom(resolveStage(request))
    if (room.role === 'host') {
      return json({
        code: room.code,
        role: 'host',
        peerId: room.peerId,
        hostToken: room.hostToken,
      })
    }
    return json({
      code: room.code ?? PUBLIC_ROOM_CODE,
      role: 'viewer',
    })
  } catch {
    return json({ error: 'public_room_failed' }, 500)
  }
}
