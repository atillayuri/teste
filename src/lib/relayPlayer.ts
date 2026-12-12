import { readSession, writeSession } from './safeStorage'

/**
 * Plays the HTTPS JPEG relay when direct WebRTC video never arrives.
 * Draws frames onto a canvas and feeds video.srcObject via captureStream.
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
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { alpha: false })

  const ensureStream = () => {
    if (objectStream || useImgFallback) return
    try {
      if (typeof canvas.captureStream !== 'function') {
        useImgFallback = true
        return
      }
      objectStream = canvas.captureStream(8)
      video.srcObject = objectStream
      video.removeAttribute('src')
      void video.play().catch(() => undefined)
    } catch {
      useImgFallback = true
    }
  }

  const paint = (base64: string) => {
    if (!ctx) return
    // Reject clearly non-jpeg payloads before touching the DOM.
    if (!/^[A-Za-z0-9+/=\s]+$/.test(base64.slice(0, 64))) return

    const img = new Image()
    img.onload = () => {
      if (stopped) return
      if (canvas.width !== img.width || canvas.height !== img.height) {
        canvas.width = img.width
        canvas.height = img.height
      }
      try {
        ctx.drawImage(img, 0, 0)
      } catch {
        return
      }
      ensureStream()
      if (useImgFallback) {
        // Last resort: show the frame as the video poster so the UI still updates.
        video.poster = `data:image/jpeg;base64,${base64}`
      }
      if (video.paused) void video.play().catch(() => undefined)
    }
    img.onerror = () => undefined
    img.src = `data:image/jpeg;base64,${base64}`
  }

  const tick = async () => {
    if (stopped || !isActive()) return
    try {
      const relayTicket = readSession(`lume-relay-${roomCode}`) ?? ''
      if (!relayTicket) return

      const response = await fetch('/api/rooms/relay', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          code: roomCode,
          relayTicket,
          sessionId,
          after,
        }),
      })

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
      if (!data.sessionId || data.chunks.length === 0) return

      if (data.sessionId !== sessionId) {
        sessionId = data.sessionId
        after = -1
      }

      // Prefer the newest frame in this batch.
      const latest = data.chunks[data.chunks.length - 1]
      if (!latest || latest.seq <= after) return
      after = latest.seq
      paint(latest.payload)
    } catch {
      // Keep polling.
    }
  }

  timer = window.setInterval(() => {
    void tick()
  }, 350)
  void tick()

  return () => {
    stopped = true
    if (timer !== null) window.clearInterval(timer)
    objectStream?.getTracks().forEach((track) => track.stop())
    objectStream = null
    if (video.srcObject) {
      video.srcObject = null
    }
  }
}
