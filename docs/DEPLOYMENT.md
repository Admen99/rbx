# RoLeads — Deployment guide

Three pieces, each with a clear job:

| Piece | Runs | Why |
|---|---|---|
| **Vercel** (Hobby, free) | `/api/interactions`, daily cron, optional tick | Discord requires a public HTTPS endpoint for interactions; Hobby cron is **daily-only** (verified Vercel docs), so it only hosts the daily summary + fallback tick |
| **Railway** (Free plan — $5/mo credit, no card) | gateway + queue runner + scheduler, 24/7 | 10-minute scanning cannot run on Vercel Hobby; the Discord gateway WebSocket also keeps the Free container awake (Railway docs: "a bot holding a WebSocket … keeps itself awake") |
| **Supabase** (Free) | Postgres, `pg_cron` every minute, job queue | Durable state; `scanner_tick()` enqueues interval jobs even if Railway restarts |

## A. Supabase

1. Create project → run the 4 migrations (`docs/SETUP.md` §2).
2. Confirm `select scanner_tick();` works and `cron.job` has `roleads-tick`.

## B. Vercel

### Option 1 — Git integration (recommended)

1. Push this repo to GitHub (see below).
2. Vercel → **Add New → Project** → import the repo.
   Framework preset: **Other**. Build command: `npm ci && npm run build`
   (the `api/` functions are compiled by Vercel from source; the build step
   also type-checks everything).
3. Add the environment variables from `docs/SETUP.md` §3 (Production + Preview).
4. Deploy → note the URL, e.g. `https://roleads-<x>.vercel.app`.
5. Discord Developer Portal → **Interactions Endpoint URL**:
   `https://roleads-<x>.vercel.app/api/interactions`
   Discord will send a PING and verify the public key before saving.

### Option 2 — CLI / files deploy (no GitHub needed)

```bash
npm i -g vercel
vercel link --yes          # create/attach the project
vercel env add DISCORD_BOT_TOKEN production   # …repeat for each key
vercel --prod
```

`vercel.json` already declares:

```jsonc
"crons": [{ "path": "/api/cron/daily", "schedule": "0 0 * * *" }]   // Hobby-legal (daily)
"functions": { "api/interactions.ts": { "maxDuration": 15 }, … }
```

> Vercel Hobby limits (verified): **daily** cron only, ±59 min precision.
> That is why 10-minute scanning lives on Railway, not here.

## C. Railway (24/7 worker — free plan)

Railway Free = **$5 usage/month, no credit card**, 1 project / 3 services,
1 vCPU + 0.5 GB per service (Railway docs, Dec 2026). The worker holds the
Discord gateway open, which both keeps the bot online and keeps the container
from sleeping.

1. New project → **GitHub Repo** deploy (or `railway up` from a local checkout).
   `railway.json` already sets:
   - build: `npm ci && npm run build`
   - start: `node dist/worker/main.js`, restart on failure (max 20 retries)
2. Add the same environment variables as Vercel (Secrets → `DISCORD_BOT_TOKEN`,
   `SUPABASE_SERVICE_ROLE_KEY`, etc.). Set `INTERACTION_HANDLER=http` when the
   Vercel endpoint URL is configured (default).
3. Deploy. Watch logs: `discord gateway ready` + `runner started` +
   `scheduler tick`.
4. If you prefer **not** to use Vercel for interactions: leave the portal's
   Interactions Endpoint URL empty and set `INTERACTION_HANDLER=gateway` —
   the Railway process then answers commands/buttons over the gateway.

### Optional: VPS instead of Railway

Any $0–5 VPS works: `npm ci && npm run build`, then run
`node dist/worker/main.js` under systemd/pm2 with the same env vars.

## D. Post-deploy checklist

1. `/scanner status` → 🟢 Scanner Online, `Last scan` fresh.
2. `/scanner run` → leads appear in `#all-leads` within ~1 min.
3. Press every button once on a test lead (contacted/save/ignore/refresh/
   details) — all state persists in Supabase.
4. Confirm Vercel cron ran: Deployments → `/api/cron/daily` invocation.
5. Confirm `pg_cron` tick: `select * from cron.job_run_details order by start_time desc limit 5;`
6. (Optional) `curl -X POST -H "authorization: Bearer $CRON_SECRET" https://<deployment>/api/jobs/tick`
   → `{"claimed": n, …}` as a manual queue drain.

## E. Costs (realistic)

| Service | Plan | Cost |
|---|---|---|
| Supabase | Free | $0 (2 projects, 500 MB DB — plenty for snapshots) |
| Vercel | Hobby | $0 (daily cron + interaction calls are within limits for a single bot) |
| Railway | Free | $0 — $5 monthly credit covers a small always-on container + egress (a gateway bot is Railway's own example workload) |
| RoStats | Pro | $0 **or** $20/mo if you want external revenue estimates |
| Discord | — | $0 (bots are free) |

If Railway's Free credit is ever exceeded, the service stops until the next
cycle (data is safe in Supabase) — upgrade to Hobby ($5) or move the worker to
a VPS.

## F. Scaling notes

- Queue concurrency: `WORKER_CONCURRENCY` (default 3) — raise carefully; Roblox
  rate limits are enforced per host in `src/util/http.ts`.
- Multiple guilds share one scanner; each guild's filters gate posting at
  `src/scanner/post.ts`.
- Snapshot retention: nightly `roleads-prune` cron keeps 90 days of snapshots.
