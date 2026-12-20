/**
 * Fast lane: refreshes a small staleness-ordered slice of the catalogue
 * every few seconds so CCU-range entries/exits are caught in near
 * real-time (the user-facing "scan every 1–3s" behaviour).
 *
 * Design for rate limits:
 *  • only "near-band" games are polled (CCU within 0.5×–2× of the
 *    configured band) plus anything currently/recently in band — the
 *    churn zone where leads actually appear;
 *  • a slice cap (SLICE) spreads the full near-band set over several
 *    ticks instead of hammering the Games API in one go;
 *  • snapshots are throttled to one per game per 10 minutes;
 *  • on 429 the shared HTTP layer pauses the host and the cycle ends
 *    early — the next tick simply retries later;
 *  • one live job per type (enqueue_due_schedules guard) — a slow cycle
 *    never stacks up behind itself.
 */

import { db, unwrap } from "../../db/client";
import { fetchGames } from "../../roblox/api";
import { refreshGameStats, setRange, recordSnapshot } from "../../db/games";
import { unionRangeBounds } from "../../db/settings";
import { enqueue } from "../../db/jobs";
import { finishRun, startRun } from "../runs";
import { logger } from "../../util/logger";
import type { GameRow } from "../../types";

const log = logger("job.fast");

/** Games refreshed per tick — spreads ~300 near-band games over ~15 s. */
const SLICE = 60;
/** One snapshot per game per 10 minutes (growth history without bloat). */
const SNAPSHOT_TTL_MS = 10 * 60_000;

export async function jobRefreshFast(): Promise<Record<string, unknown>> {
  const runId = await startRun("refresh_fast");
  try {
    const bounds = await unionRangeBounds();
    const nearMin = Math.max(0, Math.floor(bounds.min / 2));
    const nearMax = bounds.max * 2;
    const tenMinAgo = new Date(Date.now() - 10 * 60_000).toISOString();

    const games = (await unwrap(
      await db()
        .from("games")
        .select("*")
        .eq("is_active", true)
        .or(
          `in_ccu_range.eq.true,last_in_range_at.gte.${tenMinAgo},` +
            `and(current_ccu.gte.${nearMin},current_ccu.lte.${nearMax})`,
        )
        .order("last_refreshed_at", { ascending: true, nullsFirst: true })
        .limit(SLICE),
      "refresh_fast.select",
    )) as GameRow[];

    if (!games.length) {
      const empty = { selected: 0, refreshed: 0, entered: 0, left: 0, snapshots: 0, enrichQueued: 0 };
      await finishRun(runId, "ok", empty);
      return empty;
    }

    const ids = games.map((g) => g.universe_id);
    const fresh = await fetchGames(ids);
    const byId = new Map(fresh.map((f) => [f.id, f]));

    // Snapshot throttle: one bulk query instead of per-game checks.
    const snapCutoff = new Date(Date.now() - SNAPSHOT_TTL_MS).toISOString();
    const recentRows = (await unwrap(
      await db()
        .from("game_snapshots")
        .select("universe_id")
        .in("universe_id", ids)
        .gte("captured_at", snapCutoff),
      "refresh_fast.snapshots",
    )) as Array<{ universe_id: number }>;
    const recentlySnapshotted = new Set(recentRows.map((r) => r.universe_id));

    let refreshed = 0;
    let entered = 0;
    let left = 0;
    let snapshots = 0;
    let enrichQueued = 0;

    for (const before of games) {
      const api = byId.get(before.universe_id);
      if (!api) continue; // deactivation belongs to refresh_active
      try {
        const after = await refreshGameStats(before.universe_id, api);
        if (!after) continue;
        refreshed++;

        if (!recentlySnapshotted.has(before.universe_id)) {
          await recordSnapshot(before.universe_id, {
            ccu: after.current_ccu,
            visits: after.total_visits,
            favorites: after.favorites,
            upVotes: after.up_votes,
            downVotes: after.down_votes,
            revenue: null,
          });
          snapshots++;
        }

        const wasIn = before.in_ccu_range;
        const isIn = after.current_ccu >= bounds.min && after.current_ccu <= bounds.max;
        if (isIn !== wasIn) {
          await setRange(before.universe_id, isIn);
          if (isIn) {
            entered++;
            log.info("game entered CCU range (fast)", {
              universeId: before.universe_id,
              ccu: after.current_ccu,
            });
            // Full pipeline → enrich → range-gate → post.
            await enqueue("enrich_game", { universeId: before.universe_id }, {
              priority: 15,
              dedupeKey: `enrich:${before.universe_id}`,
            });
            enrichQueued++;
          } else {
            left++;
            log.info("game left CCU range (fast)", {
              universeId: before.universe_id,
              ccu: after.current_ccu,
            });
          }
        }
      } catch (err) {
        log.warn("fast refresh failed for game", {
          universeId: before.universe_id,
          error: String(err),
        });
      }
    }

    const stats = { selected: games.length, refreshed, entered, left, snapshots, enrichQueued };
    await finishRun(runId, "ok", stats);
    if (entered || left) log.info("fast lane cycle", stats);
    return stats;
  } catch (err) {
    await finishRun(runId, "error", {}, String(err));
    throw err;
  }
}
