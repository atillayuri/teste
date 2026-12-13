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
  sharing: boolean
  host_display_name: string | null
}

export type RoomMember = {
  id: string
  name: string
  role: 'host' | 'viewer'
  transmitting: boolean
}

export const PUBLIC_ROOM_CODE = 'LUME'
const PUBLIC_ROOM_TTL_MS = 7 * 24 * 60 * 60 * 1000

export async function purgeExpired(stage: IdentityStage): Promise<void> {
  await sql(`delete from rooms where stage = $1 and expires_at <= now()`, [stage])
  await sql(
    `delete from call_tokens
     where stage = $1
       and (expires_at <= now() or created_at < now() - interval '4 hours')`,
    [stage],
  )
  try {
    await sql(
      `delete from room_members
       where last_seen_at < now() - interval '3 minutes'`,
    )
  } catch {
    // Lobby table may not exist yet on older deploys.
  }
  try {
    await sql(
      `delete from relay_chunks
       where room_code not in (select code from rooms)`,
    )
  } catch {
    // Relay table optional on fresh local DBs.
  }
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
    `select code, host_sub, peer_id, stage, expires_at, last_seen_at,
            coalesce(sharing, false) as sharing,
            host_display_name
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
  sharing?: boolean
  displayName?: string
}): Promise<{ peerId: string; expiresAt: string } | null> {
  const peerId = input.peerId.trim()
  if (!peerId || peerId.length > 128) return null

  const expiresAt = new Date(Date.now() + ROOM_TTL_MS).toISOString()
  const displayName = (input.displayName ?? '').trim().slice(0, 64) || null
  const rows = await sql<{ peer_id: string; expires_at: string | Date }>(
    `update rooms
     set peer_id = $1,
         last_seen_at = now(),
         expires_at = $2,
         sharing = $3,
         host_display_name = coalesce($4, host_display_name)
     where code = $5
       and host_sub = $6
       and stage = $7
       and expires_at > now()
     returning peer_id, expires_at`,
    [
      peerId,
      expiresAt,
      input.sharing === true,
      displayName,
      input.roomCode,
      input.hostToken,
      input.stage,
    ],
  )
  const row = rows[0]
  if (!row) return null

  await upsertRoomMember({
    roomCode: input.roomCode,
    memberId: `host:${input.hostToken.slice(0, 12)}`,
    displayName: displayName || 'Anfitrião',
    role: 'host',
    stage: input.stage,
  })

  return {
    peerId: row.peer_id,
    expiresAt: new Date(row.expires_at).toISOString(),
  }
}

export async function upsertRoomMember(input: {
  roomCode: string
  memberId: string
  displayName: string
  role: 'host' | 'viewer'
  stage?: IdentityStage
}): Promise<void> {
  const memberId = input.memberId.trim().slice(0, 128)
  const displayName = input.displayName.trim().slice(0, 64) || 'Visitante'
  if (!memberId) return
  const stage = input.stage ?? 'production'
  try {
    await sql(
      `insert into room_members (stage, room_code, member_id, display_name, role, last_seen_at)
       values ($1, $2, $3, $4, $5, now())
       on conflict (stage, room_code, member_id) do update
         set display_name = excluded.display_name,
             role = excluded.role,
             last_seen_at = now()`,
      [stage, input.roomCode, memberId, displayName, input.role],
    )
  } catch {
    // Fallback for DBs that still have the pre-stage lobby primary key.
    await sql(
      `insert into room_members (room_code, member_id, display_name, role, last_seen_at)
       values ($1, $2, $3, $4, now())
       on conflict (room_code, member_id) do update
         set display_name = excluded.display_name,
             role = excluded.role,
             last_seen_at = now()`,
      [input.roomCode, memberId, displayName, input.role],
    )
  }
}

/** Permanent public room: claim host if empty/offline, otherwise join as viewer. */
export async function ensurePublicRoom(
  stage: IdentityStage,
): Promise<
  | { role: 'host'; code: string; peerId: string; hostToken: string }
  | { role: 'viewer'; code: string }
> {
  await purgeExpired(stage)

  const existing = await getActiveRoom(PUBLIC_ROOM_CODE, stage)
  // Treat a fresh claim as online immediately so a second visitor does not
  // steal the host seat while PeerJS is still opening (no heartbeat yet).
  if (existing && isHostOnline(existing)) {
    return { role: 'viewer', code: PUBLIC_ROOM_CODE }
  }

  const hostToken = createHostToken()
  const peerId = createPeerId()
  const expiresAt = new Date(Date.now() + PUBLIC_ROOM_TTL_MS).toISOString()

  // last_seen_at = now() marks the claimer online for join/presence right away.
  // Heartbeat soon replaces peer_id with the real PeerJS id for viewers.
  // Only steal the seat when the previous host is offline (same window as isHostOnline).
  await sql(
    `insert into rooms
       (code, host_sub, peer_id, expires_at, stage, last_seen_at, sharing, host_display_name)
     values ($1, $2, $3, $4, $5, now(), false, 'Anfitrião')
     on conflict (stage, code) do update
       set host_sub = excluded.host_sub,
           peer_id = excluded.peer_id,
           expires_at = excluded.expires_at,
           last_seen_at = now(),
           sharing = false
     where rooms.last_seen_at is null
        or rooms.last_seen_at < now() - make_interval(secs => $6)`,
    [
      PUBLIC_ROOM_CODE,
      hostToken,
      peerId,
      expiresAt,
      stage,
      Math.floor(HOST_ONLINE_MS / 1000),
    ],
  )

  // Re-read: another tab may have won the claim race.
  const claimed = await getActiveRoom(PUBLIC_ROOM_CODE, stage)
  if (
    claimed &&
    isHostOnline(claimed) &&
    claimed.host_sub !== hostToken
  ) {
    return { role: 'viewer', code: PUBLIC_ROOM_CODE }
  }

  return {
    role: 'host',
    code: PUBLIC_ROOM_CODE,
    peerId,
    hostToken,
  }
}

export async function listRoomRoster(
  room: RoomRow,
): Promise<RoomMember[]> {
  const hostOnline = isHostOnline(room)
  const hostName = (room.host_display_name || 'Anfitrião').slice(0, 64)
  const hostId = `host:${room.host_sub.slice(0, 12)}`

  const members: RoomMember[] = []
  if (hostOnline) {
    members.push({
      id: hostId,
      name: hostName,
      role: 'host',
      transmitting: Boolean(room.sharing),
    })
  }

  try {
    const rows = await sql<{
      member_id: string
      display_name: string
      role: string
    }>(
      `select member_id, display_name, role
       from room_members
       where room_code = $1
         and stage = $2
         and last_seen_at > now() - interval '90 seconds'
         and role = 'viewer'
       order by last_seen_at desc
       limit 40`,
      [room.code, room.stage],
    )

    for (const row of rows) {
      members.push({
        id: row.member_id,
        name: row.display_name || 'Visitante',
        role: 'viewer',
        transmitting: false,
      })
    }
  } catch {
    // Older room_members schemas without stage still work for host-only roster.
  }

  return members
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
    `select code, host_sub, peer_id, stage, expires_at, last_seen_at,
            coalesce(sharing, false) as sharing,
            host_display_name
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

/** PeerServer disconnect: hide host until they reopen + heartbeat again. */
export async function clearPresenceByPeerId(peerId: string): Promise<boolean> {
  const rows = await sql<{ code: string }>(
    `update rooms
     set last_seen_at = null,
         sharing = false
     where peer_id = $1
       and expires_at > now()
       and last_seen_at is not null
     returning code`,
    [peerId],
  )
  return rows.length > 0
}
