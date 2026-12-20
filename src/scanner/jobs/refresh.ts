/**
 * Refresh jobs: keep monitored games' statistics current, track
 * entering/leaving the configured CCU range, snapshot history and
 * re-evaluate lead posting.
 *
 *   refresh_active   — in-range / recently-in-range games, every 10 min
 *   refresh_inactive — everything else, every 3 hours
 *
 * Batch size per Roblox Games API call: 20 universe ids (validated).
 * The CCU-range flag uses the union of all guilds' configured bounds;
 * per-guild gates are re-checked at post time.
 */

import { db, unwrap } from "../../db/client";
import { fetchGames } from "../../roblox/api";
import { recordSnapshot, refreshGameStats, setRange } from "../../db/games";
import { enqueue } from "../../db/jobs";
import { unionRangeBounds } from "../../db/settings";
import { finishRun, startRun } from "../runs";
import { logger } from "../../util/logger";
import { getStoredRevenue } from "../../revenue";
import type { GameRow, RobloxGame } from "../../types";

const log = logger("job.refresh");

const ACTIVE_LIMIT = 500;
const INACTIVE_LIMIT = 400;

async function rangeBounds(): Promise<{ min: number; max: number }> {
  return unionRangeBounds();
}

async function selectActive(): Promise<GameRow[]> {
  const threeHoursAgo = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
  return (await unwrap(
    await db()
      .from("games")
      .select("*")
      .eq("is_active", true)
      .or(`in_ccu_range.eq.true,last_in_range_at.gte.${threeHoursAgo}`)
      .lt("last_refreshed_at", new Date(Date.now() - 9 * 60_000).toISOString())
      .order("current_ccu", { ascending: false })
      .limit(ACTIVE_LIMIT),
    "selectActive",
  )) as GameRow[];
}

async function selectInactive(): Promise<GameRow[]> {
  const threeHoursAgo = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
  return (await unwrap(
    await db()
      .from("games")
      .select("*")
      .eq("is_active", true)
      .eq("in_ccu_range", false)
      .or(`last_in_range_at.is.null,last_in_range_at.lt.${threeHoursAgo}`)
      .lt("last_refreshed_at", threeHoursAgo)
      .order("last_refreshed_at", { ascending: true, nullsFirst: true })
      .limit(INACTIVE_LIMIT),
    "selectInactive",
  )) as GameRow[];
}

async function isQualifiedSomewhere(universeId: number): Promise<boolean> {
  const row = (await unwrap(
    await db().from("lead_status").select("qualified").eq("universe_id", universeId).maybeSingle(),
    "isQualifiedSomewhere",
  )) as { qualified: boolean } | null;
  return !!row?.qualified;
}

async function refreshBatch(
  games: GameRow[],
  bounds: { min: number; max: number },
  opts: { evaluatePost: boolean },
): Promise<{ refreshed: number; entered: number; left: number; postEnqueued: number }> {
  const ids = games.map((g) => g.universe_id);
  const fresh = await fetchGames(ids);
  const byId = new Map<number, RobloxGame>(fresh.map((f) => [f.id, f]));

  let refreshed = 0;
  let entered = 0;
  let left = 0;
  let postEnqueued = 0;

  for (const before of games) {
    const api = byId.get(before.universe_id);
    if (!api) {
      // game deleted / made private → stop monitoring honestly
      await db().from("games").update({ is_active: false }).eq("universe_id", before.universe_id);
      continue;
    }
    try {
      const after = await refreshGameStats(before.universe_id, api);
      if (!after) continue;
      refreshed++;

      const revenue = await getStoredRevenue(before.universe_id);
      await recordSnapshot(before.universe_id, {
        ccu: after.current_ccu,
        visits: after.total_visits,
        favorites: after.favorites,
        upVotes: after.up_votes,
        downVotes: after.down_votes,
        revenue: revenue
          ? {
              low: revenue.monthlyLow,
              point: revenue.monthlyPoint,
              high: revenue.monthlyHigh,
              provider: revenue.provider,
            }
          : null,
      });

      const wasIn = before.in_ccu_range;
      const isIn = after.current_ccu >= bounds.min && after.current_ccu <= bounds.max;
      if (isIn !== wasIn) {
        await setRange(before.universe_id, isIn);
        if (isIn) {
          entered++;
          log.info("game entered CCU range", { universeId: before.universe_id, ccu: after.current_ccu });
        } else {
          left++;
          log.info("game left CCU range", { universeId: before.universe_id, ccu: after.current_ccu });
        }
      }

      if (opts.evaluatePost) {
        const justEntered = isIn && !wasIn;
        const neverQualified = !(await isQualifiedSomewhere(before.universe_id));
        if (justEntered) {
          // Freshly in-band: run the full enrichment pipeline first so the
          // lead embed carries revenue + Discord intelligence (the enrich
          // range-gate then enqueues the actual post).
          await enqueue("enrich_game", { universeId: before.universe_id }, { priority: 15, dedupeKey: `enrich:${before.universe_id}` });
          postEnqueued++;
        } else if (isIn && neverQualified) {
          await enqueue("post_lead", { universeId: before.universe_id }, { priority: 70, dedupeKey: `post:${before.universe_id}` });
          postEnqueued++;
        }
      }
    } catch (err) {
      log.warn("refresh failed for game", { universeId: before.universe_id, error: String(err) });
    }
  }

  return { refreshed, entered, left, postEnqueued };
}

export async function jobRefreshActive(): Promise<Record<string, unknown>> {
  const runId = await startRun("refresh_active");
  try {
    const games = await selectActive();
    const bounds = await rangeBounds();
    const stats = await refreshBatch(games, bounds, { evaluatePost: true });
    await finishRun(runId, "ok", { selected: games.length, ...stats });
    log.info("active refresh complete", { selected: games.length, ...stats });
    return { selected: games.length, ...stats };
  } catch (err) {
    await finishRun(runId, "error", {}, String(err));
    throw err;
  }
}

export async function jobRefreshInactive(): Promise<Record<string, unknown>> {
  const runId = await startRun("refresh_inactive");
  try {
    const games = await selectInactive();
    const bounds = await rangeBounds();
    const stats = await refreshBatch(games, bounds, { evaluatePost: false });
    await finishRun(runId, "ok", { selected: games.length, ...stats });
    log.info("inactive refresh complete", { selected: games.length, ...stats });
    return { selected: games.length, ...stats };
  } catch (err) {
    await finishRun(runId, "error", {}, String(err));
    throw err;
  }
}
