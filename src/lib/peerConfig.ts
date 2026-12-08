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

/** Same-origin PeerServer (see server.mjs) — avoids flaky public 0.peerjs.com. */
export function peerOptions(): PeerJSOption {
  if (typeof window === 'undefined') {
    return { debug: 1, config: { iceServers } }
  }

  const port = window.location.port
    ? Number(window.location.port)
    : window.location.protocol === 'https:'
      ? 443
      : 80

  return {
    host: window.location.hostname,
    port,
    // Must match server.mjs ExpressPeerServer({ path: '/peerjs' }).
    path: '/peerjs',
    secure: window.location.protocol === 'https:',
    debug: 1,
    config: { iceServers },
  }
}
