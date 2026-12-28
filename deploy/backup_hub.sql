-- All that the host's backup job says to the hub's database and reads there. Run by deploy/backup.sh:
--   compose exec -T db psql -qX -U yanshu -d <database> -v do=<below> -v <name>=<value> ... < backup_hub.sql
-- Only values, never SQL, come from outside, each as a psql variable; every one of the named ones has to be there.
-- Lists: a line per entry, tabs between the fields. Everywhere: `-` for none, times in seconds since 1970, `t` and `f`.
-- One value holds at most 128 KB (the kernel's limit for an argument): at most 50 lines of `runs` in one call.
-- Without these tables (a dump from before them) nothing is done and nothing is printed.
--
-- settings  prints: enabled every hours weekday monthday time keep target asked asked_by changed set
--           `changed` is given back to `seen` as it is. `set`: f = nobody has set anything, these are the defaults.
-- runs      lines: id kind state target generation started ended bytes added mended problem asked_by detail (more is ignored)
--           asked: of `settings`, when this run answers it. fresh: t = these replace all that is there, the first of several calls.
--           The same id again: written over. state `void`: a wrong clock noted it, it does not count, its row goes.
-- seen      changed, offset (+08:00), next, waiting
--           targets: name kind place mounted_from usable encrypted_to hard_links same_disk public_key limited free checked missing
--           generations: target name made kind bytes added release trial damaged
-- alive     the same, but only that somebody is at work: while a run goes on
-- restored  after a dump was loaded. line: what `settings` printed here before, or `-`. targets: names in use on this host.
--           prints whose settings stand now (host, dump, none), and the destination that became `here`.
--
-- The tables: backend/app/models.py. Tested in backend/tests/core/test_backup_sql.py.
\set ON_ERROR_STOP 1
\pset format unaligned
\pset tuples_only on
\pset fieldsep '\t'
\pset null '-'
SET TIME ZONE 'UTC';
SELECT to_regclass('backup_runs') IS NOT NULL AS there, :'do' = 'settings' AS settings, :'do' = 'runs' AS runs,
  :'do' = 'seen' AS seen, :'do' = 'alive' AS alive, :'do' = 'restored' AS restored \gset
\if :there
\if :settings

SELECT coalesce(s.enabled, true), coalesce(s.every, 'day'), coalesce(s.hours, 6), coalesce(s.weekday, 1),
  coalesce(s.monthday, 1), coalesce(s.at_time, '03:30'), coalesce(s.keep, 5), coalesce(s.target, 'here'),
  floor(extract(epoch FROM s.asked_at)), s.asked_by_id,
  to_char(s.changed_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), s.id IS NOT NULL
FROM (SELECT) one LEFT JOIN backup_settings s ON true;

\elif :runs

BEGIN;
DELETE FROM backup_runs WHERE :'fresh' = 't';
DELETE FROM backup_runs WHERE id::text IN (
  SELECT f[1] FROM string_to_table(:'lines', E'\n') line, string_to_array(line, E'\t', '-') f WHERE f[3] = 'void');
INSERT INTO backup_runs AS r (id, kind, state, target, generation, started_at, ended_at, bytes, added, mended, problem,
  asked_by_id, detail)
SELECT DISTINCT ON (f[1]::uuid) f[1]::uuid, f[2], f[3], f[4], f[5], to_timestamp(f[6]::bigint),
  CASE WHEN f[3] <> 'running' THEN coalesce(to_timestamp(f[7]::bigint), now()) END,
  f[8]::bigint, f[9]::bigint, f[10]::int, f[11],
  (SELECT u.id FROM users u WHERE u.id = f[12]::uuid), -- a loaded dump may not know who asked
  left(f[13], 500)
FROM string_to_table(:'lines', E'\n') WITH ORDINALITY l(line, no), string_to_array(line, E'\t', '-') f
WHERE f[1] ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -- no entry: the rest of a message with a line break
  AND f[3] <> 'void'
ORDER BY f[1]::uuid, no DESC
ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, state = EXCLUDED.state, target = EXCLUDED.target,
  generation = EXCLUDED.generation, started_at = EXCLUDED.started_at, ended_at = EXCLUDED.ended_at, bytes = EXCLUDED.bytes,
  added = EXCLUDED.added, mended = EXCLUDED.mended, problem = EXCLUDED.problem, asked_by_id = EXCLUDED.asked_by_id,
  detail = EXCLUDED.detail;
-- A newer request than the one that was read stays.
UPDATE backup_settings SET asked_at = NULL, asked_by_id = NULL
WHERE asked_at < to_timestamp(nullif(:'asked', '-')::bigint + 1);
-- As the journal: the newest 200, and always the newest good one and the newest trial. A time ahead is a wrong clock's.
DELETE FROM backup_runs WHERE id NOT IN (
  (SELECT id FROM backup_runs ORDER BY started_at DESC, id LIMIT 200)
  UNION (SELECT id FROM backup_runs WHERE kind <> 'test' AND state = 'done' AND started_at < now() + interval '5 minutes'
         ORDER BY started_at DESC LIMIT 1)
  UNION (SELECT id FROM backup_runs WHERE kind = 'test' AND state <> 'running' AND started_at < now() + interval '5 minutes'
         ORDER BY started_at DESC LIMIT 1));
COMMIT;

\elif :seen

INSERT INTO ops_status (name, at, detail)
SELECT 'backup_host', now(), jsonb_build_object(
  'changed', nullif(:'changed', '-'),
  'offset', :'offset',
  'next', to_timestamp(nullif(:'next', '-')::bigint),
  'waiting', to_timestamp(nullif(:'waiting', '-')::bigint),
  'targets', coalesce(jsonb_agg(jsonb_build_object(
    'name', t[1], 'kind', t[2], 'place', t[3], 'mounted_from', t[4], 'usable', t[5]::bool, 'encrypted_to', t[6],
    'hard_links', t[7]::bool, 'same_disk', t[8]::bool, 'public_key', t[9], 'limited', t[10]::bool, 'free', t[11]::bigint,
    'checked', to_timestamp(t[12]::bigint), 'missing', t[13]::int,
    'generations', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'name', g[2], 'made', to_timestamp(g[3]::bigint), 'kind', g[4], 'bytes', g[5]::bigint, 'added', g[6]::bigint,
        'release', g[7], 'trial', g[8], 'damaged', g[9]::bool) ORDER BY no), '[]')
      FROM string_to_table(:'generations', E'\n') WITH ORDINALITY l(line, no), string_to_array(line, E'\t', '-') g
      WHERE g[1] = t[1])
  ) ORDER BY no), '[]'))
