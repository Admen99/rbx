/**
 * Game discovery from multiple sources. Coverage is explicitly NOT
 * exhaustive: Roblox exposes no "all games" feed. Sources combined:
 *
 *  1. Explore API sorts (apis.roblox.com/explore-api) — validated live.
 *  2. Omni Search keyword sweep (apis.roblox.com/search-api) — validated.
 *  3. Rolimons public game list (api.rolimons.com) — validated, free.
 *  4. RoStats games table (optional Pro key) — validated, documented.
 *
 * Each source records its outcome in provider_status.
 */

import { getJson, HttpError } from "../util/http";
import { recordProvider } from "../db/logs";
import { logger } from "../util/logger";

const log = logger("discovery");

const SESSION = () =>
  // crypto.randomUUID is available on Node 20
  globalThis.crypto.randomUUID();

const EXPLORE_SORTS = [
  "top-playing-now",
  "top-trending",
  "up-and-coming",
  "fun-with-friends",
  "top-revisited",
];

const KEYWORDS = [
  "tycoon", "simulator", "obby", "horror", "roleplay", "shooter", "racing",
  "tower defense", "fighting", "hangout", "dress up", "parkour", "survival",
  "rpg", "minigames", "trading", "crafting", "story", "movies", "sports",
];

export interface DiscoveredGame {
  universeId: number;
  rootPlaceId: number;
  name: string;
  playerCount: number;
  source: string;
}

interface ExploreSortContent {
  games?: Array<{
    universeId: number;
    rootPlaceId: number;
    name: string;
    playerCount: number;
  }>;
}

/** True when the provider is telling us to back off — circuit-break sweeps. */
function isRateLimited(err: unknown): boolean {
  return err instanceof HttpError && err.status === 429;
}

