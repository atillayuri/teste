function base64ToBuffer(value: string): ArrayBuffer {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

/** Plays the HTTPS relay when direct WebRTC video never arrives. */
export function startRelayPlayer(
  video: HTMLVideoElement,
  roomCode: string,
  isActive: () => boolean,
): () => void {
  let stopped = false
  let timer: number | null = null
  let sessionId = ''
  let after = -1
  let mediaSource: MediaSource | null = null
  let sourceBuffer: SourceBuffer | null = null
  let objectUrl: string | null = null
  let fatal = false
  let waitingForInit = false
  const queue: ArrayBuffer[] = []
  let mime = 'video/webm;codecs=vp8,opus'

  const flush = () => {
    if (!sourceBuffer || sourceBuffer.updating || queue.length === 0) return
    const next = queue.shift()
    if (!next) return
    try {
      sourceBuffer.appendBuffer(next)
    } catch {
      // Init/cluster mismatch — rebuild from the start of the session.
      fatal = true
      waitingForInit = true
      queue.length = 0
      after = -1
      sessionId = ''
    }
  }

  const reset = (nextMime: string) => {
    mime = nextMime || mime
    sourceBuffer = null
    queue.length = 0
    fatal = false
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    mediaSource = new MediaSource()
    objectUrl = URL.createObjectURL(mediaSource)
    video.srcObject = null
    video.src = objectUrl
    video.load()
    mediaSource.addEventListener('sourceopen', () => {
      if (!mediaSource || mediaSource.readyState !== 'open') return
      const candidates = [
        mime,
        'video/webm;codecs=vp8,opus',
        'video/webm;codecs=vp8',
        'video/webm',
      ]
      for (const type of candidates) {
        if (!MediaSource.isTypeSupported(type)) continue
        try {
          sourceBuffer = mediaSource.addSourceBuffer(type)
          sourceBuffer.mode = 'sequence'
          sourceBuffer.addEventListener('updateend', flush)
          flush()
          return
        } catch {
          // Try the next supported container.
        }
      }
    })
    void video.play().catch(() => undefined)
  }

  const tick = async () => {
    if (stopped || !isActive()) return
    if (typeof MediaSource === 'undefined') return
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
          // Always restart from init after a fatal append or session gap.
          sessionId: fatal || waitingForInit ? '' : sessionId,
          after: fatal || waitingForInit ? -1 : after,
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
          // Retry on the next tick.
        }
        return
      }
      if (!response.ok) return

      const data = (await response.json()) as {
        sessionId: string
        mime: string
        chunks: { seq: number; payload: string }[]
      }
      if (!data.sessionId) return
      // Init not ready yet — keep polling without advancing.
      if (data.chunks.length === 0) return

      const hasInit = data.chunks.some((chunk) => chunk.seq === 0)
      const newSession = data.sessionId !== sessionId || fatal || waitingForInit

      if (newSession) {
        if (!hasInit) {
          // Late join before host uploaded seq 0 — wait.
          waitingForInit = true
          return
        }
        sessionId = data.sessionId
        after = -1
        waitingForInit = false
        reset(data.mime)
      }

      for (const chunk of data.chunks) {
        if (chunk.seq <= after) continue
        queue.push(base64ToBuffer(chunk.payload))
        after = Math.max(after, chunk.seq)
      }
      flush()
      if (video.paused) void video.play().catch(() => undefined)
    } catch {
      // Keep polling; the live may start a moment later.
    }
  }

  timer = window.setInterval(() => {
    void tick()
  }, 300)
  void tick()

  return () => {
    stopped = true
    if (timer !== null) window.clearInterval(timer)
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    if (video.src && !video.srcObject) {
      video.removeAttribute('src')
      video.load()
    }
  }
}
