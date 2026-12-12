function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result ?? '')
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

/**
 * HTTPS JPEG frame relay for CGNAT / no-TURN viewers.
 *
 * PR #5 serialized uploads (one at a time) so a slow POST froze the live
 * at ~1 frame per RTT. We now keep capturing, allow a couple of in-flight
 * uploads, and always prefer the newest blob so the viewer keeps moving.
 */
export function startHostRelay(input: {
  stream: MediaStream
  code: string
  hostToken: string
}): () => void {
  let stopped = false
  let seq = 0
  let timer: number | null = null
  let encoding = false
  let pendingBlob: Blob | null = null
  let inFlightUploads = 0
  const MAX_IN_FLIGHT = 2

  const sessionId =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `s${Date.now()}`

  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.autoplay = true
  video.srcObject = input.stream
  void video.play().catch(() => undefined)

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { alpha: false })

  const pump = () => {
    if (stopped || inFlightUploads >= MAX_IN_FLIGHT || !pendingBlob) return
    const blob = pendingBlob
    pendingBlob = null
    if (blob.size === 0) {
      pump()
      return
    }

    const index = seq
    seq += 1
    inFlightUploads += 1

    void (async () => {
      try {
        const chunk = await blobToBase64(blob)
        if (stopped) return
        await fetch('/api/rooms/relay', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            code: input.code,
            hostToken: input.hostToken,
            sessionId,
            seq: index,
            mime: 'image/jpeg',
            chunk,
          }),
        }).catch(() => undefined)
      } finally {
        inFlightUploads = Math.max(0, inFlightUploads - 1)
        pump()
      }
    })()
  }

  const capture = () => {
    if (stopped || !ctx || encoding) return
    if (video.readyState < 2 || video.videoWidth < 2) return

    // Compact frames so production DB POSTs finish before the next tick.
    const maxW = 720
    const scale = video.videoWidth > maxW ? maxW / video.videoWidth : 1
    const width = Math.max(2, Math.round(video.videoWidth * scale))
    const height = Math.max(2, Math.round(video.videoHeight * scale))
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }

    try {
      ctx.drawImage(video, 0, 0, width, height)
    } catch {
      return
    }

    encoding = true
    canvas.toBlob(
      (blob) => {
        encoding = false
        if (!blob || stopped) return
        pendingBlob = blob
        pump()
      },
      'image/jpeg',
      0.5,
    )
  }

  // ~2.5 fps — same cadence that felt stable before the serialize regression.
  timer = window.setInterval(capture, 400)
  capture()

  return () => {
    stopped = true
    if (timer !== null) window.clearInterval(timer)
    pendingBlob = null
    video.srcObject = null
    video.removeAttribute('src')
  }
}