async function tracked<T>(provider: string, fn: () => Promise<T>): Promise<T> {
  try {
    const out = await fn();
    void recordProvider(provider, true);
    return out;
  } catch (err) {
    void recordProvider(provider, false, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

/** Source 1 — official Discover sorts (top playing, trending, up-and-coming…). */
export async function discoverFromExplore(): Promise<DiscoveredGame[]> {
  const out: DiscoveredGame[] = [];
  for (const sortId of EXPLORE_SORTS) {
    try {
      const res = await tracked("roblox_explore", () =>
        getJson<ExploreSortContent>(
          `https://apis.roblox.com/explore-api/v1/get-sort-content?sessionId=${SESSION()}&sortId=${encodeURIComponent(sortId)}`,
        ),
      );
      for (const g of res.games ?? []) {
        out.push({
          universeId: g.universeId,
          rootPlaceId: g.rootPlaceId,
          name: g.name,
          playerCount: g.playerCount ?? 0,
          source: `explore:${sortId}`,
        });
      }
    } catch (err) {
      if (isRateLimited(err)) {
        log.warn("explore rate limited — stopping sort sweep for this run", { sortId });
        recordProvider("roblox_explore", false, "rate limited");
        break;
      }
      log.warn("explore sort failed", { sortId, error: String(err) });
    }
  }
  return out;
}

interface OmniResponse {
  searchResults?: Array<{
    contents?: Array<{
      universeId?: number;
      rootPlaceId?: number;
      name?: string;
      playerCount?: number;
    }>;
  }>;
}

/** Source 2 — keyword sweep over Roblox search (genre/surface variety).
 *  Keywords are shuffled each run so a rate-limited sweep still rotates
 *  coverage over time, and a 429 circuit-breaks the rest of the sweep
 *  instead of sleeping through it keyword by keyword. */
export async function discoverFromSearch(): Promise<DiscoveredGame[]> {
  const out: DiscoveredGame[] = [];
  const shuffled = [...KEYWORDS];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  // Short sweep per run (rotation across runs preserves coverage) — keeps
  // discovery inside Roblox's burst tolerance now that runs are frequent.
  const keywords = shuffled.slice(0, 6);
  for (const keyword of keywords) {
    try {
      const res = await tracked("roblox_search", () =>
        getJson<OmniResponse>(
          `https://apis.roblox.com/search-api/omni-search?searchQuery=${encodeURIComponent(keyword)}&sessionId=${SESSION()}`,
          { retries: 2 },
        ),
      );
      for (const group of res.searchResults ?? []) {
        for (const g of group.contents ?? []) {
          if (!g.universeId) continue;
          out.push({
            universeId: g.universeId,
            rootPlaceId: g.rootPlaceId ?? 0,
            name: g.name ?? "",
            playerCount: g.playerCount ?? 0,
            source: `search:${keyword}`,
          });
        }
      }
    } catch (err) {
      if (isRateLimited(err)) {
        log.warn("omni search rate limited — circuit-breaking keyword sweep", { keyword });
        recordProvider("roblox_search", false, "rate limited");
        break;
      }
      log.warn("omni search failed", { keyword, error: String(err) });
    }
  }
  return out;
}

interface RolimonsResponse {
  success: boolean;
  game_count: number;
  games: Record<string, [string, number, string]>;
}

/** Source 3 — Rolimons public game list (placeId-keyed, free).
 *  Rolimons keys by PLACE id; we resolve place→universe for the most
 *  active entries only (capped) to respect rate limits. */
export async function discoverFromRolimons(resolveCap = 40): Promise<DiscoveredGame[]> {
  try {
    const res = await tracked("rolimons", () =>
      getJson<RolimonsResponse>("https://api.rolimons.com/games/v1/gamelist"),
    );
    if (!res.success) throw new Error("rolimons returned success=false");
    const entries = Object.entries(res.games)
      .map(([placeId, row]) => ({ placeId: Number(placeId), name: row[0], players: row[1] ?? 0 }))
      .filter((g) => Number.isFinite(g.placeId) && g.placeId > 0)
      .sort((a, b) => b.players - a.players)
      .slice(0, resolveCap);

    const out: DiscoveredGame[] = [];
    for (const g of entries) {
      try {
        const u = await getJson<{ universeId: number }>(
          `https://apis.roblox.com/universes/v1/places/${g.placeId}/universe`,
          { minIntervalMs: 100 },
        );
        if (!u.universeId) continue;
        out.push({
          universeId: u.universeId,
          rootPlaceId: g.placeId,
          name: g.name,
          playerCount: g.players,
          source: "rolimons",
        });
      } catch (err) {
        if (isRateLimited(err)) {
          log.warn("place→universe rate limited — stopping rolimons resolution", { placeId: g.placeId });
          break;
        }
        // deleted or unresolvable place — skip honestly
      }
    }
    return out;
  } catch (err) {
    log.warn("rolimons list failed", { error: String(err) });
    return [];
  }
}

interface RostatsGamesResponse {
  games?: Array<{
    universe_id?: number;
    id?: number;
    name?: string;
    playing?: number;
    avg_ccu_7d?: number;
    est_revenue?: number;
  }>;
}

/** Source 4 — RoStats table (requires ROSTATS_API_KEY). Returns [] without key. */
export async function discoverFromRostats(): Promise<DiscoveredGame[]> {
  const key = process.env.ROSTATS_API_KEY;
  if (!key) return [];
  try {
    const res = await tracked("rostats", () =>
      getJson<RostatsGamesResponse>(
        "https://api.rostats.io/v1/games?sort=playing&limit=100&page=1",
        { headers: { Authorization: `Bearer ${key}` } },
      ),
    );
    return (res.games ?? []).map((g) => ({
      universeId: Number(g.universe_id ?? g.id),
      rootPlaceId: 0,
      name: g.name ?? "",
      playerCount: g.playing ?? 0,
      source: "rostats",
    }));
  } catch (err) {
    log.warn("rostats list failed", { error: String(err) });
    return [];
  }
}

/** Run every enabled source, dedupe by universe id (first source wins). */
export async function discoverAll(): Promise<DiscoveredGame[]> {
  const [explore, search, rolimons, rostats] = await Promise.all([
    discoverFromExplore(),
    discoverFromSearch(),
    discoverFromRolimons(),
    discoverFromRostats(),
  ]);
  const seen = new Map<number, DiscoveredGame>();
  for (const g of [...explore, ...search, ...rolimons, ...rostats]) {
    if (!g.universeId || seen.has(g.universeId)) continue;
    seen.set(g.universeId, g);
  }
  log.info("discovery sweep complete", {
    explore: explore.length,
    search: search.length,
    rolimons: rolimons.length,
    rostats: rostats.length,
    unique: seen.size,
  });
  return [...seen.values()];
}
