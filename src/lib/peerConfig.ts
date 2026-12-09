import type { PeerJSOption } from 'peerjs'

/** STUN + public TURN so mobile networks can complete ICE. */
const iceServers: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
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

/**
 * Same-origin PeerServer (server.mjs).
 * Host publishes its peer id only AFTER Peer open + heartbeat, so joiners
 * never learn an id that is not already registered on the broker.
 */
export function peerOptions(): PeerJSOption {
  const debug =
    typeof process !== 'undefined' && process.env.NODE_ENV === 'production' ? 0 : 1

  if (typeof window === 'undefined') {
    return { debug, config: { iceServers } }
  }

  const port = window.location.port
    ? Number(window.location.port)
    : window.location.protocol === 'https:'
      ? 443
      : 80

  return {
    host: window.location.hostname,
    port,
    path: '/peerjs',
    secure: window.location.protocol === 'https:',
    debug,
    config: { iceServers },
  }
}
