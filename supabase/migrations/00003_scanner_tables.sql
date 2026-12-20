-- ═══════════════════════════════════════════════════════════════
-- RoLeads 00003 — scanner infrastructure
--   scanner_jobs   persistent queue (claim via SKIP LOCKED)
--   job_schedules  interval-driven schedule registry (pg_cron ticks)
--   scanner_runs   scan progress / health history
--   scanner_logs   structured error/info log
--   guild_settings per-Discord-server configuration
--   provider_status external provider health (rate limits, failures)
-- ═══════════════════════════════════════════════════════════════

create table if not exists scanner_jobs (
  id           bigint generated always as identity primary key,
  type         text        not null,
  payload      jsonb       not null default '{}'::jsonb,
  priority     integer     not null default 100,   -- lower runs first
  status       text        not null default 'pending'
                 check (status in ('pending','running','done','failed','dead')),
  run_after    timestamptz not null default now(),
  attempts     integer     not null default 0,
  max_attempts integer     not null default 5,
  locked_until timestamptz,
  locked_by    text,
  last_error   text,
  dedupe_key   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists jobs_claim_idx on scanner_jobs (status, run_after, priority)
  where status = 'pending';
-- One live job per dedupe key (crash-safe duplicate prevention).
create unique index if not exists jobs_dedupe_idx on scanner_jobs (dedupe_key)
  where dedupe_key is not null and status in ('pending','running');
create index if not exists jobs_type_idx on scanner_jobs (type, status);

create table if not exists job_schedules (
  name              text primary key,
  type              text        not null,
  interval_seconds  integer     not null check (interval_seconds >= 3),
  payload           jsonb       not null default '{}'::jsonb,
  priority          integer     not null default 100,   -- lower runs first
  enabled           boolean     not null default true,
  last_enqueued_at  timestamptz,
  created_at        timestamptz not null default now()
);

insert into job_schedules (name, type, interval_seconds, payload, priority) values
  ('refresh_fast',        'refresh_fast',        3,    '{}',   10),
  ('discover',            'discover',            60,   '{}'),
  ('refresh_active',      'refresh_active',      600,  '{}'),
  ('refresh_inactive',    'refresh_inactive',    10800,'{}'),
  ('refresh_discord',     'refresh_discord',     21600,'{}'),
  ('refresh_revenue',     'refresh_revenue',     86400,'{}'),
  ('refresh_creator',     'refresh_creator',     86400,'{}'),
  ('daily_summary',       'daily_summary',       86400,'{}'),
  ('prune_snapshots',     'prune_snapshots',     86400,'{}')
on conflict (name) do nothing;

create table if not exists scanner_runs (
  id           bigint generated always as identity primary key,
  type         text        not null,
  status       text        not null default 'running'
                 check (status in ('running','ok','error')),
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  stats        jsonb       not null default '{}'::jsonb,
  error        text
);
create index if not exists runs_type_time_idx on scanner_runs (type, started_at desc);

create table if not exists scanner_logs (
  id         bigint generated always as identity primary key,
  level      text        not null default 'info' check (level in ('debug','info','warn','error')),
  source     text        not null,
  message    text        not null,
  context    jsonb       not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists logs_level_time_idx on scanner_logs (level, created_at desc);
create index if not exists logs_source_time_idx on scanner_logs (source, created_at desc);

create table if not exists guild_settings (
  guild_id                    text primary key,
  -- channel routing
  all_leads_channel_id        text,
  hot_leads_channel_id        text,
  tiny_discords_channel_id    text,
  high_revenue_channel_id     text,
  trending_games_channel_id   text,
  saved_leads_channel_id      text,
  contacted_channel_id        text,
  scanner_logs_channel_id     text,
  summary_channel_id          text,
  -- discovery filters
  min_ccu                     integer     not null default 1000,
  max_ccu                     integer     not null default 4999,
  scan_interval_minutes       integer     not null default 10 check (scan_interval_minutes >= 2),
  min_score                   integer     not null default 0 check (min_score between 0 and 100),
  min_revenue_monthly         numeric(14,2) not null default 0,
  max_discord_ratio           numeric(8,2),        -- null = unlimited
  require_discord             boolean     not null default false,
  exclude_contacted           boolean     not null default true,
  exclude_contacted_creators  boolean     not null default false,
  -- routing thresholds (configurable)
  hot_score_threshold         integer     not null default 80,
  tiny_ratio_threshold        numeric(8,2) not null default 1,
  high_revenue_threshold      numeric(14,2) not null default 10000,
  trending_growth_threshold   numeric(9,3) not null default 25,
  -- behaviour
  scanner_enabled             boolean     not null default true,
  daily_summary_enabled       boolean     not null default true,
  staff_role_ids              text[]      not null default '{}',
  -- calibrated revenue model (USD per average player-hour)
  revenue_per_player_hour       numeric(10,6) not null default 0.010000,
  revenue_per_player_hour_low   numeric(10,6) not null default 0.006000,
  revenue_per_player_hour_high  numeric(10,6) not null default 0.016000,
  updated_at                  timestamptz not null default now()
);

create table if not exists provider_status (
  provider              text primary key,
  enabled               boolean     not null default true,
  display_name          text,
  last_success_at       timestamptz,
  last_error            text,
  last_error_at         timestamptz,
  consecutive_failures  integer     not null default 0,
  rate_limited_until    timestamptz,
  requests_total        bigint      not null default 0,
  requests_failed       bigint      not null default 0,
  metadata              jsonb       not null default '{}'::jsonb,
  updated_at            timestamptz not null default now()
);

insert into provider_status (provider, display_name, enabled) values
  ('roblox_explore',   'Roblox Explore API',   true),
  ('roblox_search',    'Roblox Omni Search',   true),
  ('roblox_games',     'Roblox Games API',     true),
  ('roblox_groups',    'Roblox Groups API',    true),
  ('discord_invites',  'Discord Invite API',   true),
  ('rolimons',         'Rolimons Game List',   true),
  ('rostats',          'RoStats API',          true),
  ('player_hours_model','Player-Hours Model',  true)
on conflict (provider) do nothing;
