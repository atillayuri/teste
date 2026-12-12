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
 * MediaRecorder→MSE WebM is unreliable across browsers; JPEG works everywhere.
 */
export function startHostRelay(input: {
  stream: MediaStream
  code: string
  hostToken: string
}): () => void {
  let stopped = false
  let seq = 0
  let chain = Promise.resolve()
  let timer: number | null = null
  let inFlight = false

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

  const upload = (blob: Blob, index: number) => {
    chain = chain.then(async () => {
      if (stopped || blob.size === 0) return
      const chunk = await blobToBase64(blob)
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
    })
  }

  const capture = () => {
    if (stopped || !ctx || inFlight) return
    if (video.readyState < 2 || video.videoWidth < 2) return

    const maxW = 1280
    const scale =
      video.videoWidth > maxW ? maxW / video.videoWidth : 1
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
    const index = seq
    seq += 1
    canvas.toBlob(
      (blob) => {
        inFlight = false
        if (!blob || stopped) return
        upload(blob, index)
      },
      'image/jpeg',
      0.72,
    )
  }

  // ~2.5 fps keeps us under the upload rate limit while staying watchable.
  timer = window.setInterval(capture, 400)
  capture()

  return () => {
    stopped = true
    if (timer !== null) window.clearInterval(timer)
    video.srcObject = null
    video.removeAttribute('src')
  }
}
