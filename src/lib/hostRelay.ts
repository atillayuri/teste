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

export type HostRelayHandle = {
  stop: () => void
  /** Start a fresh WebM init so a late joiner can attach MediaSource. */
  rotate: () => void
}

/**
 * HTTPS relay for CGNAT viewers.
 * Soft-rotates periodically and on demand (late join) so joiners get a
 * fresh WebM initialization segment.
 */
export function startHostRelay(input: {
  stream: MediaStream
  code: string
  hostToken: string
}): HostRelayHandle {
  const mime = pickMime()
  if (!mime) {
    return { stop: () => undefined, rotate: () => undefined }
  }

  let stopped = false
  let recorder: MediaRecorder | null = null
  let sessionId = ''
  let seq = 0
  let rotateTimer: number | null = null
  let nudgeTimer: number | null = null
  let chain = Promise.resolve()
  let rotating = false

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
    if (stopped || rotating) return
    rotating = true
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
      if (stopped || event.data.size === 0) return
      const index = seq
      seq += 1
      upload(event.data, session, index)
    }

    recorder.onerror = () => {
      rotating = false
      if (!stopped) window.setTimeout(startSession, 700)
    }

    try {
      // timeslice keeps clusters flowing; first blob carries WebM init.
      recorder.start(400)
      // Force an early init blob so late joiners don't wait on the timeslice.
      window.setTimeout(() => {
        if (stopped || !recorder || recorder.state !== 'recording') return
        try {
          recorder.requestData()
        } catch {
          // ignore
        }
      }, 120)
    } catch {
      rotating = false
      window.setTimeout(startSession, 700)
      return
    }
    rotating = false
  }

  startSession()
  // Periodic soft-rotate as a safety net for joiners who miss on-demand rotate.
  rotateTimer = window.setInterval(startSession, 12_000)
  nudgeTimer = window.setInterval(() => {
    if (stopped || !recorder || recorder.state !== 'recording') return
    try {
      recorder.requestData()
    } catch {
      // ignore
    }
  }, 1000)

  return {
    stop: () => {
      stopped = true
      if (rotateTimer !== null) window.clearInterval(rotateTimer)
      if (nudgeTimer !== null) window.clearInterval(nudgeTimer)
      try {
        recorder?.stop()
      } catch {
        // ignore
      }
    },
    rotate: () => {
      if (stopped) return
      startSession()
    },
  }
}
