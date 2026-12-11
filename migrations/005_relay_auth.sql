alter table call_tokens add column if not exists relay_ticket text;
alter table call_tokens add column if not exists relay_expires_at timestamptz;

create unique index if not exists call_tokens_relay_ticket_idx
  on call_tokens (relay_ticket)
  where relay_ticket is not null;

create table if not exists rate_limits (
  key text primary key,
  count integer not null,
  reset_at timestamptz not null
);
