import { json, requirePerson } from '../../../../src/lib/auth'
import { normalizeRoomCode } from '../../../../src/lib/roomCodes'
import { verifyCallToken } from '../../../../src/lib/rooms'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const identity = await requirePerson(request)
  if (identity instanceof Response) return identity

  let body: { code?: string; callToken?: string }
  try {
    body = (await request.json()) as { code?: string; callToken?: string }
  } catch {
    return json({ error: 'invalid_body' }, 400)
  }

  const code = normalizeRoomCode(body.code ?? '')
  const callToken = (body.callToken ?? '').trim()
  if (!code || !callToken) return json({ error: 'missing_fields' }, 400)

  const verified = await verifyCallToken({
    roomCode: code,
    callToken,
    hostSub: identity.sub,
    stage: identity.stage,
  })

  if (!verified) return json({ error: 'invalid_token' }, 403)

  return json({ ok: true })
}
