/** Tiny black video + silent audio so PeerJS always negotiates media tracks. */
export function createPlaceholderStream(): MediaStream {
  const canvas = document.createElement('canvas')
  canvas.width = 16
  canvas.height = 16
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, 16, 16)
  }

  const stream = canvas.captureStream(5)

  try {
    const AudioContextCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const audioCtx = new AudioContextCtor()
    const oscillator = audioCtx.createOscillator()
    const gain = audioCtx.createGain()
    gain.gain.value = 0
    const dest = audioCtx.createMediaStreamDestination()
    oscillator.connect(gain)
    gain.connect(dest)
    oscillator.start()
    for (const track of dest.stream.getAudioTracks()) {
      stream.addTrack(track)
    }
  } catch {
    // Audio placeholder is optional.
  }

  return stream
}
