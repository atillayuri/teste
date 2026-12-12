/**
 * Discord-style WebRTC video: prefer VP9/VP8 (then AV1) over H.264.
 * Only touches video transceivers — never audio — and avoids SDP munging
 * that can break PeerJS renegotiation mid-call.
 */

const VIDEO_CODEC_RANK: Record<string, number> = {
  VP9: 0,
  VP8: 1,
  AV1: 2,
  H264: 3,
  'H.264': 3,
}

function codecRank(mimeType: string): number {
  const name = mimeType.split('/')[1]?.toUpperCase() ?? ''
  for (const key of Object.keys(VIDEO_CODEC_RANK)) {
    if (name.startsWith(key)) return VIDEO_CODEC_RANK[key]
  }
  // Keep RTX/RED/ULPFEC near their associated codecs (stable relative order).
  if (name === 'RTX' || name === 'RED' || name === 'ULPFEC') return 20
  return 50
}

type VideoCodecCap = {
  mimeType: string
  clockRate: number
  channels?: number
  sdpFmtpLine?: string
}

function sortedVideoCodecs(): VideoCodecCap[] | null {
  const caps = RTCRtpSender.getCapabilities?.('video')
  if (!caps?.codecs?.length) return null
  return [...caps.codecs].sort(
    (a, b) => codecRank(a.mimeType) - codecRank(b.mimeType),
  )
}

function isVideoTransceiver(transceiver: RTCRtpTransceiver): boolean {
  const kind =
    transceiver.sender?.track?.kind ?? transceiver.receiver?.track?.kind
  if (kind === 'audio') return false
  if (kind === 'video') return true
  // No track yet — only treat as video if mid suggests it, else skip.
  return false
}

/** Prefer VP9/VP8 on video transceivers only (no-op if unsupported). */
export function preferDiscordVideoCodecs(
  pc: RTCPeerConnection | null | undefined,
): void {
  if (!pc || typeof pc.getTransceivers !== 'function') return
  const preferred = sortedVideoCodecs()
  if (!preferred?.length) return

  for (const transceiver of pc.getTransceivers()) {
    if (!isVideoTransceiver(transceiver)) continue
    try {
      if (typeof transceiver.setCodecPreferences === 'function') {
        transceiver.setCodecPreferences(preferred)
      }
    } catch {
      // Browser may reject; negotiation still proceeds with defaults.
    }
  }
}

/**
 * Apply codec prefs once tracks exist. Does not wrap createOffer/createAnswer
 * (wrapping + SDP munging caused renegotiation failures / flash-black).
 */
export function installDiscordCodecHooks(
  pc: RTCPeerConnection | null | undefined,
): void {
  if (!pc) return
  preferDiscordVideoCodecs(pc)
  const onTrack = () => preferDiscordVideoCodecs(pc)
  pc.addEventListener('track', onTrack)
}

/** Tune video sender like a screen-share: high bitrate, no forced downscale. */
export async function tuneScreenShareSender(
  sender: RTCRtpSender,
): Promise<void> {
  if (sender.track?.kind !== 'video') return
  try {
    const params = sender.getParameters()
    if (!params.encodings?.length) {
      params.encodings = [{}]
    }
    for (const encoding of params.encodings) {
      encoding.scaleResolutionDownBy = 1
      encoding.maxBitrate = 12_000_000
      encoding.maxFramerate = 60
    }
    ;(
      params as RTCRtpSendParameters & { degradationPreference?: string }
    ).degradationPreference = 'maintain-resolution'
    await sender.setParameters(params)
  } catch {
    // Optional tuning.
  }
}

/**
 * Swap tracks on an existing PeerConnection instead of closing the call
 * (avoids the flash where video appears then vanishes on renegotiation).
 */
export async function replaceOutboundTracks(
  pc: RTCPeerConnection,
  stream: MediaStream,
): Promise<boolean> {
  try {
    const senders = pc.getSenders()
    for (const track of stream.getTracks()) {
      const sender = senders.find((s) => s.track?.kind === track.kind)
      if (sender) {
        await sender.replaceTrack(track)
      } else if (typeof pc.addTrack === 'function') {
        pc.addTrack(track, stream)
      }
    }
    for (const sender of pc.getSenders()) {
      void tuneScreenShareSender(sender)
    }
    preferDiscordVideoCodecs(pc)
    return true
  } catch {
    return false
  }
}
