function pickMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null
  const types = [
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4',
  ]
  return types.find((type) => MediaRecorder.isTypeSupported(type)) ?? null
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

/**
 * HTTPS relay for CGNAT viewers.
 * Soft-rotates every ~18s so late joiners always get a fresh WebM init
 * plus a contiguous cluster window (no MSE gaps).
 */
export function startHostRelay(input: {
  stream: MediaStream
  code: string
  hostToken: string
}): () => void {
  const mime = pickMime()
  if (!mime) return () => undefined

  let stopped = false
  let recorder: MediaRecorder | null = null
  let sessionId = ''
  let seq = 0
  let rotateTimer: number | null = null
  let nudgeTimer: number | null = null
  let chain = Promise.resolve()

  const upload = (blob: Blob, session: string, index: number) => {
    chain = chain.then(async () => {
      if (stopped || blob.size === 0) return
      const chunk = await blobToBase64(blob)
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
    })
  }

  let failCount = 0

  const startSession = () => {
    if (stopped) return
    // Mobile Safari often rejects WebM MediaRecorder — don't spin forever.
    if (failCount >= 3) return
    try {
      recorder?.stop()
    } catch {
      // Previous recorder may already be inactive.
    }

    sessionId =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `s${Date.now()}`
    seq = 0
    const session = sessionId

    try {
      recorder = new MediaRecorder(input.stream, {
        mimeType: mime,
        videoBitsPerSecond: 1_200_000,
      })
    } catch {
      try {
        recorder = new MediaRecorder(input.stream)
      } catch {
        failCount += 1
        return
      }
    }

    recorder.ondataavailable = (event) => {
      if (stopped || event.data.size === 0) return
      failCount = 0
      const index = seq
      seq += 1
      upload(event.data, session, index)
    }

    recorder.onerror = () => {
      failCount += 1
      if (!stopped && failCount < 3) window.setTimeout(startSession, 1200)
    }

    try {
      recorder.start(400)
    } catch {
      failCount += 1
      if (failCount < 3) window.setTimeout(startSession, 1200)
    }
  }

  startSession()
  rotateTimer = window.setInterval(() => {
    if (failCount >= 3) return
    startSession()
  }, 18_000)
  nudgeTimer = window.setInterval(() => {
    if (stopped || !recorder || recorder.state !== 'recording') return
    try {
      recorder.requestData()
    } catch {
      // ignore
    }
  }, 1000)

  return () => {
    stopped = true
    if (rotateTimer !== null) window.clearInterval(rotateTimer)
    if (nudgeTimer !== null) window.clearInterval(nudgeTimer)
    try {
      recorder?.stop()
    } catch {
      // ignore
    }
  }
}
