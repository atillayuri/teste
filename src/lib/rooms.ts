import type { IdentityStage } from '../../cursor/identity'
import { sql } from './db'
import {
  createCallToken,
  createHostToken,
  createPeerId,
  createRoomCode,
  createViewerId,
  ROOM_TTL_MS,
  TOKEN_TTL_MS,
} from './roomCodes'

type RoomRow = {
  code: string
  host_sub: string
  peer_id: string
  stage: string
  expires_at: string | Date
}

export async function purgeExpired(stage: IdentityStage): Promise<void> {
  await sql(`delete from rooms where stage = $1 and expires_at <= now()`, [stage])
}

export async function createRoom(
  stage: IdentityStage,
): Promise<{ code: string; peerId: string; hostToken: string }> {
  await purgeExpired(stage)

  const expiresAt = new Date(Date.now() + ROOM_TTL_MS).toISOString()
  const hostToken = createHostToken()

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = createRoomCode()
    const peerId = createPeerId()
    try {
      await sql(
        `insert into rooms (code, host_sub, peer_id, expires_at, stage)
         values ($1, $2, $3, $4, $5)`,
        [code, hostToken, peerId, expiresAt, stage],
      )
      return { code, peerId, hostToken }
    } catch {
      // Retry on rare primary-key collisions.
    }
  }

  throw new Error('room_create_failed')
}

export async function getActiveRoom(
  code: string,
  stage: IdentityStage,
): Promise<RoomRow | null> {
  const rows = await sql<RoomRow>(
    `select code, host_sub, peer_id, stage, expires_at
     from rooms
     where code = $1 and stage = $2 and expires_at > now()`,
    [code, stage],
  )
  return rows[0] ?? null
}

export async function issueCallToken(
  roomCode: string,
  stage: IdentityStage,
): Promise<string> {
  await purgeExpired(stage)

  const token = createCallToken()
  const viewerId = createViewerId()
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString()
  await sql(
    `insert into call_tokens (token, room_code, viewer_sub, expires_at, stage)
     values ($1, $2, $3, $4, $5)`,
    [token, roomCode, viewerId, expiresAt, stage],
  )
  return token
}

export async function verifyCallToken(input: {
  roomCode: string
  callToken: string
  hostToken: string
  stage: IdentityStage
}): Promise<{ viewerSub: string } | null> {
  const rooms = await sql<RoomRow>(
    `select code, host_sub, peer_id, stage, expires_at
     from rooms
     where code = $1
       and host_sub = $2
       and stage = $3
       and expires_at > now()`,
    [input.roomCode, input.hostToken, input.stage],
  )
  const room = rooms[0]
  if (!room) return null

  const tokens = await sql<{ viewer_sub: string }>(
    `update call_tokens
     set consumed_at = now()
     where token = $1
       and room_code = $2
       and stage = $3
       and expires_at > now()
       and consumed_at is null
     returning viewer_sub`,
    [input.callToken, input.roomCode, input.stage],
  )
  const token = tokens[0]
  if (!token) return null

  return { viewerSub: token.viewer_sub }
}

export async function endRoom(
  code: string,
  hostToken: string,
  stage: IdentityStage,
): Promise<boolean> {
  const rows = await sql<{ code: string }>(
    `delete from rooms
     where code = $1 and host_sub = $2 and stage = $3
     returning code`,
    [code, hostToken, stage],
  )
  return rows.length > 0
}
