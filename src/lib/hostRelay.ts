function pickImageMime(): { mime: string; quality: number } {
  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas')
      canvas.width = 2
      canvas.height = 2
      if (canvas.toDataURL('image/webp').startsWith('data:image/webp')) {
        // WebP ~30% smaller than JPEG at similar visual quality.
        return { mime: 'image/webp', quality: 0.82 }
      }
    } catch {
      // Fall through to JPEG.
    }
  }
  return { mime: 'image/jpeg', quality: 0.78 }
}

/**
 * HTTPS image-frame relay for CGNAT / no-TURN viewers.
 * Binary WebP/JPEG uploads + single-row DB upsert keep quality high without freeze.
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
  const MAX_IN_FLIGHT = 3
  const { mime, quality } = pickImageMime()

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
        if (stopped) return
        await fetch('/api/rooms/relay/frame', {
          method: 'POST',
          headers: {
            'content-type': mime,
            'x-lume-code': input.code,
            'x-lume-host-token': input.hostToken,
            'x-lume-session': sessionId,
            'x-lume-seq': String(index),
            'x-lume-mime': mime,
          },
          body: blob,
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

    // Good visual quality — transport is binary + upsert, not heavily compressed mush.
    const maxW = 1280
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
      mime,
      quality,
    )
  }

  // ~5 fps — binary frames + concurrent uploads stay fluid at this cadence.
  timer = window.setInterval(capture, 200)
  capture()

  return () => {
    stopped = true
    if (timer !== null) window.clearInterval(timer)
    pendingBlob = null
    video.srcObject = null
    video.removeAttribute('src')
  }
}
