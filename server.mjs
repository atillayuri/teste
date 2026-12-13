import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { parse } from 'node:url'
import express from 'express'
import next from 'next'
import { ExpressPeerServer } from 'peer'

const dev = process.env.NODE_ENV !== 'production'
const listenHost = process.env.HOST || (dev ? '127.0.0.1' : '0.0.0.0')
const port = Number(process.env.PORT || 3000)

// Shared by PeerServer disconnect → Next API (not a user-facing secret).
process.env.LUME_PEER_INTERNAL =
  process.env.LUME_PEER_INTERNAL?.trim() || randomBytes(24).toString('hex')

// Next should not bind hostname 0.0.0.0; we listen separately below.
const app = next({ dev, hostname: 'localhost', port })
const handle = app.getRequestHandler()

await app.prepare()

const expressApp = express()
const server = createServer(expressApp)

// Mount at /peerjs with internal path "/" so GET /peerjs and WS /peerjs/peerjs work.
const peerServer = ExpressPeerServer(server, {
  path: '/',
  allow_discovery: false,
  proxied: true,
  alive_timeout: 120_000,
  expire_timeout: 15_000,
  concurrent_limit: 2000,
})

peerServer.on('disconnect', (client) => {
  const peerId = client?.getId?.()
  if (!peerId) return
  void fetch(`http://127.0.0.1:${port}/api/rooms/signal-down`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-lume-peer-internal': process.env.LUME_PEER_INTERNAL,
    },
    body: JSON.stringify({ peerId }),
  }).catch(() => undefined)
})

expressApp.use('/peerjs', peerServer)

expressApp.all(/.*/, (req, res) => {
  const parsedUrl = parse(req.url ?? '/', true)
  return handle(req, res, parsedUrl)
})

server.listen(port, listenHost, () => {
  console.log(`> Lume ready on http://${listenHost}:${port}`)
  console.log(`> PeerJS signaling at /peerjs`)
})
