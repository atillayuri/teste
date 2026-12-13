-- Drop orphaned relay chunks when rooms expire (best-effort; table may be empty).
delete from relay_chunks
where room_code not in (select code from rooms);
