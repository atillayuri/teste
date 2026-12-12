function pickImageMime(): { mime: string; quality: number } {
  if (typeof document !== 'undefined') {
    try {
      const probe = document.createElement('canvas')
      probe.width = 2
      probe.height = 2
      if (probe.toDataURL('image/webp').startsWith('data:image/webp')) {
        return { mime: 'image/webp', quality: 0.8 }
      }
    } catch {
      // Fall through.
    }
  }
  return { mime: 'image/jpeg', quality: 0.75 }
}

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

export type HostRelayHandle = {
  stop: () => void
  /** New session so late joiners latch onto a fresh frame stream. */
  rotate: () => void
}

/**
 * HTTPS image-frame relay for CGNAT / mobile viewers.
 * WebM+MSE fails on iOS Safari and mid-session joins; WebP/JPEG works everywhere.
 */
export function startHostRelay(input: {
  stream: MediaStream
  code: string
  hostToken: string
}): HostRelayHandle {
  let stopped = false
  let seq = 0
  let sessionId = ''
  let timer: number | null = null
  let encoding = false
  let pendingBlob: Blob | null = null
  let inFlight = 0
  const MAX_IN_FLIGHT = 3
  const { mime, quality } = pickImageMime()

  const newSession = () => {
    sessionId =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `s${Date.now()}`
    seq = 0
  }

  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.autoplay = true
  video.srcObject = input.stream
  void video.play().catch(() => undefined)

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { alpha: false })

  const pump = () => {
    if (stopped || inFlight >= MAX_IN_FLIGHT || !pendingBlob) return
    const blob = pendingBlob
    pendingBlob = null
    if (blob.size === 0) {
      pump()
      return
    }
    const session = sessionId
    const index = seq
    seq += 1
    inFlight += 1

    void (async () => {
      try {
        if (stopped || session !== sessionId) return
        const chunk = await blobToBase64(blob)
        if (stopped || session !== sessionId) return
        await fetch('/api/rooms/relay', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            code: input.code,
            hostToken: input.hostToken,
            sessionId: session,
            seq: index,
            mime,
            chunk,
          }),
        }).catch(() => undefined)
      } finally {
        inFlight = Math.max(0, inFlight - 1)
        pump()
      }
    })()
  }

  const capture = () => {
    if (stopped || !ctx || encoding) return
    if (video.readyState < 2 || video.videoWidth < 2) return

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

  newSession()
  timer = window.setInterval(capture, 220)
  capture()

  return {
    stop: () => {
      stopped = true
      if (timer !== null) window.clearInterval(timer)
      pendingBlob = null
      video.srcObject = null
      video.removeAttribute('src')
    },
    rotate: () => {
      if (stopped) return
      newSession()
      capture()
    },
  }
}
