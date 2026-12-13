-- Discord-style lobby: who is in the room and who is transmitting.
alter table rooms
  add column if not exists sharing boolean not null default false;

alter table rooms
  add column if not exists host_display_name text;

create table if not exists room_members (
  room_code text not null references rooms (code) on delete cascade,
  member_id text not null,
  display_name text not null default 'Visitante',
  role text not null default 'viewer',
  last_seen_at timestamptz not null default now(),
  primary key (room_code, member_id)
);

create index if not exists room_members_seen_idx
  on room_members (room_code, last_seen_at desc);
