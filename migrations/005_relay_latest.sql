-- One latest frame per room — single upsert instead of insert+delete storms.
create table if not exists relay_latest (
  stage text not null,
  room_code text not null,
  session_id text not null,
  seq integer not null,
  mime text not null,
  payload bytea not null,
  updated_at timestamptz not null default now(),
  primary key (stage, room_code)
);

create index if not exists relay_latest_updated_idx
  on relay_latest (stage, room_code, seq);
