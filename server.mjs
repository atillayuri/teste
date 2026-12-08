import { createServer } from 'node:http'
import { parse } from 'node:url'
import express from 'express'
import next from 'next'
import { ExpressPeerServer } from 'peer'

const dev = process.env.NODE_ENV !== 'production'
const hostname = process.env.HOST || (dev ? '127.0.0.1' : '0.0.0.0')
const port = Number(process.env.PORT || 3000)

const app = next({ dev, hostname, port })
const handle = app.getRequestHandler()

await app.prepare()

const expressApp = express()
const server = createServer(expressApp)

// path "/peerjs" → HTTP /peerjs/peerjs/id and WS /peerjs/peerjs (PeerJS client path "/peerjs")
const peerServer = ExpressPeerServer(server, {
  path: '/peerjs',
  allow_discovery: false,
  proxied: true,
  alive_timeout: 60_000,
  expire_timeout: 10_000,
  concurrent_limit: 5000,
})

expressApp.use(peerServer)

expressApp.all(/.*/, (req, res) => {
  const parsedUrl = parse(req.url ?? '/', true)
  return handle(req, res, parsedUrl)
})

server.listen(port, hostname, () => {
  console.log(`> Lume ready on http://${hostname}:${port}`)
  console.log(`> PeerJS signaling at /peerjs`)
})
