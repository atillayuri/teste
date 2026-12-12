import type { IdentityStage } from '../../cursor/identity'
import { sql } from './db'
import { getActiveRoom } from './rooms'

const MAX_CHUNK_CHARS = 2_000_000
const MAX_FRAME_BYTES = 900_000

function bytesFromBase64(value: string): Buffer | null {
  try {
    const buf = Buffer.from(value, 'base64')
    if (buf.byteLength === 0 || buf.byteLength > MAX_FRAME_BYTES) return null
    return buf
  } catch {
    return null
  }
}

/** Fast path: one UPSERT per room for image frames (no delete storms). */
export async function saveRelayFrame(input: {
  stage: IdentityStage
  roomCode: string
  hostToken: string
  sessionId: string
  seq: number
  mime: string
  bytes: Buffer
}): Promise<boolean> {
  if (
    !input.sessionId ||
    input.sessionId.length > 80 ||
    !Number.isInteger(input.seq) ||
    input.seq < 0 ||
    input.seq > 1_000_000 ||
    !input.mime.startsWith('image/') ||
    input.mime.length > 120 ||
    input.bytes.byteLength === 0 ||
    input.bytes.byteLength > MAX_FRAME_BYTES
  ) {
    return false
  }

  const rows = await sql<{ room_code: string }>(
    `with ok as (
       select code
       from rooms
       where code = $2
         and stage = $1
         and host_sub = $7
         and expires_at > now()
     )
     insert into relay_latest as r (stage, room_code, session_id, seq, mime, payload, updated_at)
     select $1, $2, $3, $4, $5, $6, now()
     from ok
     on conflict (stage, room_code) do update
       set session_id = excluded.session_id,
           seq = excluded.seq,
           mime = excluded.mime,
           payload = excluded.payload,
           updated_at = now()
     where excluded.seq >= r.seq or r.session_id <> excluded.session_id
     returning room_code`,
    [
      input.stage,
      input.roomCode,
      input.sessionId,
      input.seq,
      input.mime,
      input.bytes,
      input.hostToken,
    ],
  )
  return rows.length > 0
}

export async function readRelayFrame(input: {
  stage: IdentityStage
  roomCode: string
  afterSession: string
  afterSeq: number
}): Promise<{
  sessionId: string
  mime: string
  seq: number
  bytes: Buffer
} | null> {
  const room = await getActiveRoom(input.roomCode, input.stage)
  if (!room) return null

  const rows = await sql<{
    session_id: string
    mime: string
    seq: number
    payload: Buffer
  }>(
    `select session_id, mime, seq, payload
     from relay_latest
     where stage = $1 and room_code = $2
     limit 1`,
    [input.stage, input.roomCode],
  )
  const current = rows[0]
  if (!current) {
    return { sessionId: '', mime: '', seq: -1, bytes: Buffer.alloc(0) }
  }

  if (
    input.afterSession === current.session_id &&
    input.afterSeq >= current.seq
  ) {
    return {
      sessionId: current.session_id,
      mime: current.mime,
      seq: current.seq,
      bytes: Buffer.alloc(0),
    }
  }

  return {
    sessionId: current.session_id,
    mime: current.mime,
    seq: current.seq,
    bytes: Buffer.isBuffer(current.payload)
      ? current.payload
      : Buffer.from(current.payload as unknown as Uint8Array),
  }
}

/** Legacy JSON path (base64) — still used as fallback. */
export async function saveRelayChunk(input: {
  stage: IdentityStage
  roomCode: string
  hostToken: string
  sessionId: string
  seq: number
  mime: string
  payload: string
}): Promise<boolean> {
  if (input.mime.startsWith('image/')) {
    const bytes = bytesFromBase64(input.payload)
    if (!bytes) return false
    return saveRelayFrame({
      stage: input.stage,
      roomCode: input.roomCode,
      hostToken: input.hostToken,
      sessionId: input.sessionId,
      seq: input.seq,
      mime: input.mime,
      bytes,
    })
  }

  const room = await getActiveRoom(input.roomCode, input.stage)
  if (!room || room.host_sub !== input.hostToken) return false
  if (
    !input.sessionId ||
    input.sessionId.length > 80 ||
    !Number.isInteger(input.seq) ||
    input.seq < 0 ||
    input.seq > 100_000 ||
    !input.mime ||
    input.mime.length > 120 ||
    !input.payload ||
    input.payload.length > MAX_CHUNK_CHARS
  ) {
    return false
  }

  await sql(
    `insert into relay_chunks (stage, room_code, session_id, seq, mime, payload)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (stage, room_code, session_id, seq)
     do update set payload = excluded.payload, mime = excluded.mime, created_at = now()`,
    [
      input.stage,
      input.roomCode,
      input.sessionId,
      input.seq,
      input.mime,
      input.payload,
    ],
  )

  await sql(
    `delete from relay_chunks
     where stage = $1
       and room_code = $2
       and session_id <> $3`,
    [input.stage, input.roomCode, input.sessionId],
  )

  return true
}

export async function readRelayChunks(input: {
  stage: IdentityStage
  roomCode: string
  afterSession: string
  afterSeq: number
}): Promise<{
  sessionId: string
  mime: string
  chunks: { seq: number; payload: string }[]
} | null> {
  // Prefer the fast latest-frame table for image relay.
  const frame = await readRelayFrame(input)
  if (frame === null) return null
  if (frame.sessionId && frame.bytes.byteLength > 0) {
    return {
      sessionId: frame.sessionId,
      mime: frame.mime,
      chunks: [
        {
          seq: frame.seq,
          payload: frame.bytes.toString('base64'),
        },
      ],
    }
  }
  if (frame.sessionId) {
    return { sessionId: frame.sessionId, mime: frame.mime, chunks: [] }
  }

  const room = await getActiveRoom(input.roomCode, input.stage)
  if (!room) return null

  const latest = await sql<{ session_id: string; mime: string; seq: number }>(
    `select session_id, mime, seq
     from relay_chunks
     where stage = $1 and room_code = $2
     order by created_at desc
     limit 1`,
    [input.stage, input.roomCode],
  )
  const current = latest[0]
  if (!current) {
    return { sessionId: '', mime: '', chunks: [] }
  }

  if (current.mime.startsWith('image/')) {
    if (
      input.afterSession === current.session_id &&
      input.afterSeq >= current.seq
    ) {
      return { sessionId: current.session_id, mime: current.mime, chunks: [] }
    }
    const rows = await sql<{ seq: number; payload: string }>(
      `select seq, payload
       from relay_chunks
       where stage = $1 and room_code = $2 and session_id = $3
       order by seq desc
       limit 1`,
      [input.stage, input.roomCode, current.session_id],
    )
    return {
      sessionId: current.session_id,
      mime: current.mime,
      chunks: rows,
    }
  }

  const fromStart = input.afterSession !== current.session_id
  const rows = await sql<{ seq: number; payload: string }>(
    `select seq, payload
     from relay_chunks
     where stage = $1
       and room_code = $2
       and session_id = $3
       and seq > $4
     order by seq asc
     limit 32`,
    [
      input.stage,
      input.roomCode,
      current.session_id,
      fromStart ? -1 : input.afterSeq,
    ],
  )

  return {
    sessionId: current.session_id,
    mime: current.mime,
    chunks: rows,
  }
}
