import { json } from '../../../../src/lib/auth'
import { normalizeRoomCode } from '../../../../src/lib/roomCodes'
import { clientKey, rateLimit } from '../../../../src/lib/rateLimit'
import { verifyCallToken } from '../../../../src/lib/rooms'
import { resolveStage } from '../../../../src/lib/stage'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const limited = await rateLimit(clientKey(request, 'rooms-verify'), 120, 60_000)
  if (!limited.ok) return json({ error: 'rate_limited' }, 429)

  let body: { code?: string; callToken?: string; hostToken?: string }
  try {
    body = (await request.json()) as {
      code?: string
      callToken?: string
      hostToken?: string
    }
  } catch {
    return json({ error: 'invalid_body' }, 400)
  }

  const code = normalizeRoomCode(body.code ?? '')
  const callToken = (body.callToken ?? '').trim()
  const hostToken = (body.hostToken ?? '').trim()
  if (!code || !callToken || !hostToken) {
    return json({ error: 'missing_fields' }, 400)
  }

  const verified = await verifyCallToken({
    roomCode: code,
    callToken,
    hostToken,
    stage: resolveStage(request),
  })

  if (!verified) return json({ error: 'invalid_token' }, 403)

  return json({ ok: true })
}
