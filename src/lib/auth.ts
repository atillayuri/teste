const jsonHeaders = {
  'content-type': 'application/json',
  'cache-control': 'no-store',
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: jsonHeaders })
}
