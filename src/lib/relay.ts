import type { IdentityStage } from '../../cursor/identity'
import { sql } from './db'
import { getActiveRoom } from './rooms'

const MAX_CHUNK_CHARS = 2_000_000

export async function saveRelayChunk(input: {
  stage: IdentityStage
  roomCode: string
  hostToken: string
  sessionId: string
  seq: number
  mime: string
  payload: string
}): Promise<boolean> {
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

  // Keep only the current soft-rotated session so late joiners always get
  // a contiguous init+clusters window with no MediaSource gaps.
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
  const room = await getActiveRoom(input.roomCode, input.stage)
  if (!room) return null

  const latest = await sql<{ session_id: string; mime: string }>(
    `select session_id, mime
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
