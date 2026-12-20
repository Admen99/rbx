-- ═══════════════════════════════════════════════════════════════
-- RoLeads 00004 — queue functions, scheduler tick, status stats
-- ═══════════════════════════════════════════════════════════════

-- Enqueue a job. `p_dedupe` (optional) makes the enqueue idempotent:
-- a pending/running job with the same key already exists → no-op.
create or replace function enqueue_job(
  p_type text,
  p_payload jsonb default '{}'::jsonb,
  p_run_after timestamptz default now(),
  p_priority integer default 100,
  p_dedupe text default null,
  p_max_attempts integer default 5
) returns bigint
language plpgsql as $$
declare
  v_id bigint;
begin
  if p_dedupe is not null and exists (
    select 1 from scanner_jobs
    where dedupe_key = p_dedupe and status in ('pending','running')
  ) then
    select id into v_id from scanner_jobs
     where dedupe_key = p_dedupe and status in ('pending','running')
     limit 1;
    return v_id;
  end if;

  insert into scanner_jobs (type, payload, run_after, priority, dedupe_key, max_attempts)
  values (p_type, p_payload, p_run_after, p_priority, p_dedupe, p_max_attempts)
  returning id into v_id;
  return v_id;
exception when unique_violation then
  -- lost a race on the dedupe index; the winner's job is fine.
  select id into v_id from scanner_jobs
   where dedupe_key = p_dedupe and status in ('pending','running')
   limit 1;
  return v_id;
end $$;

-- Atomically claim up to p_limit due jobs for a worker (SKIP LOCKED).
create or replace function claim_jobs(
  p_worker text,
  p_limit integer default 3,
  p_lease_seconds integer default 300
) returns setof scanner_jobs
language sql as $$
  update scanner_jobs j
     set status = 'running',
         locked_by = p_worker,
         locked_until = now() + make_interval(secs => p_lease_seconds),
         attempts = j.attempts + 1,
         updated_at = now()
    from (
      select id from scanner_jobs
       where status = 'pending'
         and run_after <= now()
       order by priority asc, run_after asc, id asc
       for update skip locked
       limit p_limit
    ) due
   where j.id = due.id
  returning j.*;
$$;

create or replace function complete_job(p_id bigint, p_worker text)
returns void language sql as $$
  update scanner_jobs
     set status = 'done', locked_until = null, locked_by = null,
         last_error = null, updated_at = now()
   where id = p_id and locked_by = p_worker;
$$;

-- Fail a job: exponential backoff (2^attempts s, capped at 1 h),
-- move to 'dead' once max_attempts is reached.
create or replace function fail_job(p_id bigint, p_worker text, p_error text)
returns void language plpgsql as $$
declare
  j scanner_jobs;
  backoff integer;
begin
  select * into j from scanner_jobs where id = p_id for update;
  if j.id is null or j.locked_by is distinct from p_worker then
    return;
  end if;
  backoff := least(power(2, greatest(j.attempts, 1))::integer, 3600);
  if j.attempts >= j.max_attempts then
    update scanner_jobs
       set status = 'dead', last_error = left(p_error, 2000),
           locked_until = null, locked_by = null, updated_at = now()
     where id = p_id;
  else
    update scanner_jobs
       set status = 'pending',
           last_error = left(p_error, 2000),
           run_after = now() + make_interval(secs => backoff),
           locked_until = null, locked_by = null, updated_at = now()
     where id = p_id;
  end if;
end $$;

-- Crash recovery: requeue jobs whose lease expired.
create or replace function recover_stale_jobs()
returns integer language sql as $$
  with stale as (
    update scanner_jobs
       set status = 'pending', locked_by = null, locked_until = null,
           last_error = coalesce(last_error, 'lease expired (crash recovery)'),
           updated_at = now()
     where status = 'running' and locked_until is not null and locked_until < now()
    returning id
  ) select count(*) from stale;
