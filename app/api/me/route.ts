import { json } from '../../../src/lib/auth'

export const dynamic = 'force-dynamic'

/** Open app — no Cursor login required. */
export async function GET() {
  return json({
    name: 'Convidado',
    email: '',
    simulated: false,
    visibility: 'public',
    anonymous: true,
  })
}
