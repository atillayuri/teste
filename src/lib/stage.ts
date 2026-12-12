import type { IdentityStage } from '../../cursor/identity'

/** Public app has no Cursor identity stage — derive from host/env. */
export function resolveStage(request: Request): IdentityStage {
  const host = new URL(request.url).hostname.toLowerCase()
  if (
    host.includes('preview') ||
    process.env.VERCEL_ENV === 'preview' ||
    process.env.CURSOR_APP_STAGE === 'preview'
  ) {
    return 'preview'
  }
  return 'production'
}
