/** Periodic maintenance jobs: Discord revalidation, revenue, creators, pruning. */

import { db, unwrap } from "../../db/client";
import { validateInvite } from "../../discord/invites";
import { collectInvites } from "../../roblox/social";
import { resolveRevenue, storeRevenue } from "../../revenue";
import { scoreLead } from "../../scoring/engine";
import { upsertLeadScore } from "../../db/leads";
import { loadContext, refreshCreator, enrichGame } from "../enrich";
import { finishRun, startRun } from "../runs";
import { logger } from "../../util/logger";
import { inviteUrl } from "../../util/ids";
import type { DiscordLinkSource, GameRow } from "../../types";

const log = logger("job.maintenance");

const DISCORD_REFRESH_LIMIT = 120;
const REVENUE_REFRESH_LIMIT = 150;
const CREATOR_REFRESH_LIMIT = 120;

interface InviteRow {
  code: string;
  server_id: string | null;
  last_checked_at: string | null;
}

/** Revalidate invite validity + member/online counts (6 h cadence). */
export async function jobRefreshDiscord(): Promise<Record<string, unknown>> {
  const runId = await startRun("refresh_discord");
  try {
    const invites = (await unwrap(
      await db()
        .from("discord_invites")
        .select("code, server_id, last_checked_at")
        .order("last_checked_at", { ascending: true, nullsFirst: true })
        .limit(DISCORD_REFRESH_LIMIT),
      "jobRefreshDiscord",
    )) as InviteRow[];

    let valid = 0;
    let expired = 0;
    for (const inv of invites) {
      try {
        const info = await validateInvite(inv.code, "game_description");
        await db()
          .from("discord_invites")
          .update({
            server_id: info.serverId ?? inv.server_id,
            is_valid: info.isValid,
            expired: info.expired,
            approximate_member_count: info.memberCount,
            approximate_online_count: info.onlineCount,
            last_checked_at: new Date().toISOString(),
            check_error: info.isValid ? null : info.expired ? "expired or unknown invite" : "check inconclusive",
          })
          .eq("code", inv.code);
        if (info.serverId) {
          await db()
            .from("discord_servers")
            .update({
              name: info.serverName,
              icon_url: info.serverIcon,
              member_count: info.memberCount,
              online_count: info.onlineCount,
              is_valid: info.isValid,
              last_checked_at: new Date().toISOString(),
            })
            .eq("server_id", info.serverId);
        }
        if (info.isValid) valid++;
        else if (info.expired) expired++;
      } catch (err) {
        log.warn("invite revalidation failed", { code: inv.code, error: String(err) });
      }
    }

    // Second pass: in-range games with no discovered invite get another
    // discovery attempt (descriptions may have been updated).
    const noInvite = (await unwrap(
      await db()
        .from("games")
        .select("*")
        .eq("is_active", true)
        .eq("in_ccu_range", true)
        .is("enriched_at", null)
        .limit(40),
      "jobRefreshDiscord.noInvite",
    )) as GameRow[];

    let discovered = 0;
    for (const g of noInvite) {
      const found = await collectInvites({
        universeId: g.universe_id,
        gameDescription: g.description,
        creatorId: g.creator_id,
        creatorType: g.creator_type,
      });
      if (found.length) {
        discovered++;
        await enrichGame(g.universe_id); // persists links + counts
      }
    }

    const stats = { revalidated: invites.length, valid, expired, rediscovered: discovered };
    await finishRun(runId, "ok", stats);
    log.info("discord refresh complete", stats);
    return stats;
  } catch (err) {
    await finishRun(runId, "error", {}, String(err));
    throw err;
  }
}

/** Re-run revenue providers for active games (24 h cadence). */
export async function jobRefreshRevenue(): Promise<Record<string, unknown>> {
  const runId = await startRun("refresh_revenue");
  try {
    const inRange = (await unwrap(
      await db()
        .from("games")
        .select("universe_id, avg_ccu_24h, current_ccu")
        .eq("is_active", true)
        .eq("in_ccu_range", true)
        .limit(REVENUE_REFRESH_LIMIT),
      "jobRefreshRevenue",
    )) as Array<{ universe_id: number; avg_ccu_24h: number | null; current_ccu: number }>;

    // Also re-price games that already qualified: they may have left the
    // range band but remain leads. (`qualified` lives in lead_status, not
    // games — querying games.qualified fails PostgREST validation.)
    const qualifiedIds = (await unwrap(
      await db().from("lead_status").select("universe_id").eq("qualified", true),
      "jobRefreshRevenue.qualified",
    )) as Array<{ universe_id: number }>;
    const have = new Set(inRange.map((r) => r.universe_id));
    const extraIds = qualifiedIds
      .map((q) => q.universe_id)
      .filter((id) => !have.has(id))
      .slice(0, 50);
    let games = inRange;
    if (extraIds.length) {
      const extra = (await unwrap(
        await db()
          .from("games")
          .select("universe_id, avg_ccu_24h, current_ccu")
          .eq("is_active", true)
          .in("universe_id", extraIds),
        "jobRefreshRevenue.extra",
      )) as Array<{ universe_id: number; avg_ccu_24h: number | null; current_ccu: number }>;
      games = [...inRange, ...extra].slice(0, REVENUE_REFRESH_LIMIT);
    }

    let updated = 0;
    for (const g of games) {
      try {
        const bundle = await resolveRevenue({
          universeId: g.universe_id,
          avgCcu24h: g.avg_ccu_24h,
          currentCcu: g.current_ccu,
        });
        if (bundle.all.length) {
          await storeRevenue(g.universe_id, bundle.all);
          updated++;
        }
        const ctx = await loadContext(g.universe_id);
        if (ctx) {
          const score = scoreLead(ctx);
          await upsertLeadScore(g.universe_id, score);
        }
      } catch (err) {
        log.warn("revenue refresh failed", { universeId: g.universe_id, error: String(err) });
      }
    }

    const stats = { considered: games.length, updated };
    await finishRun(runId, "ok", stats);
    log.info("revenue refresh complete", stats);
    return stats;
  } catch (err) {
    await finishRun(runId, "error", {}, String(err));
    throw err;
  }
}

/** Refresh creator records (names, member counts, icons) (24 h cadence). */
export async function jobRefreshCreator(): Promise<Record<string, unknown>> {
  const runId = await startRun("refresh_creator");
  try {
    const games = (await unwrap(
      await db()
        .from("games")
        .select("creator_id, creator_type")
        .eq("is_active", true)
        .eq("in_ccu_range", true)
        .limit(400),
      "jobRefreshCreator",
    )) as Array<{ creator_id: number; creator_type: string }>;

    const seen = new Set<string>();
    let refreshed = 0;
    for (const g of games) {
      const key = `${g.creator_id}:${g.creator_type}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (seen.size > CREATOR_REFRESH_LIMIT) break;
      try {
        await refreshCreator(g.creator_id, g.creator_type as "User" | "Group" | "Team");
        refreshed++;
      } catch (err) {
        log.warn("creator refresh failed", { key, error: String(err) });
      }
    }

    const stats = { creators: seen.size, refreshed };
    await finishRun(runId, "ok", stats);
    return stats;
  } catch (err) {
    await finishRun(runId, "error", {}, String(err));
    throw err;
  }
}

/** Retention prune (SQL function from migration 00004). */
export async function jobPruneSnapshots(): Promise<Record<string, unknown>> {
  const { error } = await db().rpc("scanner_prune");
  if (error) throw new Error(`scanner_prune: ${error.message}`);
  log.info("prune complete");
  return { pruned: true };
}

export { inviteUrl };