FROM string_to_table(:'targets', E'\n') WITH ORDINALITY l(line, no), string_to_array(line, E'\t', '-') t
WHERE t[1] <> ''
ON CONFLICT (name) DO UPDATE SET at = EXCLUDED.at, detail = EXCLUDED.detail;

\elif :alive

UPDATE ops_status SET at = now() WHERE name = 'backup_host';

\elif :restored

SELECT coalesce((string_to_array(:'line', E'\t'))[12] = 't', false) AS mine \gset
BEGIN;
\if :mine
INSERT INTO backup_settings (enabled, every, hours, weekday, monthday, at_time, keep, target, changed_at)
SELECT f[1]::bool, f[2], f[3]::int, f[4]::int, f[5]::int, f[6], f[7]::int, f[8], f[11]::timestamptz
FROM string_to_array(:'line', E'\t') f
ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled, every = EXCLUDED.every, hours = EXCLUDED.hours,
  weekday = EXCLUDED.weekday, monthday = EXCLUDED.monthday, at_time = EXCLUDED.at_time, keep = EXCLUDED.keep,
  target = EXCLUDED.target, changed_at = EXCLUDED.changed_at;
\endif
UPDATE backup_settings SET asked_at = NULL, asked_by_id = NULL;
WITH moved AS (
  UPDATE backup_settings SET target = 'here', changed_at = now()
  WHERE target <> 'here' AND target <> ALL (string_to_array(:'targets', E'\n')) RETURNING old.target
)
SELECT CASE WHEN :'mine' = 't' THEN 'host' WHEN EXISTS (SELECT FROM backup_settings) THEN 'dump' ELSE 'none' END,
  (SELECT target FROM moved);
COMMIT;

\else
DO $$ BEGIN RAISE EXCEPTION 'backup_hub.sql: unknown do'; END $$;
\endif
\endif
