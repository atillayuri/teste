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

/** Records the live stream and uploads short HTTPS chunks for CGNAT viewers. */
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

  const startSession = () => {
    if (stopped) return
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
      recorder = new MediaRecorder(input.stream)
    }
    recorder.ondataavailable = (event) => {
      const index = seq
      seq += 1
      upload(event.data, session, index)
    }
    recorder.start(350)
  }

  startSession()
  rotateTimer = window.setInterval(startSession, 6000)

  return () => {
    stopped = true
    if (rotateTimer !== null) window.clearInterval(rotateTimer)
    try {
      recorder?.stop()
    } catch {
      // ignore
    }
  }
}
