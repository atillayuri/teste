import { json } from '../../../../src/lib/auth'
import { normalizeRoomCode } from '../../../../src/lib/roomCodes'
import { clientKey, rateLimit } from '../../../../src/lib/rateLimit'
import {
  getActiveRoom,
  isHostOnline,
  listRoomRoster,
} from '../../../../src/lib/rooms'
import { resolveStage } from '../../../../src/lib/stage'

export const dynamic = 'force-dynamic'

/** Lightweight poll for late joiners — roster + who is transmitting. */
export async function POST(request: Request) {
  const limited = await rateLimit(clientKey(request, 'rooms-presence'), 60, 60_000)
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

  const room = await getActiveRoom(code, resolveStage(request))
  if (!room) return json({ error: 'room_not_found' }, 404)

  const hostOnline = isHostOnline(room)
  const members = await listRoomRoster(room)
  const transmitter = members.find((m) => m.transmitting) ?? null

  return json({
    code,
    peerId: hostOnline ? room.peer_id : null,
    hostOnline,
    sharing: hostOnline && Boolean(room.sharing),
    transmitterName: transmitter?.name ?? null,
    members,
  })
}
