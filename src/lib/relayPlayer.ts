function base64ToBuffer(value: string): ArrayBuffer {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

function base64ToBlob(value: string, mime: string): Blob {
  const buffer = base64ToBuffer(value)
  return new Blob([buffer], { type: mime || 'image/jpeg' })
}

/**
 * HTTPS relay player.
 * Prefers image frames (works on iOS). Falls back to WebM MSE when available.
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
  let mediaSource: MediaSource | null = null
  let sourceBuffer: SourceBuffer | null = null
  let objectUrl: string | null = null
  let mode: 'image' | 'webm' | null = null
  const queue: ArrayBuffer[] = []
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

  const paintImage = () => {
    if (stopped || painting || !pendingBlob || !ctx) return
    const blob = pendingBlob
    pendingBlob = null
    painting = true

    const done = () => {
      painting = false
      paintImage()
    }

    const draw = (bitmap: ImageBitmap) => {
      if (stopped) {
        bitmap.close()
        done()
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
        done()
        return
      }
      bitmap.close()
      ensureStream()
      video.dataset.lumeRelay = '1'
      if (video.paused) void video.play().catch(() => undefined)
      done()
    }

    if (typeof createImageBitmap === 'function') {
      void createImageBitmap(blob).then(draw).catch(() => {
        const url = URL.createObjectURL(blob)
        const img = new Image()
        img.onload = () => {
          URL.revokeObjectURL(url)
          if (stopped) {
            done()
            return
          }
          if (canvas.width !== img.width || canvas.height !== img.height) {
            canvas.width = img.width
            canvas.height = img.height
          }
          try {
            ctx.drawImage(img, 0, 0)
          } catch {
            done()
            return
          }
          ensureStream()
          video.dataset.lumeRelay = '1'
          if (useImgFallback) video.poster = url
          if (video.paused) void video.play().catch(() => undefined)
          done()
        }
        img.onerror = () => {
          URL.revokeObjectURL(url)
          done()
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
        done()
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
        done()
        return
      }
      ensureStream()
      video.dataset.lumeRelay = '1'
      if (useImgFallback) video.poster = url
      else URL.revokeObjectURL(url)
      if (video.paused) void video.play().catch(() => undefined)
      done()
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      done()
    }
    img.src = url
  }

  const flushWebm = () => {
    if (!sourceBuffer || sourceBuffer.updating || queue.length === 0) return
    const next = queue.shift()
    if (!next) return
    try {
      sourceBuffer.appendBuffer(next)
    } catch {
      queue.length = 0
      after = -1
      sessionId = ''
      mode = null
    }
  }

  const resetWebm = (mime: string) => {
    if (typeof MediaSource === 'undefined') return false
    sourceBuffer = null
    queue.length = 0
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    mediaSource = new MediaSource()
    objectUrl = URL.createObjectURL(mediaSource)
    video.srcObject = null
    video.src = objectUrl
    video.load()
    let ok = false
    mediaSource.addEventListener('sourceopen', () => {
      if (!mediaSource || mediaSource.readyState !== 'open') return
      for (const type of [mime, 'video/webm;codecs=vp8,opus', 'video/webm']) {
        if (!MediaSource.isTypeSupported(type)) continue
        try {
          sourceBuffer = mediaSource.addSourceBuffer(type)
          sourceBuffer.mode = 'sequence'
          sourceBuffer.addEventListener('updateend', flushWebm)
          flushWebm()
          ok = true
          return
        } catch {
          // try next
        }
      }
    })
    void video.play().catch(() => undefined)
    return ok
  }

  const tick = async () => {
    if (stopped || !isActive() || fetchBusy) return
    fetchBusy = true
    try {
      const relayTicket =
        typeof sessionStorage === 'undefined'
          ? ''
          : (sessionStorage.getItem(`lume-relay-${roomCode}`) ?? '')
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
              sessionStorage.setItem(`lume-relay-${roomCode}`, payload.relayTicket)
            }
          }
        } catch {
          // retry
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

      const isImage = data.mime.startsWith('image/')
      if (isImage) {
        mode = 'image'
        if (data.sessionId !== sessionId) {
          sessionId = data.sessionId
          after = -1
        }
        const latest = data.chunks[data.chunks.length - 1]
        if (!latest || latest.seq <= after) return
        after = latest.seq
        pendingBlob = base64ToBlob(latest.payload, data.mime)
        paintImage()
        return
      }

      // WebM path — skip entirely on browsers without MSE/WebM (iOS).
      if (typeof MediaSource === 'undefined') return
      const supportsWebm = ['video/webm;codecs=vp8,opus', 'video/webm'].some(
        (type) => MediaSource.isTypeSupported(type),
      )
      if (!supportsWebm) return

      if (data.sessionId !== sessionId || mode !== 'webm') {
        const hasInit = data.chunks.some((c) => c.seq === 0)
        if (!hasInit) return
        sessionId = data.sessionId
        after = -1
        mode = 'webm'
        resetWebm(data.mime)
      }
      for (const chunk of data.chunks) {
        if (chunk.seq <= after) continue
        queue.push(base64ToBuffer(chunk.payload))
        after = Math.max(after, chunk.seq)
      }
      flushWebm()
      if (video.paused) void video.play().catch(() => undefined)
    } catch {
      // keep polling
    } finally {
      fetchBusy = false
    }
  }

  timer = window.setInterval(() => {
    void tick()
  }, 200)
  void tick()

  return () => {
    stopped = true
    if (timer !== null) window.clearInterval(timer)
    pendingBlob = null
    objectStream?.getTracks().forEach((t) => t.stop())
    objectStream = null
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  }
}
