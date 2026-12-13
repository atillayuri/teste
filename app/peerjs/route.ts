import { NextResponse } from 'next/server'

/**
 * Published hosting may run `next start` instead of `server.mjs`, so the
 * Express PeerServer is absent. This GET answers the client probe with a
 * cloud-fallback marker so PeerJS uses the public broker (no TURN needed;
 * CGNAT still falls back to HTTPS relay).
 *
 * When `node server.mjs` is the entrypoint, ExpressPeerServer handles
 * `/peerjs` first and this route is never hit.
 */
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export function GET() {
  return NextResponse.json(
    {
      name: 'PeerJS Server',
      description:
        'A server side element to broker connections between PeerJS clients.',
      website: 'https://peerjs.com/',
      lumeBroker: 'cloud',
    },
    {
      status: 200,
      headers: {
        'cache-control': 'no-store',
      },
    },
  )
}
