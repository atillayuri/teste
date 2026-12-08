create table if not exists rooms (
  code text primary key,
  host_sub text not null,
  peer_id text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table if not exists call_tokens (
  token text primary key,
  room_code text not null references rooms (code) on delete cascade,
  viewer_sub text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);

create index if not exists call_tokens_room_code_idx on call_tokens (room_code);
