/** Daily summary job — posts the 24h rollup to each active guild. */

import { db, unwrap } from "../../db/client";
import { buildSummaryEmbed, buildLogEmbed } from "../../discord/embeds";
import { sendChannelMessage } from "../../discord/rest";
import { activeGuilds } from "../../db/settings";
import { finishRun, startRun } from "../runs";
import { logger } from "../../util/logger";

const log = logger("job.summary");

interface StatsRow {
  games_discovered: number;
  qualified_leads: number;
  discord_discovered: number;
  discord_enriched: number;
  revenue_covered: number;
  failed_requests_24h: number;
  pending_jobs: number;
}

export async function jobDailySummary(): Promise<Record<string, unknown>> {
  const runId = await startRun("daily_summary");
  try {
    const stats = (await unwrap(await db().rpc("scanner_status_stats"), "dailySummary.stats")) as StatsRow;

    const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

    const [discoveredToday, qualifiedToday, hotToday, discordToday, contactedToday, avgScore] =
      await Promise.all([
        db().from("games").select("universe_id", { count: "exact", head: true }).gte("first_seen_at", dayAgo),
        db().from("lead_status").select("universe_id", { count: "exact", head: true }).gte("qualified_at", dayAgo),
        db()
          .from("lead_scores")
          .select("universe_id", { count: "exact", head: true })
          .gte("score", 80)
          .gte("scored_at", dayAgo),
        db().from("game_discord_links").select("id", { count: "exact", head: true }).gte("first_seen_at", dayAgo),
        db()
          .from("contact_history")
          .select("id", { count: "exact", head: true })
          .eq("action", "contacted")
          .gte("created_at", dayAgo),
        db()
          .from("lead_scores")
          .select("score")
          .gte("scored_at", dayAgo)
          .limit(500),
      ]);

    const scores = ((avgScore.data ?? []) as Array<{ score: number }>).map((r) => r.score);
    const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;

    const top5Rows = (await unwrap(
      await db()
        .from("lead_scores")
        .select("universe_id, score, games(name)")
        .gte("scored_at", dayAgo)
        .order("score", { ascending: false })
        .limit(5),
      "dailySummary.top5",
    )) as unknown as Array<{ universe_id: number; score: number; games: { name: string } | null }>;

    const health =
      (stats.failed_requests_24h ?? 0) === 0
        ? "🟢 Healthy — no failed requests"
        : `🟡 ${(stats.failed_requests_24h ?? 0)} failed request(s) in 24h`;

    const summary = buildSummaryEmbed({
      scanned: stats.games_discovered ?? 0,
      newlyDiscovered: discoveredToday.count ?? 0,
      qualified: qualifiedToday.count ?? 0,
      hot: hotToday.count ?? 0,
      discordsDiscovered: discordToday.count ?? 0,
      avgScore: avg,
      contactedToday: contactedToday.count ?? 0,
      top5: top5Rows.map((t) => ({ name: t.games?.name ?? "Unknown", score: t.score, universeId: t.universe_id })),
      health,
    });

    const guilds = await activeGuilds();
    let posted = 0;
    for (const g of guilds) {
      if (!g.daily_summary_enabled) continue;
      const channelId = g.summary_channel_id ?? g.scanner_logs_channel_id ?? g.all_leads_channel_id;
      if (!channelId) continue;
      try {
        await sendChannelMessage(channelId, { embeds: [summary.toJSON()] });
        posted++;
      } catch (err) {
        log.error("failed to post daily summary", { guild: g.guild_id, error: String(err) });
        // fall back to scanner-logs channel if a different one failed
        if (g.scanner_logs_channel_id && g.scanner_logs_channel_id !== channelId) {
          try {
            await sendChannelMessage(g.scanner_logs_channel_id, {
              embeds: [buildLogEmbed("error", "daily_summary", String(err)).toJSON()],
            });
          } catch {
            /* give up quietly */
          }
        }
      }
    }

    const result = { guilds: guilds.length, posted };
    await finishRun(runId, "ok", result);
    log.info("daily summary complete", result);
    return result;
  } catch (err) {
    await finishRun(runId, "error", {}, String(err));
    throw err;
  }
}
