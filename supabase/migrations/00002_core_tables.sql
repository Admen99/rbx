-- ═══════════════════════════════════════════════════════════════
-- RoLeads 00002 — core tables (games, creators, snapshots,
-- Discord discovery, revenue, lead lifecycle)
-- Conventions:
--   * Universe ID is the unique game identifier (bigint PK).
--   * Discord snowflakes are stored as TEXT.
--   * All timestamps are timestamptz (UTC).
-- ═══════════════════════════════════════════════════════════════

create table if not exists games (
  universe_id        bigint primary key,
  root_place_id      bigint,
  name               text        not null default '',
  description        text        not null default '',
  url                text,
  icon_url           text,
  genre              text,
  current_ccu        integer     not null default 0,
  avg_ccu_24h        integer,                     -- null = not yet observed
  peak_ccu_24h       integer,                     -- null = not yet observed
  growth_7d          numeric(9,3),                -- percent, null = unknown
  total_visits       bigint      not null default 0,
  favorites          bigint      not null default 0,
  up_votes           integer,
  down_votes         integer,
  like_pct           numeric(5,2),
  roblox_created_at  timestamptz,
  roblox_updated_at  timestamptz,
  creator_id         bigint      not null,
  creator_type       text        not null check (creator_type in ('User','Group','Team')),
  creator_name       text,
  discovery_source   text,
  first_seen_at      timestamptz not null default now(),
  last_refreshed_at  timestamptz,
  enriched_at        timestamptz,
  in_ccu_range       boolean     not null default false,
  last_in_range_at   timestamptz,
  is_active          boolean     not null default true
);

create index if not exists games_ccu_idx        on games (current_ccu);
create index if not exists games_creator_idx    on games (creator_id, creator_type);
create index if not exists games_refresh_idx     on games (last_refreshed_at);
create index if not exists games_range_idx       on games (in_ccu_range, last_in_range_at);
create index if not exists games_first_seen_idx  on games (first_seen_at);

create table if not exists creators (
  creator_id              bigint      not null,
  creator_type            text        not null check (creator_type in ('User','Group','Team')),
  name                    text,
  description             text,
  member_count            integer,                -- group members (null for users)
  icon_url                text,
  url                     text,
  other_discovered_games  integer     not null default 0,
  last_refreshed_at       timestamptz,
  primary key (creator_id, creator_type)
);

create table if not exists game_snapshots (
  id                    bigint generated always as identity primary key,
  universe_id           bigint      not null references games (universe_id) on delete cascade,
  captured_at           timestamptz not null default now(),
  ccu                   integer,
  visits                bigint,
  favorites             bigint,
  up_votes              integer,
  down_votes            integer,
  avg_ccu_24h           integer,
  peak_ccu_24h          integer,
  growth_7d             numeric(9,3),
  revenue_monthly_low   numeric(14,2),
  revenue_monthly_point numeric(14,2),
  revenue_monthly_high  numeric(14,2),
  revenue_provider      text
);
create index if not exists snapshots_universe_time_idx on game_snapshots (universe_id, captured_at desc);
create index if not exists snapshots_captured_idx      on game_snapshots (captured_at);

-- ── Discord discovery ──────────────────────────────────────────

create table if not exists discord_servers (
  server_id        text primary key,             -- snowflake as text
  name             text,
  icon_url         text,
  member_count     integer,
  online_count     integer,
  is_valid         boolean     not null default true,
  is_shared        boolean     not null default false,  -- linked by >1 game
  linked_games     integer     not null default 1,
  first_seen_at    timestamptz not null default now(),
  last_checked_at  timestamptz
);

create table if not exists discord_invites (
  code                     text primary key,
  server_id                text references discord_servers (server_id) on delete set null,
  url                      text        not null,
  is_valid                 boolean,
  expired                  boolean     not null default false,
  approximate_member_count integer,
  approximate_online_count integer,
  last_source              text,                  -- where the invite came from
  last_checked_at          timestamptz,
  check_error              text
);
create index if not exists discord_invites_server_idx on discord_invites (server_id);

