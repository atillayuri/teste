export type DisplayCaptureFailure =
  | 'unsupported'
  | 'denied'
  | 'secure_context'
  | 'failed'

export class DisplayCaptureError extends Error {
  readonly reason: DisplayCaptureFailure

  constructor(reason: DisplayCaptureFailure, message: string) {
    super(message)
    this.name = 'DisplayCaptureError'
    this.reason = reason
  }
}

function isMobileBrowser(): boolean {
  if (typeof navigator === 'undefined') return false
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
}

function isIos(): boolean {
  if (typeof navigator === 'undefined') return false
  return /iPhone|iPad|iPod/i.test(navigator.userAgent)
}

function nativeDisplaySize(): { width: number; height: number } {
  if (typeof window === 'undefined') {
    return { width: 3840, height: 2160 }
  }
  const dpr = window.devicePixelRatio || 1
  return {
    width: Math.max(1, Math.round(window.screen.width * dpr)),
    height: Math.max(1, Math.round(window.screen.height * dpr)),
  }
}

/** Whether this browser can attempt screen capture. */
export function canAttemptDisplayCapture(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function'
  )
}

export function displayCaptureSupportHint(): string | null {
  if (typeof window === 'undefined') return null
  if (!window.isSecureContext) {
    return 'A captura de tela só funciona em conexão segura (HTTPS).'
  }
  if (typeof navigator.mediaDevices?.getDisplayMedia !== 'function') {
    if (isIos()) {
      return 'Neste iPhone/iPad, abra no Safari (iOS 17 ou superior) para transmitir, ou use um computador com Chrome ou Edge. Assistir salas neste aparelho continua ok.'
    }
    if (isMobileBrowser()) {
      return 'Neste celular, use o Chrome atualizado no Android ou um computador para transmitir a tela.'
    }
    return 'Este navegador não oferece compartilhamento de tela. Use Chrome, Edge ou Firefox no computador.'
  }
  return null
}

function userFacingMessage(reason: DisplayCaptureFailure): string {
  switch (reason) {
    case 'denied':
      return 'Permissão de tela negada. Toque de novo em Iniciar e permita o compartilhamento.'
    case 'secure_context':
      return 'A captura de tela só funciona em HTTPS.'
    case 'unsupported':
      return (
        displayCaptureSupportHint() ??
        'Este navegador não oferece compartilhamento de tela.'
      )
    default:
      if (isIos()) {
        return 'O Chrome no iPhone não consegue capturar a tela. Abra este link no Safari (iOS 17+) ou transmita de um computador com Chrome/Edge.'
      }
      if (isMobileBrowser()) {
        return 'Não foi possível capturar a tela neste celular. No Android, atualize o Chrome; no iPhone, use o Safari ou um computador.'
      }
      return 'Não foi possível capturar a tela. Tente o Chrome ou Edge no computador e permita o compartilhamento.'
  }
}

/** Prefer full native pixels and sharp text for screen share. */
export async function preferNativeVideoTrack(
  track: MediaStreamTrack,
): Promise<void> {
  if (track.kind !== 'video') return

  try {
    track.contentHint = 'detail'
  } catch {
    // Older browsers may not support contentHint.
  }

  const { width, height } = nativeDisplaySize()
  try {
    await track.applyConstraints({
      width: { ideal: width },
      height: { ideal: height },
      frameRate: { ideal: 60, max: 60 },
    })
  } catch {
    // Keep the track's native capture settings.
  }
}

/** Keep WebRTC from downscaling the shared screen. */
export async function unlockSenderNativeResolution(
  sender: RTCRtpSender,
): Promise<void> {
  if (sender.track?.kind !== 'video') return
  try {
    const params = sender.getParameters()
    const encodings = params.encodings?.length ? params.encodings : [{}]
    for (const encoding of encodings) {
      encoding.scaleResolutionDownBy = 1
      encoding.maxBitrate = 12_000_000
      encoding.maxFramerate = 60
    }
    params.encodings = encodings
    await sender.setParameters(params)
  } catch {
    // Browser may reject parameter tweaks; capture still proceeds.
  }
}

/**
 * Try getDisplayMedia with progressive fallbacks, preferring native resolution.
 */
export async function captureDisplayStream(): Promise<MediaStream> {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    throw new DisplayCaptureError(
      'secure_context',
      userFacingMessage('secure_context'),
    )
  }

  if (typeof navigator.mediaDevices?.getDisplayMedia !== 'function') {
    throw new DisplayCaptureError('unsupported', userFacingMessage('unsupported'))
  }

  const { width, height } = nativeDisplaySize()

  const attempts: DisplayMediaStreamOptions[] = [
    {
      video: {
        width: { ideal: width },
        height: { ideal: height },
        frameRate: { ideal: 60, max: 60 },
      },
      audio: false,
      // @ts-expect-error preferCurrentTab is Chromium-only
      preferCurrentTab: false,
    },
    {
      video: {
        width: { ideal: width },
        height: { ideal: height },
        frameRate: { ideal: 30 },
      },
      audio: true,
    },
    { video: true, audio: false },
    { video: true, audio: true },
  ]

  let lastError: unknown

  for (const constraints of attempts) {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia(constraints)
      const videoTrack = stream.getVideoTracks()[0]
      if (videoTrack) {
        await preferNativeVideoTrack(videoTrack)
      }
      return stream
    } catch (err) {
      lastError = err
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        throw new DisplayCaptureError('denied', userFacingMessage('denied'))
      }
    }
  }

  if (lastError instanceof DOMException && lastError.name === 'NotSupportedError') {
    throw new DisplayCaptureError('unsupported', userFacingMessage('unsupported'))
  }

  throw new DisplayCaptureError('failed', userFacingMessage('failed'))
}
