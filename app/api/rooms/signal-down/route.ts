import { json } from '../../../../src/lib/auth'
import { clearPresenceByPeerId } from '../../../../src/lib/rooms'

export const dynamic = 'force-dynamic'

/** Internal: PeerServer notifies that a signaling peer disconnected. */
export async function POST(request: Request) {
  const expected = process.env.LUME_PEER_INTERNAL?.trim() ?? ''
  const provided = request.headers.get('x-lume-peer-internal')?.trim() ?? ''
  if (!expected || provided !== expected) {
    return json({ error: 'forbidden' }, 403)
  }

  let body: { peerId?: string }
  try {
    body = (await request.json()) as { peerId?: string }
  } catch {
    return json({ error: 'invalid_body' }, 400)
  }

  const peerId = (body.peerId ?? '').trim()
  if (!peerId || peerId.length > 128) {
    return json({ error: 'missing_fields' }, 400)
  }

  const cleared = await clearPresenceByPeerId(peerId)
  return json({ ok: true, cleared })
}
