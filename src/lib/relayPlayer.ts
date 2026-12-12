import { readSession, writeSession } from './safeStorage'

/**
 * Plays the HTTPS image relay (WebP/JPEG binary) when WebRTC video never arrives.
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
  let pendingBlob: Blob | null = null
  let fetchBusy = false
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

  const paintNext = () => {
    if (stopped || painting || !pendingBlob || !ctx) return
    const blob = pendingBlob
    pendingBlob = null
    painting = true

    const finish = () => {
      painting = false
      paintNext()
    }

    const drawBitmap = (bitmap: ImageBitmap) => {
      if (stopped) {
        bitmap.close()
        finish()
        return
      }
      if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
        canvas.width = bitmap.width
        canvas.height = bitmap.height
      }
      try {
        ctx.drawImage(bitmap, 0, 0)
      } catch {
        bitmap.close()
        finish()
        return
      }
      bitmap.close()
      ensureStream()
      if (video.paused) void video.play().catch(() => undefined)
      finish()
    }

    if (typeof createImageBitmap === 'function') {
      void createImageBitmap(blob)
        .then(drawBitmap)
        .catch(() => {
          // Fall back to Image element.
          const url = URL.createObjectURL(blob)
          const img = new Image()
          img.onload = () => {
            URL.revokeObjectURL(url)
            if (stopped) {
              finish()
              return
            }
            if (canvas.width !== img.width || canvas.height !== img.height) {
              canvas.width = img.width
              canvas.height = img.height
            }
            try {
              ctx.drawImage(img, 0, 0)
            } catch {
              finish()
              return
            }
            ensureStream()
            if (useImgFallback) video.poster = url
            if (video.paused) void video.play().catch(() => undefined)
            finish()
          }
          img.onerror = () => {
            URL.revokeObjectURL(url)
            finish()
          }
          img.src = url
        })
      return
    }

    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => {
      if (stopped) {
        URL.revokeObjectURL(url)
        finish()
        return
      }
      if (canvas.width !== img.width || canvas.height !== img.height) {
        canvas.width = img.width
        canvas.height = img.height
      }
      try {
        ctx.drawImage(img, 0, 0)
      } catch {
        URL.revokeObjectURL(url)
        finish()
        return
      }
      ensureStream()
      if (useImgFallback) {
        video.poster = url
      } else {
        URL.revokeObjectURL(url)
      }
      if (video.paused) void video.play().catch(() => undefined)
      finish()
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      finish()
    }
    img.src = url
  }

  const refreshTicket = async () => {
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
      // next tick
    }
  }

  const tick = async () => {
    if (stopped || !isActive() || fetchBusy) return
    fetchBusy = true
    try {
      const relayTicket = readSession(`lume-relay-${roomCode}`) ?? ''
      if (!relayTicket) return

      const params = new URLSearchParams({
        code: roomCode,
        ticket: relayTicket,
        session: sessionId,
        after: String(after),
      })
      const controller = new AbortController()
      const timeout = window.setTimeout(() => controller.abort(), 3_500)
      let response: Response
      try {
        response = await fetch(`/api/rooms/relay/frame?${params}`, {
          method: 'GET',
          cache: 'no-store',
          signal: controller.signal,
        })
      } finally {
        window.clearTimeout(timeout)
      }

      if (response.status === 401 || response.status === 403) {
        await refreshTicket()
        return
      }
      if (response.status === 204) {
        const nextSession = response.headers.get('x-lume-session')
        if (nextSession) sessionId = nextSession
        return
      }
      if (!response.ok) return

      const nextSession = response.headers.get('x-lume-session') ?? sessionId
      const nextSeq = Number(response.headers.get('x-lume-seq') ?? after)
      const blob = await response.blob()
      if (blob.size === 0) return

      sessionId = nextSession
      if (Number.isFinite(nextSeq)) after = nextSeq
      pendingBlob = blob
      paintNext()
    } catch {
      // Keep last frame; poll again.
    } finally {
      fetchBusy = false
    }
  }

  timer = window.setInterval(() => {
    void tick()
  }, 180)
  void tick()

  return () => {
    stopped = true
    if (timer !== null) window.clearInterval(timer)
    pendingBlob = null
    objectStream?.getTracks().forEach((track) => track.stop())
    objectStream = null
  }
}