create table if not exists game_discord_links (
  id          bigint generated always as identity primary key,
  universe_id bigint      not null references games (universe_id) on delete cascade,
  invite_code text        not null references discord_invites (code) on delete cascade,
  source      text        not null check (source in
                ('game_social_links','game_description','group_social_links','group_description')),
  first_seen_at timestamptz not null default now(),
  unique (universe_id, invite_code, source)
);
create index if not exists gdl_universe_idx on game_discord_links (universe_id);
create index if not exists gdl_invite_idx   on game_discord_links (invite_code);

-- ── Revenue ────────────────────────────────────────────────────

create table if not exists revenue_estimates (
  universe_id     bigint      not null references games (universe_id) on delete cascade,
  provider        text        not null,           -- 'rostats' | 'player_hours_model'
  is_model        boolean     not null default false,
  daily_low       numeric(14,2),
  daily_point     numeric(14,2),
  daily_high      numeric(14,2),
  monthly_low     numeric(14,2),
  monthly_point   numeric(14,2),
  monthly_high    numeric(14,2),
  currency        text        not null default 'USD',
  confidence      text        not null default 'Low' check (confidence in ('High','Medium','Low')),
  methodology     text,
  computed_at     timestamptz not null default now(),
  primary key (universe_id, provider)
);

-- ── Lead lifecycle ─────────────────────────────────────────────

create table if not exists lead_scores (
  universe_id      bigint primary key references games (universe_id) on delete cascade,
  score            integer     not null check (score between 0 and 100),
  classification   text        not null,
  breakdown        jsonb       not null default '{}'::jsonb,
  explanation      text,
  confidence       text        not null default 'Medium' check (confidence in ('High','Medium','Low')),
  missing          text[]      not null default '{}',
  scored_at        timestamptz not null default now()
);

create table if not exists lead_status (
  universe_id    bigint primary key references games (universe_id) on delete cascade,
  status         text        not null default 'new'
                   check (status in ('new','posted','contacted','saved','ignored')),
  qualified      boolean     not null default false,
  qualified_at   timestamptz,
  contacted_by   text,
  contacted_at   timestamptz,
  updated_at     timestamptz not null default now(),
  notes          text
);
create index if not exists lead_status_status_idx on lead_status (status);

create table if not exists contact_history (
  id              bigint generated always as identity primary key,
  universe_id     bigint      not null,
  discord_user_id text        not null,
  action          text        not null check (action in ('contacted','saved','ignored','unignored')),
  guild_id        text,
  metadata        jsonb       not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);
create index if not exists contact_history_universe_idx on contact_history (universe_id, created_at desc);
create index if not exists contact_history_user_idx     on contact_history (discord_user_id);

create table if not exists saved_leads (
  universe_id bigint      not null,
  guild_id    text        not null,
  saved_by    text        not null,
  saved_at    timestamptz not null default now(),
  primary key (universe_id, guild_id)
);

create table if not exists ignored_leads (
  universe_id bigint      not null,
  guild_id    text        not null,
  ignored_by  text        not null,
  ignored_at  timestamptz not null default now(),
  primary key (universe_id, guild_id)
);

-- Persisted Discord message ids for embed updates (unique per channel).
create table if not exists posted_messages (
  id          bigint generated always as identity primary key,
  guild_id    text        not null,
  channel_key text        not null check (channel_key in
                ('all_leads','hot_leads','tiny_discords','high_revenue',
                 'trending_games','saved_leads','contacted','scanner_logs')),
  universe_id bigint      not null,
  channel_id  text        not null,
  message_id  text        not null,
  posted_at   timestamptz not null default now(),
  unique (guild_id, channel_key, universe_id)
);
create index if not exists posted_universe_idx on posted_messages (universe_id);
create index if not exists posted_channel_idx  on posted_messages (guild_id, channel_key, posted_at desc);
