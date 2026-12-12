import { readSession, writeSession } from './safeStorage'

/**
 * Plays the HTTPS JPEG relay when direct WebRTC video never arrives.
 * Keeps the last good frame on screen; never stacks decode work.
 */
export function startRelayPlayer(
  video: HTMLVideoElement,
  roomCode: string,
  isActive: () => boolean,
): () => void {
  let stopped = false
  let timer: number | null = null
  let sessionId = ''
  let after = -1
  let objectStream: MediaStream | null = null
  let useImgFallback = false
  let painting = false
  let pendingPayload: string | null = null
  let fetchGen = 0
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { alpha: false })

  const ensureStream = () => {
    if (objectStream || useImgFallback) return
    try {
      if (typeof canvas.captureStream !== 'function') {
        useImgFallback = true
        return
      }
      objectStream = canvas.captureStream(6)
      video.srcObject = objectStream
      video.removeAttribute('src')
      void video.play().catch(() => undefined)
    } catch {
      useImgFallback = true
    }
  }

  const paintNext = () => {
    if (stopped || painting || !pendingPayload || !ctx) return
    const base64 = pendingPayload
    pendingPayload = null
    if (!/^[A-Za-z0-9+/=\s]+$/.test(base64.slice(0, 64))) {
      paintNext()
      return
    }

    painting = true
    const img = new Image()
    img.onload = () => {
      painting = false
      if (stopped) return
      if (canvas.width !== img.width || canvas.height !== img.height) {
        canvas.width = img.width
        canvas.height = img.height
      }
      try {
        ctx.drawImage(img, 0, 0)
      } catch {
        paintNext()
        return
      }
      ensureStream()
      if (useImgFallback) {
        video.poster = `data:image/jpeg;base64,${base64}`
      }
      if (video.paused) void video.play().catch(() => undefined)
      paintNext()
    }
    img.onerror = () => {
      painting = false
      paintNext()
    }
    img.src = `data:image/jpeg;base64,${base64}`
  }

  const tick = async () => {
    if (stopped || !isActive()) return
    const gen = ++fetchGen
    try {
      const relayTicket = readSession(`lume-relay-${roomCode}`) ?? ''
      if (!relayTicket) return

      const controller = new AbortController()
      const timeout = window.setTimeout(() => controller.abort(), 4_000)

      let response: Response
      try {
        response = await fetch('/api/rooms/relay', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          cache: 'no-store',
          signal: controller.signal,
          body: JSON.stringify({
            code: roomCode,
            relayTicket,
            sessionId,
            after,
          }),
        })
      } finally {
        window.clearTimeout(timeout)
      }

      // A newer tick already started — ignore this response.
      if (gen !== fetchGen || stopped) return

      if (response.status === 401 || response.status === 403) {
        try {
          const joined = await fetch('/api/rooms/join', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            cache: 'no-store',
            body: JSON.stringify({ code: roomCode }),
          })
          if (joined.ok) {
            const payload = (await joined.json()) as { relayTicket?: string }
            if (payload.relayTicket) {
              writeSession(`lume-relay-${roomCode}`, payload.relayTicket)
            }
          }
        } catch {
          // Retry next tick.
        }
        return
      }
      if (!response.ok) return

      const data = (await response.json()) as {
        sessionId: string
        mime: string
        chunks: { seq: number; payload: string }[]
      }
      if (gen !== fetchGen || stopped) return
      if (!data.sessionId || data.chunks.length === 0) return

      if (data.sessionId !== sessionId) {
        sessionId = data.sessionId
        after = -1
      }

      const latest = data.chunks[data.chunks.length - 1]
      if (!latest || latest.seq <= after) return
      after = latest.seq
      pendingPayload = latest.payload
      paintNext()
    } catch {
      // Timeout / network — keep last frame visible and poll again.
    }
  }

  timer = window.setInterval(() => {
    void tick()
  }, 320)
  void tick()

  return () => {
    stopped = true
    fetchGen += 1
    if (timer !== null) window.clearInterval(timer)
    pendingPayload = null
    objectStream?.getTracks().forEach((track) => track.stop())
    objectStream = null
  }
}
