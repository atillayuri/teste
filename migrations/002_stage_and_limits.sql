alter table rooms add column if not exists stage text not null default 'production';
alter table call_tokens add column if not exists stage text not null default 'production';

alter table call_tokens drop constraint if exists call_tokens_room_code_fkey;

alter table rooms drop constraint if exists rooms_pkey;
alter table rooms add primary key (stage, code);

alter table call_tokens
  add constraint call_tokens_room_fkey
  foreign key (stage, room_code) references rooms (stage, code) on delete cascade;

create index if not exists rooms_host_stage_idx on rooms (host_sub, stage, expires_at);
create index if not exists call_tokens_viewer_created_idx on call_tokens (viewer_sub, stage, created_at);
create index if not exists call_tokens_room_stage_idx on call_tokens (stage, room_code);
