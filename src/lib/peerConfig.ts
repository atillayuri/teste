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

function cloudOptions(iceServers: RTCIceServer[]): PeerJSOption {
  return {
    debug,
    config: {
      iceServers,
      iceCandidatePoolSize: 4,
    },
  }
}

function localOptions(iceServers: RTCIceServer[]): PeerJSOption {
  if (typeof window === 'undefined') return cloudOptions(iceServers)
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

type PeerProbe = {
  name?: string
  lumeBroker?: string
}

let cached: PeerJSOption | null = null
let resolving: Promise<PeerJSOption> | null = null

/**
 * Prefer same-origin Express PeerServer when it is really mounted (server.mjs).
 * On Next-only publish, GET /peerjs returns lumeBroker:"cloud" → public PeerJS.
 * Never ask for TURN; CGNAT viewers use the HTTPS relay.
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

    try {
      const response = await fetch('/peerjs', { cache: 'no-store' })
      if (response.ok) {
        const payload = (await response.json()) as PeerProbe
        const isPeer =
          typeof payload.name === 'string' && payload.name.includes('PeerJS')
        if (isPeer && payload.lumeBroker === 'cloud') {
          cached = cloudOptions(iceServers)
          return cached
        }
        if (isPeer) {
          cached = localOptions(iceServers)
          return cached
        }
      }
    } catch {
      // Use cloud broker.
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
