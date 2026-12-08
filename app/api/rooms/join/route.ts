import { json, requirePerson } from '../../../../src/lib/auth'
import { normalizeRoomCode } from '../../../../src/lib/roomCodes'
import { getActiveRoom, issueCallToken } from '../../../../src/lib/rooms'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const identity = await requirePerson(request)
  if (identity instanceof Response) return identity

  let body: { code?: string }
  try {
    body = (await request.json()) as { code?: string }
  } catch {
    return json({ error: 'invalid_body' }, 400)
  }

  const code = normalizeRoomCode(body.code ?? '')
  if (code.length < 4) return json({ error: 'code_required' }, 400)

  const room = await getActiveRoom(code, identity.stage)
  if (!room) return json({ error: 'room_not_found' }, 404)

  try {
    const callToken = await issueCallToken(code, identity.sub, identity.stage)
    return json({
      code,
      peerId: room.peer_id,
      callToken,
      stage: identity.stage,
    })
  } catch {
    return json({ error: 'join_failed' }, 500)
  }
}
