import type { IdentityStage } from '../../cursor/identity'
import { sql } from './db'
import {
  createCallToken,
  createRelayTicket,
  createHostToken,
  createPeerId,
  createRoomCode,
  createViewerId,
  ROOM_TTL_MS,
  TOKEN_TTL_MS,
} from './roomCodes'

/** Host must heartbeat within this window to count as online for joiners. */
export const HOST_ONLINE_MS = 90_000

type RoomRow = {
  code: string
  host_sub: string
  peer_id: string
  stage: string
  expires_at: string | Date
  last_seen_at: string | Date | null
}

export async function purgeExpired(stage: IdentityStage): Promise<void> {
  await sql(
    `delete from relay_chunks
     where stage = $1
       and room_code in (
         select code from rooms where stage = $1 and expires_at <= now()
       )`,
    [stage],
  )
  await sql(
    `delete from relay_latest
     where stage = $1
       and room_code in (
         select code from rooms where stage = $1 and expires_at <= now()
       )`,
    [stage],
  )
  await sql(`delete from rooms where stage = $1 and expires_at <= now()`, [stage])
  await sql(
    `delete from call_tokens
     where stage = $1
       and (expires_at <= now() or created_at < now() - interval '4 hours')`,
    [stage],
  )
  await sql(`delete from rate_limits where reset_at <= now()`)
}

export async function createRoom(
  stage: IdentityStage,
): Promise<{ code: string; peerId: string; hostToken: string }> {
  await purgeExpired(stage)

  const expiresAt = new Date(Date.now() + ROOM_TTL_MS).toISOString()
  const hostToken = createHostToken()

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = createRoomCode()
    // Placeholder until the host PeerJS peer opens and heartbeats the real id.
    const peerId = createPeerId()
    try {
      await sql(
        `insert into rooms (code, host_sub, peer_id, expires_at, stage, last_seen_at)
         values ($1, $2, $3, $4, $5, null)`,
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
    `select code, host_sub, peer_id, stage, expires_at, last_seen_at
     from rooms
     where code = $1 and stage = $2 and expires_at > now()`,
    [code, stage],
  )
  return rows[0] ?? null
}

export function isHostOnline(room: RoomRow, now = Date.now()): boolean {
  if (!room.last_seen_at) return false
  const seen = new Date(room.last_seen_at).getTime()
  if (Number.isNaN(seen)) return false
  return now - seen <= HOST_ONLINE_MS
}

/** Host refreshes peer id + TTL so late joiners always get a live signaling id. */
export async function heartbeatRoom(input: {
  roomCode: string
  hostToken: string
  peerId: string
  stage: IdentityStage
}): Promise<{ peerId: string; expiresAt: string } | null> {
  const peerId = input.peerId.trim()
  if (!peerId || peerId.length > 128) return null

  const expiresAt = new Date(Date.now() + ROOM_TTL_MS).toISOString()
  const rows = await sql<{ peer_id: string; expires_at: string | Date }>(
    `update rooms
     set peer_id = $1,
         last_seen_at = now(),
         expires_at = $2
     where code = $3
       and host_sub = $4
       and stage = $5
       and expires_at > now()
     returning peer_id, expires_at`,
    [peerId, expiresAt, input.roomCode, input.hostToken, input.stage],
  )
  const row = rows[0]
  if (!row) return null
  return {
    peerId: row.peer_id,
    expiresAt: new Date(row.expires_at).toISOString(),
  }
}

export async function issueCallToken(
  roomCode: string,
  stage: IdentityStage,
): Promise<{ callToken: string; relayTicket: string }> {
  await purgeExpired(stage)

  const counts = await sql<{ n: string | number }>(
    `select count(*)::int as n
     from call_tokens
     where room_code = $1 and stage = $2 and expires_at > now()`,
    [roomCode, stage],
  )
  if (Number(counts[0]?.n ?? 0) >= 200) {
    throw new Error('room_busy')
  }

  const token = createCallToken()
  const relayTicket = createRelayTicket()
  const viewerId = createViewerId()
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString()
  const relayExpiresAt = new Date(Date.now() + ROOM_TTL_MS).toISOString()
  await sql(
    `insert into call_tokens
       (token, room_code, viewer_sub, expires_at, stage, relay_ticket, relay_expires_at)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [token, roomCode, viewerId, expiresAt, stage, relayTicket, relayExpiresAt],
  )
  return { callToken: token, relayTicket }
}

export async function authorizeRelayTicket(input: {
  roomCode: string
  relayTicket: string
  stage: IdentityStage
}): Promise<boolean> {
  const ticket = input.relayTicket.trim()
  if (!ticket || ticket.length > 128) return false
  const rows = await sql<{ token: string }>(
    `select token
     from call_tokens
     where relay_ticket = $1
       and room_code = $2
       and stage = $3
       and relay_expires_at > now()`,
    [ticket, input.roomCode, input.stage],
  )
  return rows.length > 0
}

export async function verifyCallToken(input: {
  roomCode: string
  callToken: string
  hostToken: string
  stage: IdentityStage
}): Promise<{ viewerSub: string } | null> {
  const rooms = await sql<RoomRow>(
    `select code, host_sub, peer_id, stage, expires_at, last_seen_at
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
  if (rows.length > 0) {
    await sql(
      `delete from relay_chunks where stage = $1 and room_code = $2`,
      [stage, code],
    )
    await sql(
      `delete from relay_latest where stage = $1 and room_code = $2`,
      [stage, code],
    )
    await sql(
      `delete from call_tokens where stage = $1 and room_code = $2`,
      [stage, code],
    )
  }
  return rows.length > 0
}

/** PeerServer disconnect: hide host until they reopen + heartbeat again. */
export async function clearPresenceByPeerId(peerId: string): Promise<boolean> {
  const rows = await sql<{ code: string }>(
    `update rooms
     set last_seen_at = null
     where peer_id = $1
       and expires_at > now()
       and last_seen_at is not null
     returning code`,
    [peerId],
  )
  return rows.length > 0
}
