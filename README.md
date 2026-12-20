# RoLeads — 24/7 Roblox Lead Discovery Discord Bot

RoLeads scans Roblox discovery surfaces around the clock, tracks experiences inside
your configured CCU window, discovers their Discord communities, estimates revenue
and posts scored leads into routed Discord channels — using a **real bot account**
(no webhooks), **Supabase** for storage/queues/cron, **Vercel** for the Discord
interactions endpoint and daily cron, and **Railway (free plan)** for the persistent
gateway + job worker.

```
┌──────────────┐   interactions    ┌─────────────────┐
│   Discord    │ ────────────────► │ Vercel          │
│  (bot user)  │  POST /api/…      │  interactions   │
└──────┬───────┘                   │  daily cron     │
       │ gateway (WebSocket)       │  job tick       │
       ▼                           └────────┬────────┘
┌──────────────┐   claims jobs (SKIP LOCKED)│
│ Railway      │ ◄──────────────────────────┤
│ worker:      │                            │
│  • gateway   │        ┌───────────────────▼──────────────┐
│  • queue     │ ─────► │ Supabase Postgres                │
│  • scheduler │        │  games · leads · queue · settings │
└──────────────┘        │  pg_cron: scanner_tick() /min    │
                        └───────────────────▲──────────────┘
                                            │
                        ┌───────────────────┴──────────────┐
                        │ Roblox APIs · Discord Invite API  │
                        │ RoStats (optional) · Rolimons     │
                        └──────────────────────────────────┘
```

## Features

- **Multi-source discovery** — official Explore sorts, Omni Search keyword sweep,
  Rolimons list, optional RoStats table. Deduplicated by Universe ID. Coverage is
  explicitly *not* exhaustive (Roblox publishes no "all games" feed).
- **Full game intel** — name, description, icon, CCU, visits, favorites, rating,
  creation/update dates, creator + group member count, 7-day growth from our own
  snapshot history.
- **Discord discovery** — game social links → group social links → game
  description → group description; validated through Discord's
  `invites/{code}?with_counts=true`. Expired invites detected. Never joins or
  messages anything.
- **Revenue** — modular providers: RoStats (validated third-party API) + a
  configurable, calibrated *player-hours model*. Unavailable is shown as
  `Unavailable`; estimates are always labelled as estimates.
- **Transparent scoring /100** — revenue 30 · Discord ratio 30 · CCU 15 ·
  growth 15 · Discord access 5 · rating 5, with per-component breakdown,
  missing-data flags and score confidence. Missing Discord data is **never**
  treated as a tiny community.
- **Interactive leads** — reference-style embed with classification colours and
  working buttons: Mark Contacted (persisted user + timestamp), Save (+
  repost), Ignore, Refresh (re-pull + re-score + edit), Details (ephemeral
  panel with methodology, history, contact log).
- **Channel routing** — #all-leads, #hot-leads (80+), #tiny-discords (<1x),
  #high-revenue ($10k+), #trending-games (>25%/wk), #saved-leads, #contacted,
  #scanner-logs — all thresholds configurable, duplicate posts prevented per
  channel.
- **24/7 automation** — persistent queue with `SKIP LOCKED` claiming, leases,
  exponential-backoff retries, crash recovery, dedupe keys, run tracking,
  structured logs; `pg_cron` ticks every minute as a second scheduler.
- **Creator dedupe** — "Previously contacted creator.", "Creator owns N other
  discovered games.", "Shared Discord server across N games." warnings, plus
  optional auto-exclusion of contacted creators.

## Repository layout

```
api/                     Vercel serverless functions
  interactions.ts        Discord interactions endpoint (Ed25519-verified)
  cron/daily.ts          Daily summary + maintenance enqueue
  jobs/tick.ts           Bounded queue drain (fallback/manual)
  health.ts              Health probe
src/
  config.ts, types.ts, util/       env config, domain types, http/rate-limits
  db/                              Supabase access (games, leads, jobs, settings)
  roblox/                          validated Roblox API clients + discovery feeds
  discord/                         embeds, buttons, commands, routing, REST
  discord/handlers/                slash command + button handlers
  revenue/                         provider registry: rostats + player-hours model
  scoring/                         scoring engine + explanations
  scanner/                         scheduler, queue runner, jobs, enrichment, posting
  interactions/                    Ed25519 verify + shared interaction router
  worker/main.ts                   Railway process (gateway + queue + scheduler)
scripts/register-commands.ts       slash command registration
supabase/migrations/               schema, queue functions, pg_cron schedules
tests/                             132 automated tests (vitest)
docs/                              DATA_SOURCES · SETUP · DEPLOYMENT
```

## Quick start (local)

```bash
cp .env.example .env        # fill in Discord + Supabase values
npm install
npm test                    # 132 tests
npm run build
npm run register            # register slash commands (set DISCORD_GUILD_ID for instant)
npm run worker:dev          # run the gateway + scanner locally
```

## Documentation

| Doc | Contents |
|---|---|
| [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md) | Live validation of every Roblox/Discord/revenue endpoint used, limits and honesty notes |
| [`docs/SETUP.md`](docs/SETUP.md) | Discord application, Supabase schema, commands, configuration |
| [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Vercel + Railway + Supabase Cron deployment, env vars, post-deploy checklist |

## Environment

See [`.env.example`](.env.example). Required: `DISCORD_BOT_TOKEN`,
`DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY`, `SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`. Optional but recommended: `ROSTATS_API_KEY`
(external revenue + CCU averages), `ROBLOSECURITY` (authenticated social-link
discovery), `CRON_SECRET` (protects cron/tick endpoints).

## Honesty notes

- Discovery covers Roblox's public discovery surfaces — it is **not** an
  exhaustive catalogue of every experience.
- Every revenue number is an **estimate** (provider or calibrated model), never
  a verified earning. The embed and Details panel always say so.
- Growth/avg/peak CCU come from our own snapshots once history exists (or
  RoStats when configured); until then they display as pending/unavailable.

MIT licensed.
