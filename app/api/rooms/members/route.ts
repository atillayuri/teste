import { json } from '../../../../src/lib/auth'
import { normalizeRoomCode } from '../../../../src/lib/roomCodes'
import { clientKey, rateLimit } from '../../../../src/lib/rateLimit'
import {
  getActiveRoom,
  isHostOnline,
  listRoomRoster,
  upsertRoomMember,
} from '../../../../src/lib/rooms'
import { resolveStage } from '../../../../src/lib/stage'

export const dynamic = 'force-dynamic'

/** Soft viewer presence for Discord-style room roster. */
export async function POST(request: Request) {
  const limited = await rateLimit(clientKey(request, 'rooms-members'), 90, 60_000)
  if (!limited.ok) {
    return json(
      { error: 'rate_limited', retryAfterSec: limited.retryAfterSec },
      429,
    )
  }

  let body: {
    code?: string
    memberId?: string
    displayName?: string
  }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return json({ error: 'invalid_body' }, 400)
  }

  const code = normalizeRoomCode(body.code ?? '')
  const memberId = (body.memberId ?? '').trim().slice(0, 128)
  const displayName = (body.displayName ?? '').trim().slice(0, 64) || 'Visitante'
  if (code.length < 4 || !memberId) {
    return json({ error: 'missing_fields' }, 400)
  }

  const room = await getActiveRoom(code, resolveStage(request))
  if (!room) return json({ error: 'room_not_found' }, 404)
  if (!isHostOnline(room)) return json({ error: 'host_offline' }, 404)

  await upsertRoomMember({
    roomCode: code,
    memberId,
    displayName,
    role: 'viewer',
    stage: resolveStage(request),
  })

  const members = await listRoomRoster(room)
  return json({
    ok: true,
    sharing: Boolean(room.sharing),
    transmitterName:
      members.find((m) => m.transmitting)?.name ?? null,
    members,
  })
}
