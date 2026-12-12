/** True only when both dimensions are known and look like our 16×16 placeholder. */
export function trackLooksLikePlaceholder(track: MediaStreamTrack): boolean {
  const settings = track.getSettings?.() ?? {}
  const width = settings.width
  const height = settings.height
  return (
    typeof width === 'number' &&
    typeof height === 'number' &&
    width > 0 &&
    height > 0 &&
    width <= 32 &&
    height <= 32
  )
}

/**
 * True when a track looks like real shared video (not the 16×16 placeholder).
 * If settings omit size (common on remote PeerJS tracks), we still treat a
 * live enabled non-placeholder track as potentially live — the UI must
 * confirm with videoElementHasPicture before leaving the JPEG relay.
 */
export function streamHasLiveVideo(stream: MediaStream | null): boolean {
  if (!stream) return false
  return stream.getVideoTracks().some((track) => {
    if (track.readyState !== 'live' || !track.enabled) return false
    if (trackLooksLikePlaceholder(track)) return false
    return true
  })
}

/** Safer for deciding to leave JPEG relay — needs known large dimensions. */
export function streamHasProvenLiveVideo(stream: MediaStream | null): boolean {
  if (!stream) return false
  return stream.getVideoTracks().some((track) => {
    if (track.readyState !== 'live' || !track.enabled) return false
    if (trackLooksLikePlaceholder(track)) return false
    const settings = track.getSettings?.() ?? {}
    const width = settings.width
    const height = settings.height
    return (
      typeof width === 'number' &&
      typeof height === 'number' &&
      width > 32 &&
      height > 32
    )
  })
}

export function videoElementHasPicture(video: HTMLVideoElement | null): boolean {
  if (!video) return false
  return video.videoWidth > 32 && video.videoHeight > 32
}
