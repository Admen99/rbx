# RoLeads — Setup guide

## 1. Discord application

1. Create an application at <https://discord.com/developers/applications>.
2. **Bot** → Add Bot → copy the **bot token** (`DISCORD_BOT_TOKEN`).
   Enable *Presence Intent* is **not** needed; *Server Members Intent* is not
   needed either — RoLeads only needs the default `Guilds` intent.
3. **General Information** → copy **Application ID** (`DISCORD_APPLICATION_ID`)
   and **Public Key** (`DISCORD_PUBLIC_KEY`).
4. **OAuth2 → URL Generator**: scopes `bot`, `applications.commands`;
   permissions: *Send Messages*, *Embed Links*, *Use External Emojis*.
   Invite the bot to your server.
5. Invite link template:
   `https://discord.com/oauth2/authorize?client_id=<APP_ID>&scope=bot%20applications.commands&permissions=277025508352`

> The interactions endpoint URL is set **after** Vercel deployment
> (see `docs/DEPLOYMENT.md`).

## 2. Supabase database

1. Create a project (region close to you, e.g. `ap-southeast-1` for PH).
2. Apply the migrations in order (SQL editor or CLI):
   - `supabase/migrations/00001_extensions.sql` (pg_cron, pgcrypto)
   - `supabase/migrations/00002_core_tables.sql`
   - `supabase/migrations/00003_scanner_tables.sql` (queue, schedules, settings)
   - `supabase/migrations/00004_functions.sql` (queue functions + **pg_cron schedules**)
3. Verify pg_cron is active:
   ```sql
   select jobid, schedule from cron.job where jobname like 'roleads%';
   -- expect: roleads-tick ('* * * * *') and roleads-prune ('30 0 * * *')
   select scanner_tick();   -- manual tick should return {"enqueued": …, "recovered": …}
   ```
4. From **Project Settings → API** copy:
   - Project URL → `SUPABASE_URL`
   - `service_role` secret → `SUPABASE_SERVICE_ROLE_KEY` (server-only!)

Migrations are idempotent (`if not exists` / `on conflict do nothing`).

## 3. Environment variables

Copy `.env.example` → `.env` and fill in the values. The same keys must exist in
**Vercel** (project env: Production + Preview) and **Railway** (service env):

| Key | Required | Notes |
|---|---|---|
| `DISCORD_BOT_TOKEN` | ✅ | bot token (secret) |
| `DISCORD_APPLICATION_ID` | ✅ | application id |
| `DISCORD_PUBLIC_KEY` | ✅ | for Ed25519 interaction verification |
| `DISCORD_GUILD_ID` | dev | instant guild-scoped command registration |
| `SUPABASE_URL` | ✅ | project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | ✅ | secret — never expose client-side |
| `BASE_URL` | ✅ | Vercel deployment URL (no trailing slash) |
| `CRON_SECRET` | ✅* | protects `/api/cron/*` and `/api/jobs/tick` (any long random string) |
| `ROSTATS_API_KEY` | optional | enables RoStats revenue/CCU provider |
| `ROBLOSECURITY` | optional | enables authenticated game/group social-link discovery |
| `SCANNER_ENABLED` | optional | `true` (default) |
| `WORKER_CONCURRENCY` | optional | `3` (default) |
| `INTERACTION_HANDLER` | optional | `http` (default) or `gateway` |
| `LOG_LEVEL` | optional | `debug\|info\|warn\|error` |

\* strongly recommended in production.

## 4. Register slash commands

```bash
# guild-scoped (instant, recommended while developing)
DISCORD_GUILD_ID=<your guild id> npm run register

# global (can take up to an hour)
npm run register
```

Commands: `/scanner`, `/config`, `/game`, `/leads`, `/creator`, `/discord`,
`/stats`, `/help`. `scanner` and `config` require **Manage Server** or a
configured staff role (`/config staff-roles`).

## 5. Configure your server

```
/config channel type:all-leads       channel:#all-leads
/config channel type:hot-leads       channel:#hot-leads
/config channel type:tiny-discords   channel:#tiny-discords
/config channel type:high-revenue    channel:#high-revenue
/config channel type:trending-games  channel:#trending-games
/config channel type:saved-leads     channel:#saved-leads
/config channel type:contacted       channel:#contacted
/config channel type:scanner-logs    channel:#scanner-logs
/config channel type:daily-summary   channel:#scanner-logs   (or its own channel)

/config min-ccu 1000
/config max-ccu 4999
/config interval 10
/config min-score 0
/config view
```

At least one of `all-leads / hot-leads / tiny-discords / high-revenue /
trending-games` must be set for a guild to receive leads.

## 6. First run checklist

1. `/scanner status` → 🟢 Scanner Online (stats populate after the first
   discovery pass).
2. `/scanner run` → forces a discovery pass immediately.
3. `/game lookup <any game URL>` → full lead panel with buttons.
4. Wait ~10 minutes → first auto-posted leads appear in `#all-leads`.
5. `/help` for the in-Discord command overview.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Interactions return 401 from Vercel | `DISCORD_PUBLIC_KEY` mismatch — copy it again from the portal |
| No commands appear | Re-run `npm run register`; check bot is in the guild |
| Scanner Online but no leads | Check `#all-leads` is configured and CCU range isn't filtering everything (`/config view`) |
| Discord discovery rate low | Set `ROBLOSECURITY` (13+ account) to unlock social-links sources |
| Revenue coverage low | Expected for games with no CCU history yet; set `ROSTATS_API_KEY` to accelerate |
| Jobs piling up | Check `/scanner status → Pending jobs`; worker logs; `provider_status` table |
