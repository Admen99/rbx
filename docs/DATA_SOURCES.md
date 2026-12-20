# RoLeads — Data source validation report

Every endpoint below was **live-tested on 2026-12-20** before being used in code.
Anything that failed validation is documented as unavailable and has a designed
fallback. No endpoint in this repo is assumed to work.

## ✅ Validated working (no authentication)

| Purpose | Endpoint | Result |
|---|---|---|
| Discovery: Discover sorts | `GET https://apis.roblox.com/explore-api/v1/get-sorts?sessionId=<uuid>&device=computer&country=all` | 200 — returns `top-playing-now`, `top-trending`, `up-and-coming`, `fun-with-friends`, `top-revisited` |
| Discovery: sort content | `GET https://apis.roblox.com/explore-api/v1/get-sort-content?sessionId=<uuid>&sortId=<sortId>` | 200 — ~96–98 games per sort with `universeId`, `rootPlaceId`, `name`, `playerCount`, votes. No page token (single page) |
| Discovery: search | `GET https://apis.roblox.com/search-api/omni-search?searchQuery=<kw>&sessionId=<uuid>` | 200 — keyword sweep source |
| Discovery: Rolimons list | `GET https://api.rolimons.com/games/v1/gamelist` | 200 — free, ~8k games keyed by **place id** |
| Place → Universe | `GET https://apis.roblox.com/universes/v1/places/{placeId}/universe` | 200 — `{"universeId":…}` (used to resolve Rolimons entries) |
| Game details (batch) | `GET https://games.roblox.com/v1/games?universeIds=…` | 200 — batch of 20 ids verified; returns name, description, creator, playing, visits, `favoritedCount`, created, updated, votes totals |
| Votes | `GET https://games.roblox.com/v1/games/{universeId}/votes` | 200 |
| Favorites count | `GET https://games.roblox.com/v1/games/{universeId}/favorites/count` | 200 (also inline via `favoritedCount`) |
| Game icon | `GET https://thumbnails.roblox.com/v1/games/icons?universeIds=…` | 200 |
| Game media | `GET https://games.roblox.com/v1/games/{universeId}/media` | 200 |
| Group info | `GET https://groups.roblox.com/v1/groups/{id}` | 200 — name, description, memberCount |
| User info | `GET https://users.roblox.com/v1/users/{id}` | 200 |
| Creator's games | `GET https://games.roblox.com/v2/{users\|groups}/{id}/games?accessFilter=Public` | 200 |
| Group icon | `GET https://thumbnails.roblox.com/v1/groups/icons?groupIds=…` | 200 |
| User avatar | `GET https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=…` | 200 |
| Discord invite validation | `GET https://discord.com/api/v10/invites/{code}?with_counts=true` | 200 with counts for live invites; 404 for unknown/expired (used to detect expiry) |

## ⚠️ Validated but requires credentials (optional adapters)

| Provider | Endpoint | Requirement | Behaviour without it |
|---|---|---|---|
| RoStats API (revenue + CCU averages + trending) | `GET https://api.rostats.io/v1/games/…` etc. ([docs](https://rostats.io/api-docs)) | RoStats **Pro** key (`ROSTATS_API_KEY`, $20/mo, 60 req/min, 5k req/day) | Adapter disabled (401/403 handled); revenue falls back to the calibrated model, CCU averages fall back to our own snapshots |
| Game social links | `GET https://games.roblox.com/v1/games/{id}/social-links/list` | Authenticated **13+** Roblox session (`ROBLOSECURITY`) — confirmed 401 without it (documented in noblox.js and devforum) | Source skipped; Discord discovery continues via descriptions (sources 3 & 4) |
| Group social links | `GET https://groups.roblox.com/v1/groups/{id}/social-links` | Same session cookie — confirmed 403 without it | Same fallback |

## ❌ Validated as unavailable (not used)

| Endpoint | Result | Consequence |
|---|---|---|
| `games.roblox.com/v1/games/list` (old catalogue feed) | **Deprecated** (Roblox announcement, May 2024) | Replaced by explore-api + omni-search + Rolimons |
| `games.roblox.com/v1/games/sorts` | **Deprecated** (same announcement) | Same |
| `apis.roblox.com/universes/v1/places?universeId=…` | 404 | Place→universe uses `/places/{id}/universe` instead |
| Server-rendered game page HTML (discord grep) | 0 matches — SPA loads links client-side | Cannot scrape descriptions from HTML; use the API |
| Open Cloud Analytics Query API (`analytics-query-api`) | Works **only for experiences you own** (per-experience API key) | Not usable for third-party revenue — hence the provider/model layer |

## Revenue methodology (never invented)

1. **RoStats** (when `ROSTATS_API_KEY` is set): third-party published estimate,
   `confidence: Medium`, methodology string links to RoStats' own documentation.
   A ±25% display band is clearly labelled as a display band.
2. **Player-hours model** (always available when the game has any CCU):
   `Monthly Player Hours = Average CCU × 24 × 30`,
   `Monthly Revenue = Hours × Revenue Per Player Hour`.
   Default rate **$0.010/player-hour** (band $0.006–$0.016) — calibrated against
   Roblox's public disclosure that it paid creators ≈$0.0119 per hour of
   engagement platform-wide (Q3 2026). Per-guild configurable via
   `guild_settings.revenue_per_player_hour*`. `confidence: Low`, `isModel: true`.
3. If CCU is unknown → **Unavailable** (scoring flags `revenue` as missing
   instead of guessing).

Average/peak CCU and 7-day growth come from **our own `game_snapshots` history**
(recorded every scan); RoStats accelerates the warm-up for new games when a key
is present. Until enough history exists the embed says "growth pending history".

## Rate limiting & retries

- Token-bucket spacing per host (`minIntervalMs`, 150 ms default; RoStats 1.1 s
  to respect its 60 req/min), `Retry-After` honoured on 429, exponential backoff
  with jitter on 5xx/network errors, no retry on 4xx.
- Every provider outcome is recorded in `provider_status`
  (last success, consecutive failures, rate-limit window) and surfaces in
  `/scanner status` failed-request counts.
- Batches: 20 universe ids per Games API call (validated), discovery fan-out
  capped at 30 enrichments per run, queue concurrency capped by
  `WORKER_CONCURRENCY`.

## Coverage honesty

Roblox does not expose a complete game catalogue API. RoLeads combines four
public surfaces (≈490 games from Explore sorts + keyword search results +
≈8k Rolimons entries resolved top-down + optional RoStats table) and then
continuously refreshes what it has found. **Do not treat RoLeads as exhaustive
coverage of Roblox** — it is a high-signal lead feed over the discoverable
top/mid-tail of the platform.
