/**
 * Discord-style WebRTC video: prefer VP9/VP8 (then AV1) over H.264.
 * Applied on RTCPeerConnection transceivers before offer/answer when possible.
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
  return 50
}

type VideoCodecCap = { mimeType: string; clockRate: number; channels?: number; sdpFmtpLine?: string }

function sortedVideoCodecs(): VideoCodecCap[] | null {
  const caps = RTCRtpSender.getCapabilities?.('video')
  if (!caps?.codecs?.length) return null
  return [...caps.codecs].sort(
    (a, b) => codecRank(a.mimeType) - codecRank(b.mimeType),
  )
}

/** Prefer VP9/VP8 on every video transceiver (no-op if unsupported). */
export function preferDiscordVideoCodecs(
  pc: RTCPeerConnection | null | undefined,
): void {
  if (!pc || typeof pc.getTransceivers !== 'function') return
  const preferred = sortedVideoCodecs()
  if (!preferred?.length) return

  for (const transceiver of pc.getTransceivers()) {
    if (transceiver.receiver?.track?.kind === 'audio') continue
    const kind =
      transceiver.sender?.track?.kind ??
      transceiver.receiver?.track?.kind ??
      transceiver.mid
    // Apply to video senders/receivers; skip pure audio.
    if (kind === 'audio') continue
    try {
      if (typeof transceiver.setCodecPreferences === 'function') {
        transceiver.setCodecPreferences(preferred)
      }
    } catch {
      // Browser may reject unknown codecs; negotiation still proceeds.
    }
  }
}

/**
 * Hook createOffer/createAnswer so codec prefs stick even when PeerJS
 * negotiates immediately after peer.call / call.answer.
 */
export function installDiscordCodecHooks(
  pc: RTCPeerConnection | null | undefined,
): void {
  if (!pc || (pc as RTCPeerConnection & { __lumeCodecHooks?: boolean }).__lumeCodecHooks) {
    return
  }
  ;(pc as RTCPeerConnection & { __lumeCodecHooks?: boolean }).__lumeCodecHooks =
    true

  const apply = () => preferDiscordVideoCodecs(pc)

  type CreateFn = (options?: RTCOfferOptions) => Promise<RTCSessionDescriptionInit>

  const wrapCreate = (original: CreateFn): CreateFn => {
    return async (options?: RTCOfferOptions) => {
      apply()
      const desc = await original.call(pc, options)
      if (desc?.sdp) {
        desc.sdp = preferVp8Vp9InSdp(desc.sdp)
      }
      return desc
    }
  }

  try {
    const offerOrig = pc.createOffer.bind(pc) as CreateFn
    const answerOrig = pc.createAnswer.bind(pc) as CreateFn
    pc.createOffer = wrapCreate(offerOrig) as typeof pc.createOffer
    pc.createAnswer = wrapCreate(answerOrig) as typeof pc.createAnswer
  } catch {
    apply()
  }
}

/** Reorder m=video payload types so VP9/VP8 (then AV1) lead the list. */
export function preferVp8Vp9InSdp(sdp: string): string {
  const lines = sdp.split(/\r\n|\n|\r/)
  const videoPts = new Map<string, string>() // pt -> codec name upper

  for (const line of lines) {
    const m = /^a=rtpmap:(\d+)\s+([A-Za-z0-9\-]+)\//i.exec(line)
    if (m) videoPts.set(m[1], m[2].toUpperCase())
  }

  const rankPt = (pt: string): number => {
    const name = videoPts.get(pt) ?? ''
    if (name.startsWith('VP9')) return 0
    if (name.startsWith('VP8')) return 1
    if (name.startsWith('AV1')) return 2
    if (name.startsWith('H264') || name.startsWith('H.264')) return 3
    return 40
  }

  return lines
    .map((line) => {
      if (!line.startsWith('m=video ')) return line
      const parts = line.split(' ')
      // m=video port proto pt pt pt...
      if (parts.length < 4) return line
      const head = parts.slice(0, 3)
      const payloads = parts.slice(3)
      const sorted = [...payloads].sort((a, b) => rankPt(a) - rankPt(b))
      return [...head, ...sorted].join(' ')
    })
    .join('\r\n')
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
    // Prefer maintaining resolution for screen content when the stack supports it.
    ;(params as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference =
      'maintain-resolution'
    await sender.setParameters(params)
  } catch {
    // Optional tuning.
  }
}
