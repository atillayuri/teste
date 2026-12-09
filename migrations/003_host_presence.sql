alter table rooms add column if not exists last_seen_at timestamptz;

update rooms set last_seen_at = created_at where last_seen_at is null;

create index if not exists rooms_last_seen_idx on rooms (stage, last_seen_at);
