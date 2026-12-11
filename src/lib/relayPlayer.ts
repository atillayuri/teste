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
  const queue: ArrayBuffer[] = []
  let mime = 'video/webm;codecs=vp8,opus'

  const flush = () => {
    if (!sourceBuffer || sourceBuffer.updating || queue.length === 0) return
    const next = queue.shift()
    if (!next) return
    try {
      sourceBuffer.appendBuffer(next)
    } catch {
      // Drop a bad chunk and keep going on the next session.
    }
  }

  const reset = (nextMime: string) => {
    mime = nextMime || mime
    sourceBuffer = null
    queue.length = 0
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    mediaSource = new MediaSource()
    objectUrl = URL.createObjectURL(mediaSource)
    video.srcObject = null
    video.src = objectUrl
    mediaSource.addEventListener('sourceopen', () => {
      if (!mediaSource) return
      const candidates = [mime, 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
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
          sessionId,
          after,
        }),
      })
      if (!response.ok) return
      const data = (await response.json()) as {
        sessionId: string
        mime: string
        chunks: { seq: number; payload: string }[]
      }
      if (!data.sessionId || data.chunks.length === 0) return
      if (data.sessionId !== sessionId) {
        sessionId = data.sessionId
        after = -1
        reset(data.mime)
      }
      for (const chunk of data.chunks) {
        queue.push(base64ToBuffer(chunk.payload))
        after = Math.max(after, chunk.seq)
      }
      flush()
      void video.play().catch(() => undefined)
    } catch {
      // Keep polling; the live may start a moment later.
    }
  }

  timer = window.setInterval(() => {
    void tick()
  }, 400)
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
