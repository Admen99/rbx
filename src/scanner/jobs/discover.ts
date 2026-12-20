/** Discovery job: sweep all sources, insert new games, enqueue enrichment. */

import { discoverAll } from "../../roblox/discovery";
import { insertGame } from "../../db/games";
import { enqueue } from "../../db/jobs";
import { gameUrl } from "../../util/ids";
import { finishRun, startRun } from "../runs";
import { logger } from "../../util/logger";

const log = logger("job.discover");

/** Cap enrichment fan-out per discovery run to respect rate limits. */
const ENRICH_PER_RUN = 30;

export async function jobDiscover(): Promise<Record<string, unknown>> {
  const runId = await startRun("discover");
  try {
    const discovered = await discoverAll();
    let inserted = 0;
    const fresh: number[] = [];

    for (const g of discovered) {
      if (!g.rootPlaceId && !g.universeId) continue;
      try {
        const isNew = await insertGame({
          universeId: g.universeId,
          rootPlaceId: g.rootPlaceId || g.universeId,
          name: g.name,
          description: "",
          ccu: g.playerCount,
          visits: 0,
          favorites: 0,
          upVotes: null,
          downVotes: null,
          creatorId: 0,
          creatorType: "User",
          creatorName: "",
          robloxCreated: null,
          robloxUpdated: null,
          discoverySource: g.source,
          url: gameUrl(g.rootPlaceId || g.universeId, g.name),
        });
        if (isNew) {
          inserted++;
          fresh.push(g.universeId);
        }
      } catch (err) {
        log.warn("insert failed", { universeId: g.universeId, error: String(err) });
      }
    }

    // Enrich the newest discoveries immediately (spec).
    let enqueued = 0;
    for (const universeId of fresh.slice(0, ENRICH_PER_RUN)) {
      await enqueue("enrich_game", { universeId }, { priority: 20 });
      enqueued++;
    }
    // If we overflowed the cap, trickle the rest via later runs.
    if (fresh.length > ENRICH_PER_RUN) {
      await enqueue(
        "discover",
        { continueEnrich: fresh.slice(ENRICH_PER_RUN, ENRICH_PER_RUN + 200) },
        { runAfter: new Date(Date.now() + 120_000), priority: 50, dedupeKey: "discover:enrich-overflow" },
      );
    }

    const stats = { discovered: discovered.length, inserted, enqueued };
    await finishRun(runId, "ok", stats);
    log.info("discovery run complete", stats);
    return stats;
  } catch (err) {
    await finishRun(runId, "error", {}, String(err));
    throw err;
  }
}

/** Secondary run carrying overflow enrichment from a previous discover. */
export async function jobEnrichBatch(universeIds: number[]): Promise<Record<string, unknown>> {
  let done = 0;
  for (const uid of universeIds.slice(0, 60)) {
    await enqueue("enrich_game", { universeId: uid }, { priority: 40 });
    done++;
  }
  return { enqueued: done };
}
