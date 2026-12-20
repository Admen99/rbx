/** Job dispatcher — maps scanner_jobs.type to its handler. */

import type { JobRow } from "../../types";
import { jobDiscover, jobEnrichBatch } from "./discover";
import { jobRefreshActive, jobRefreshInactive } from "./refresh";
import {
  jobRefreshDiscord,
  jobRefreshRevenue,
  jobRefreshCreator,
  jobPruneSnapshots,
} from "./maintenance";
import { jobDailySummary } from "./summary";
import { tryPostLead } from "../post";
import { jobRefreshFast } from "./fast";
import { enrichGame } from "../enrich";
import { scoreLead } from "../../scoring/engine";
import { upsertLeadScore } from "../../db/leads";
import { loadContext } from "../enrich";
import { logger } from "../../util/logger";

const log = logger("jobs");

export async function dispatch(job: JobRow): Promise<Record<string, unknown>> {
  const p = job.payload ?? {};
  switch (job.type) {
    case "discover":
      if (Array.isArray(p.continueEnrich) && p.continueEnrich.length) {
        return jobEnrichBatch(p.continueEnrich as number[]);
      }
      return jobDiscover();

    case "refresh_fast":
      return jobRefreshFast();

    case "refresh_active":
      return jobRefreshActive();

    case "refresh_inactive":
      return jobRefreshInactive();

    case "refresh_discord":
      return jobRefreshDiscord();

    case "refresh_revenue":
      return jobRefreshRevenue();

    case "refresh_creator":
      return jobRefreshCreator();

    case "daily_summary":
      return jobDailySummary();

    case "prune_snapshots":
      return jobPruneSnapshots();

    case "enrich_game": {
      const universeId = Number(p.universeId);
      if (!universeId) throw new Error("enrich_game: missing universeId");
      const result = await enrichGame(universeId);
      // Enrichment done → evaluate posting immediately.
      await tryPostLead(universeId, { enrichFirst: false });
      return { universeId, score: result?.score.score ?? null };
    }

    case "score_game": {
      const universeId = Number(p.universeId);
      if (!universeId) throw new Error("score_game: missing universeId");
      const ctx = await loadContext(universeId);
      if (!ctx) return { universeId, skipped: "no game" };
      const score = scoreLead(ctx);
      await upsertLeadScore(universeId, score);
      return { universeId, score: score.score };
    }

    case "post_lead": {
      const universeId = Number(p.universeId);
      if (!universeId) throw new Error("post_lead: missing universeId");
      const retry = typeof p.retry === "number" ? p.retry : 0;
      const outcome = await tryPostLead(universeId, { retry });
      return {
        universeId,
        posted: outcome.posted.length,
        skipped: outcome.skipped.length,
        notQualified: outcome.notQualified,
      };
    }

    default:
      log.warn("unknown job type", { type: job.type, id: job.id });
      return { skipped: `unknown type ${job.type}` };
  }
}
