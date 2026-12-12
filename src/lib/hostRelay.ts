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
 * Drops queued uploads so the viewer always gets the freshest frame.
 */
export function startHostRelay(input: {
  stream: MediaStream
  code: string
  hostToken: string
}): () => void {
  let stopped = false
  let seq = 0
  let timer: number | null = null
  let inFlight = false
  let pendingBlob: Blob | null = null
  let uploading = false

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

  const flushUpload = () => {
    if (stopped || uploading || !pendingBlob) return
    const blob = pendingBlob
    pendingBlob = null
    const index = seq
    seq += 1
    uploading = true

    void (async () => {
      try {
        if (blob.size === 0) return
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
        uploading = false
        // Upload only the newest frame waiting after this one.
        if (pendingBlob) flushUpload()
      }
    })()
  }

  const capture = () => {
    if (stopped || !ctx || inFlight) return
    if (video.readyState < 2 || video.videoWidth < 2) return

    // Smaller frames = less upload lag on mobile networks.
    const maxW = 960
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

    inFlight = true
    canvas.toBlob(
      (blob) => {
        inFlight = false
        if (!blob || stopped) return
        pendingBlob = blob
        flushUpload()
      },
      'image/jpeg',
      0.58,
    )
  }

  // ~3.3 fps under the 240/min upload budget.
  timer = window.setInterval(capture, 300)
  capture()

  return () => {
    stopped = true
    if (timer !== null) window.clearInterval(timer)
    pendingBlob = null
    video.srcObject = null
    video.removeAttribute('src')
  }
}
