import { sql } from './db'
import {
  createCallToken,
  createPeerId,
  createRoomCode,
  ROOM_TTL_MS,
  TOKEN_TTL_MS,
} from './roomCodes'

type RoomRow = {
  code: string
  host_sub: string
  peer_id: string
  expires_at: string | Date
}

export async function createRoom(hostSub: string): Promise<{
  code: string
  peerId: string
}> {
  const expiresAt = new Date(Date.now() + ROOM_TTL_MS).toISOString()

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = createRoomCode()
    const peerId = createPeerId()
    try {
      await sql(
        `insert into rooms (code, host_sub, peer_id, expires_at)
         values ($1, $2, $3, $4)`,
        [code, hostSub, peerId, expiresAt],
      )
      return { code, peerId }
    } catch {
      // Retry on rare primary-key collisions.
    }
  }

  throw new Error('room_create_failed')
}

export async function getActiveRoom(code: string): Promise<RoomRow | null> {
  const rows = await sql<RoomRow>(
    `select code, host_sub, peer_id, expires_at
     from rooms
     where code = $1 and expires_at > now()`,
    [code],
  )
  return rows[0] ?? null
}

export async function issueCallToken(
  roomCode: string,
  viewerSub: string,
): Promise<string> {
  const token = createCallToken()
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString()
  await sql(
    `insert into call_tokens (token, room_code, viewer_sub, expires_at)
     values ($1, $2, $3, $4)`,
    [token, roomCode, viewerSub, expiresAt],
  )
  return token
}

export async function verifyCallToken(input: {
  roomCode: string
  callToken: string
  hostSub: string
}): Promise<{ viewerSub: string } | null> {
  const rooms = await sql<RoomRow>(
    `select code, host_sub, peer_id, expires_at
     from rooms
     where code = $1 and host_sub = $2 and expires_at > now()`,
    [input.roomCode, input.hostSub],
  )
  const room = rooms[0]
  if (!room) return null

  const tokens = await sql<{ viewer_sub: string }>(
    `select viewer_sub
     from call_tokens
     where token = $1
       and room_code = $2
       and expires_at > now()`,
    [input.callToken, input.roomCode],
  )
  const token = tokens[0]
  if (!token) return null

  return { viewerSub: token.viewer_sub }
}

export async function endRoom(code: string, hostSub: string): Promise<boolean> {
  const rows = await sql<{ code: string }>(
    `delete from rooms where code = $1 and host_sub = $2 returning code`,
    [code, hostSub],
  )
  return rows.length > 0
}
