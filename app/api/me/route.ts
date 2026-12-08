import { json, requirePerson } from '../../../src/lib/auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const identity = await requirePerson(request)
  if (identity instanceof Response) return identity

  return json({
    name: identity.name || 'Participante',
    email: identity.email,
    simulated: identity.simulated === true,
    visibility: identity.appVisibility,
  })
}
