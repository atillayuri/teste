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

const debug =
  typeof process !== 'undefined' && process.env.NODE_ENV === 'production' ? 0 : 1

function cloudOptions(): PeerJSOption {
  return { debug, config: { iceServers } }
}

function localOptions(): PeerJSOption {
  if (typeof window === 'undefined') return cloudOptions()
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

let cached: PeerJSOption | null = null
let resolving: Promise<PeerJSOption> | null = null

/**
 * Prefer same-origin PeerServer (server.mjs) when it is actually mounted.
 * Grok Build hosting serves Next without that broker, so fall back to the
 * public PeerJS cloud instead of failing with peer_error.
 */
export async function resolvePeerOptions(): Promise<PeerJSOption> {
  if (cached) return cached
  if (resolving) return resolving

  resolving = (async () => {
    if (typeof window === 'undefined') {
      cached = cloudOptions()
      return cached
    }

    try {
      const response = await fetch('/peerjs', { cache: 'no-store' })
      if (response.ok) {
        const payload = (await response.json()) as { name?: string }
        if (typeof payload.name === 'string' && payload.name.includes('PeerJS')) {
          cached = localOptions()
          return cached
        }
      }
    } catch {
      // Use cloud broker.
    }

    cached = cloudOptions()
    return cached
  })()

  try {
    return await resolving
  } finally {
    resolving = null
  }
}

/** Sync snapshot for non-async call sites; prefer resolvePeerOptions(). */
export function peerOptions(): PeerJSOption {
  return cached ?? cloudOptions()
}
