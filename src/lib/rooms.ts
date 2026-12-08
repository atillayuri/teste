import type { IdentityStage } from '../../cursor/identity'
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
  stage: string
  expires_at: string | Date
}

export const MAX_ACTIVE_ROOMS_PER_HOST = 3
export const MAX_ROOMS_CREATED_PER_HOUR = 8
export const MAX_JOINS_PER_5_MIN = 20

export class RoomLimitError extends Error {
  readonly code: 'active_room_limit' | 'create_rate_limit' | 'join_rate_limit'

  constructor(code: RoomLimitError['code']) {
    super(code)
    this.name = 'RoomLimitError'
    this.code = code
  }
}

export async function purgeExpired(stage: IdentityStage): Promise<void> {
  await sql(`delete from rooms where stage = $1 and expires_at <= now()`, [stage])
}

export async function createRoom(
  hostSub: string,
  stage: IdentityStage,
): Promise<{ code: string; peerId: string }> {
  await purgeExpired(stage)

  const active = await sql<{ count: string | number }>(
    `select count(*)::int as count
     from rooms
     where host_sub = $1 and stage = $2 and expires_at > now()`,
    [hostSub, stage],
  )
  if (Number(active[0]?.count ?? 0) >= MAX_ACTIVE_ROOMS_PER_HOST) {
    throw new RoomLimitError('active_room_limit')
  }

  const recent = await sql<{ count: string | number }>(
    `select count(*)::int as count
     from rooms
     where host_sub = $1 and stage = $2 and created_at > now() - interval '1 hour'`,
    [hostSub, stage],
  )
  if (Number(recent[0]?.count ?? 0) >= MAX_ROOMS_CREATED_PER_HOUR) {
    throw new RoomLimitError('create_rate_limit')
  }

  const expiresAt = new Date(Date.now() + ROOM_TTL_MS).toISOString()

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = createRoomCode()
    const peerId = createPeerId()
    try {
      await sql(
        `insert into rooms (code, host_sub, peer_id, expires_at, stage)
         values ($1, $2, $3, $4, $5)`,
        [code, hostSub, peerId, expiresAt, stage],
      )
      return { code, peerId }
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
  viewerSub: string,
  stage: IdentityStage,
): Promise<string> {
  await purgeExpired(stage)

  const recentJoins = await sql<{ count: string | number }>(
    `select count(*)::int as count
     from call_tokens
     where viewer_sub = $1
       and stage = $2
       and created_at > now() - interval '5 minutes'`,
    [viewerSub, stage],
  )
  if (Number(recentJoins[0]?.count ?? 0) >= MAX_JOINS_PER_5_MIN) {
    throw new RoomLimitError('join_rate_limit')
  }

  const token = createCallToken()
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString()
  await sql(
    `insert into call_tokens (token, room_code, viewer_sub, expires_at, stage)
     values ($1, $2, $3, $4, $5)`,
    [token, roomCode, viewerSub, expiresAt, stage],
  )
  return token
}

export async function verifyCallToken(input: {
  roomCode: string
  callToken: string
  hostSub: string
  stage: IdentityStage
}): Promise<{ viewerSub: string } | null> {
  const rooms = await sql<RoomRow>(
    `select code, host_sub, peer_id, stage, expires_at
     from rooms
     where code = $1
       and host_sub = $2
       and stage = $3
       and expires_at > now()`,
    [input.roomCode, input.hostSub, input.stage],
  )
  const room = rooms[0]
  if (!room) return null

  // One-time use: only the first successful verify consumes the token.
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
  hostSub: string,
  stage: IdentityStage,
): Promise<boolean> {
  const rows = await sql<{ code: string }>(
    `delete from rooms
     where code = $1 and host_sub = $2 and stage = $3
     returning code`,
    [code, hostSub, stage],
  )
  return rows.length > 0
}
