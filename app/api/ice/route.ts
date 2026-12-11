import { json } from '../../../src/lib/auth'

export const dynamic = 'force-dynamic'

/** ICE config for the browser. Optional TURN comes from environment, never from source. */
export async function GET() {
  const iceServers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ]

  const urls = (process.env.TURN_URLS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  const username = process.env.TURN_USERNAME?.trim() ?? ''
  const credential = process.env.TURN_CREDENTIAL?.trim() ?? ''
  if (urls.length > 0 && username && credential) {
    iceServers.push({ urls, username, credential })
  }

  return json({ iceServers })
}
