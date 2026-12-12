import { json } from '../../../src/lib/auth'

export const dynamic = 'force-dynamic'

/** Public ICE list is STUN only. TURN credentials stay off the visitor response. */
export async function GET() {
  return json({
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    ],
  })
}
