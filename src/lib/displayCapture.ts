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

export function isMobileBrowser(): boolean {
  if (typeof navigator === 'undefined') return false
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
}

export function isIos(): boolean {
  if (typeof navigator === 'undefined') return false
  // iPadOS 13+ may report as Mac; check touch points too.
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/i.test(ua)) return true
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
}

/** Chrome/Firefox/Edge on iOS — all use WebKit but usually without getDisplayMedia. */
export function isIosNonSafari(): boolean {
  if (!isIos()) return false
  const ua = navigator.userAgent
  // CriOS = Chrome iOS, FxiOS = Firefox, EdgiOS = Edge. Safari has Version/… Mobile/… without those.
  return /CriOS|FxiOS|EdgiOS|OPiOS|YaBrowser/i.test(ua)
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

export type CaptureSupport = {
  canShareScreen: boolean
  preferCamera: boolean
  tip: string | null
}

export function getCaptureSupport(): CaptureSupport {
  if (typeof window === 'undefined') {
    return { canShareScreen: false, preferCamera: false, tip: null }
  }

  if (!window.isSecureContext) {
    return {
      canShareScreen: false,
      preferCamera: false,
      tip: 'A captura só funciona em conexão segura (HTTPS).',
    }
  }

  const canShareScreen = typeof navigator.mediaDevices?.getDisplayMedia === 'function'

  if (canShareScreen) {
    return { canShareScreen: true, preferCamera: false, tip: null }
  }

  if (isIosNonSafari()) {
    return {
      canShareScreen: false,
      preferCamera: true,
      tip: 'No Chrome (e outros apps) do iPhone a Apple não libera a tela do sistema. Use a câmera aqui, ou abra este link no Safari para compartilhar a tela.',
    }
  }

  if (isIos()) {
    return {
      canShareScreen: false,
      preferCamera: true,
      tip: 'Neste aparelho a tela do sistema não está disponível neste modo. Toque em Usar câmera para transmitir agora.',
    }
  }

  if (isMobileBrowser()) {
    return {
      canShareScreen: false,
      preferCamera: true,
      tip: 'Neste celular a captura de tela não está disponível. Use a câmera ou transmita de um computador.',
    }
  }

  return {
    canShareScreen: false,
    preferCamera: false,
    tip: 'Este navegador não oferece compartilhamento de tela. Use Chrome, Edge ou Firefox no computador.',
  }
}

/** @deprecated use getCaptureSupport().tip */
export function displayCaptureSupportHint(): string | null {
  return getCaptureSupport().tip
}

function userFacingMessage(reason: DisplayCaptureFailure): string {
  switch (reason) {
    case 'denied':
      return 'Permissão de tela negada. Toque de novo e permita o compartilhamento.'
    case 'secure_context':
      return 'A captura de tela só funciona em HTTPS.'
    case 'unsupported':
      if (isIosNonSafari()) {
        return 'O Chrome no iPhone não captura a tela do sistema. Toque em Usar câmera, ou abra o Lume no Safari.'
      }
      return (
        getCaptureSupport().tip ??
        'Este navegador não oferece compartilhamento de tela.'
      )
    default:
      if (isIosNonSafari()) {
        return 'Não deu para capturar a tela neste app. Use a câmera ou abra no Safari.'
      }
      if (isMobileBrowser()) {
        return 'Não foi possível capturar a tela. Use a câmera ou um computador.'
      }
      return 'Não foi possível capturar a tela. Tente o Chrome ou Edge no computador.'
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

  // Prefer tab/app audio only — never whole-PC "system audio".
  // Chromium: systemAudio:'exclude' hides the system-audio checkbox; tab audio still works.
  const attempts: DisplayMediaStreamOptions[] = [
    {
      video: {
        width: { ideal: width },
        height: { ideal: height },
        frameRate: { ideal: 30, max: 60 },
      },
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      ...({
        systemAudio: 'exclude',
        preferCurrentTab: false,
        surfaceSwitching: 'include',
        selfBrowserSurface: 'include',
      } as object),
    } as DisplayMediaStreamOptions,
    {
      video: {
        width: { ideal: width },
        height: { ideal: height },
        frameRate: { ideal: 30 },
      },
      audio: true,
      ...({ systemAudio: 'exclude' } as object),
    } as DisplayMediaStreamOptions,
    { video: true, audio: true, ...({ systemAudio: 'exclude' } as object) },
    {
      video: {
        width: { ideal: width },
        height: { ideal: height },
      },
      audio: false,
    },
    { video: true, audio: false },
  ]

  let lastError: unknown

  for (const constraints of attempts) {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia(constraints)
      const videoTrack = stream.getVideoTracks()[0]
      if (videoTrack) {
        await preferNativeVideoTrack(videoTrack)
      }
      const audioTrack = stream.getAudioTracks()[0]
      if (audioTrack) {
        try {
          audioTrack.contentHint = 'music'
        } catch {
          // optional
        }
      }
      // Return on first successful picker result (do not prompt again).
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
