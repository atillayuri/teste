import type { PeerJSOption } from 'peerjs'

const fallbackIce: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
]

const debug =
  typeof process !== 'undefined' && process.env.NODE_ENV === 'production' ? 0 : 1

async function loadIceServers(): Promise<RTCIceServer[]> {
  if (typeof window === 'undefined') return fallbackIce
  try {
    const response = await fetch('/api/ice', { cache: 'no-store' })
    if (!response.ok) return fallbackIce
    const payload = (await response.json()) as { iceServers?: RTCIceServer[] }
    if (Array.isArray(payload.iceServers) && payload.iceServers.length > 0) {
      return payload.iceServers
    }
  } catch {
    // Keep public STUN if the config endpoint is unavailable.
  }
  return fallbackIce
}

/** Public PeerJS cloud — never hits same-origin /peerjs (avoids publish 404 noise). */
function cloudOptions(iceServers: RTCIceServer[]): PeerJSOption {
  return {
    host: '0.peerjs.com',
    port: 443,
    path: '/',
    secure: true,
    debug,
    config: {
      iceServers,
      iceCandidatePoolSize: 4,
    },
  }
}

function isLocalDevHost(): boolean {
  if (typeof window === 'undefined') return false
  const host = window.location.hostname
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
}

function localOptions(iceServers: RTCIceServer[]): PeerJSOption {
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
    config: {
      iceServers,
      iceCandidatePoolSize: 4,
    },
  }
}

let cached: PeerJSOption | null = null
let resolving: Promise<PeerJSOption> | null = null

/**
 * Published hosting has no Express PeerServer (next start) — always use
 * 0.peerjs.com and never probe GET /peerjs (that showed as Network 404).
 * Local `npm run dev` (server.mjs) still uses same-origin /peerjs.
 * No TURN; CGNAT viewers fall back to the HTTPS relay.
 */
export async function resolvePeerOptions(): Promise<PeerJSOption> {
  if (cached) return cached
  if (resolving) return resolving

  resolving = (async () => {
    const iceServers = await loadIceServers()
    if (typeof window === 'undefined') {
      cached = cloudOptions(iceServers)
      return cached
    }

    if (isLocalDevHost()) {
      cached = localOptions(iceServers)
      return cached
    }

    cached = cloudOptions(iceServers)
    return cached
  })()

  try {
    return await resolving
  } finally {
    resolving = null
  }
}

export function peerOptions(): PeerJSOption {
  return cached ?? cloudOptions(fallbackIce)
}
