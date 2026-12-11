create table if not exists relay_chunks (
  stage text not null,
  room_code text not null,
  session_id text not null,
  seq integer not null,
  mime text not null,
  payload text not null,
  created_at timestamptz not null default now(),
  primary key (stage, room_code, session_id, seq)
);

create index if not exists relay_chunks_room_idx
  on relay_chunks (stage, room_code, created_at);