$$;

-- Enqueue every schedule whose interval has elapsed since last enqueue.
create or replace function enqueue_due_schedules()
returns integer language plpgsql as $$
declare
  s record;
  v_count integer := 0;
  v_dedupe text;
begin
  for s in
    select * from job_schedules where enabled
  loop
    -- At most one live job per type: while a pending/running job of this
    -- type exists, do not enqueue another (prevents window-key pile-ups
    -- when a long job outlasts its interval). The interval is re-evaluated
    -- on the next tick after the live job finishes.
    if exists (
      select 1 from scanner_jobs
      where type = s.type and status in ('pending','running')
    ) then
      continue;
    end if;
    if s.last_enqueued_at is null
       or s.last_enqueued_at <= now() - make_interval(secs => s.interval_seconds) then
      -- dedupe key = completed interval-window since epoch, so concurrent
      -- ticks (pg_cron + worker) can never double-enqueue the same window.
      v_dedupe := s.name || ':' || (
        floor(extract(epoch from now()) / s.interval_seconds)::bigint)::text;
      if enqueue_job(s.type, s.payload, now(), s.priority, v_dedupe) is not null then
        update job_schedules set last_enqueued_at = now() where name = s.name;
        v_count := v_count + 1;
      end if;
    end if;
  end loop;
  return v_count;
end $$;

-- Single tick called by pg_cron every minute (and by the worker).
create or replace function scanner_tick()
returns jsonb language plpgsql as $$
declare
  v_enqueued integer;
  v_recovered integer;
begin
  v_recovered := recover_stale_jobs();
  v_enqueued := enqueue_due_schedules();
  return jsonb_build_object('enqueued', v_enqueued, 'recovered', v_recovered);
end $$;

-- Aggregate statistics used by /scanner status (computed live).
create or replace function scanner_status_stats()
returns jsonb language sql as $$
  select jsonb_build_object(
    'games_discovered',   (select count(*) from games),
    'games_monitored',    (select count(*) from games
                            where is_active
                              and last_refreshed_at > now() - interval '7 days'),
    'qualified_leads',    (select count(*) from lead_status where qualified),
    'new_leads_today',    (select count(*) from lead_status
                            where qualified and qualified_at >= date_trunc('day', now())),
    'discord_discovered', (select count(distinct universe_id) from game_discord_links),
    'discord_enriched',   (select count(*) from games where enriched_at is not null),
    'revenue_covered',    (select count(distinct universe_id) from revenue_estimates),
    'pending_jobs',       (select count(*) from scanner_jobs where status = 'pending'),
    'running_jobs',       (select count(*) from scanner_jobs where status = 'running'),
    'dead_jobs',          (select count(*) from scanner_jobs where status = 'dead'),
    'failed_requests_24h',(select count(*) from scanner_logs
                            where level = 'error' and created_at > now() - interval '24 hours'),
    'last_discover_at',   (select max(started_at) from scanner_runs
                            where type = 'discover' and status = 'ok'),
    'last_run_error',     (select error from scanner_runs
                            where status = 'error' order by started_at desc limit 1)
  );
$$;

-- ── pg_cron schedules ──────────────────────────────────────────
-- Every minute: recover stale leases + enqueue due interval jobs.
select cron.schedule('roleads-tick', '* * * * *', 'select scanner_tick();');

-- Nightly retention: snapshots older than 90 days, done jobs older
-- than 14 days, logs older than 30 days.
create or replace function scanner_prune()
returns void language sql as $$
  delete from game_snapshots where captured_at < now() - interval '90 days';
  delete from scanner_jobs where status = 'done' and updated_at < now() - interval '14 days';
  delete from scanner_logs where created_at < now() - interval '30 days';
  delete from scanner_runs where started_at < now() - interval '30 days';
$$;
select cron.schedule('roleads-prune', '30 0 * * *', 'select scanner_prune();');
