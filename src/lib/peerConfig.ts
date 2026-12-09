import type { PeerJSOption } from 'peerjs'

/** STUN + public TURN so mobile networks can complete ICE. */
const iceServers: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:openrelay.metered.ca:80' },
  {
    urls: 'turn:openrelay.metered.ca:80',
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
  {
    urls: 'turn:openrelay.metered.ca:443',
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
  {
    urls: 'turn:openrelay.metered.ca:443?transport=tcp',
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
]

/** Public PeerJS cloud broker + ICE config. */
export function peerOptions(): PeerJSOption {
  const debug =
    typeof process !== 'undefined' && process.env.NODE_ENV === 'production' ? 0 : 1

  return {
    debug,
    config: { iceServers },
  }
}
