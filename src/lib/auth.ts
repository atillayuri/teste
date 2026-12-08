import {
  requireIdentity,
  requireTeamRole,
  type VerifiedIdentity,
} from '../../cursor/identity'

const jsonHeaders = {
  'content-type': 'application/json',
  'cache-control': 'private, no-store',
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: jsonHeaders })
}

/** Only signed-in people (not API keys) who may open a private/team app. */
export async function requirePerson(
  request: Request,
): Promise<Extract<VerifiedIdentity, { kind: 'person' }> | Response> {
  const identity = await requireIdentity(request)
  if (identity instanceof Response) {
    return Response.json(
      { error: 'unauthorized', reason: 'sign_in_required' },
      { status: 401, headers: jsonHeaders },
    )
  }

  if (identity.kind !== 'person') {
    return json({ error: 'forbidden', reason: 'persons_only' }, 403)
  }

  if (identity.appVisibility === 'team') {
    const team = requireTeamRole(identity, ['admin', 'member'])
    if (team instanceof Response) {
      return Response.json(
        { error: 'forbidden', reason: 'team_only' },
        { status: 403, headers: jsonHeaders },
      )
    }
    return team as Extract<VerifiedIdentity, { kind: 'person' }>
  }

  return identity
}
