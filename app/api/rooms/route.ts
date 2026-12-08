import { json, requirePerson } from '../../../src/lib/auth'
import { createRoom, endRoom, RoomLimitError } from '../../../src/lib/rooms'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const identity = await requirePerson(request)
  if (identity instanceof Response) return identity

  try {
    const room = await createRoom(identity.sub, identity.stage)
    return json({ code: room.code, peerId: room.peerId, stage: identity.stage })
  } catch (err) {
    if (err instanceof RoomLimitError) {
      return json({ error: err.code }, 429)
    }
    return json({ error: 'room_create_failed' }, 500)
  }
}

export async function DELETE(request: Request) {
  const identity = await requirePerson(request)
  if (identity instanceof Response) return identity

  let body: { code?: string }
  try {
    body = (await request.json()) as { code?: string }
  } catch {
    return json({ error: 'invalid_body' }, 400)
  }

  const code = (body.code ?? '').trim().toUpperCase()
  if (!code) return json({ error: 'code_required' }, 400)

  const ended = await endRoom(code, identity.sub, identity.stage)
  if (!ended) return json({ error: 'not_found' }, 404)
  return json({ ok: true })
}
