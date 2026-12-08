import { json } from '../../../../src/lib/auth'
import { normalizeRoomCode } from '../../../../src/lib/roomCodes'
import { getActiveRoom, issueCallToken } from '../../../../src/lib/rooms'
import { resolveStage } from '../../../../src/lib/stage'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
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

  try {
    const callToken = await issueCallToken(code, stage)
    return json({
      code,
      peerId: room.peer_id,
      callToken,
    })
  } catch {
    return json({ error: 'join_failed' }, 500)
  }
}
