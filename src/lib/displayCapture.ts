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

/**
 * Try getDisplayMedia with progressive fallbacks.
 * Many mobile browsers reject audio:true or strict video constraints.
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

  const attempts: DisplayMediaStreamOptions[] = [
    // Prefer simple constraints first — best chance on Chrome Android / Safari iOS.
    { video: true, audio: false },
    { video: true, audio: true },
    {
      video: {
        frameRate: { ideal: 30 },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    },
  ]

  let lastError: unknown

  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getDisplayMedia(constraints)
    } catch (err) {
      lastError = err
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        throw new DisplayCaptureError('denied', userFacingMessage('denied'))
      }
      // NotSupportedError / TypeError / AbortError → try next constraint set
    }
  }

  if (lastError instanceof DOMException && lastError.name === 'NotSupportedError') {
    throw new DisplayCaptureError('unsupported', userFacingMessage('unsupported'))
  }

  throw new DisplayCaptureError('failed', userFacingMessage('failed'))
}
