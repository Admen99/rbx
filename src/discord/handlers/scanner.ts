/** /scanner start|stop|status|run|stats */

import type { APIInteraction, APIInteractionResponse } from "discord.js";
import { requireStaff, ok, okEmbed, guildIdOf, getSettings, updateSettings } from "./common";
import type { HandlerOutcome } from "./types";
import { buildStatusEmbed } from "../embeds";
import { db, unwrap, countOf } from "../../db/client";
import { enqueue } from "../../db/jobs";
import { nextScanSeconds, schedulerTick } from "../../scanner/scheduler";

interface StatusStats {
  games_discovered: number;
  games_monitored: number;
  qualified_leads: number;
  new_leads_today: number;
  discord_discovered: number;
  discord_enriched: number;
  revenue_covered: number;
  pending_jobs: number;
  failed_requests_24h: number;
  last_discover_at: string | null;
}

function subcommand(interaction: APIInteraction): { name: string; options: Array<{ name: string; value?: unknown }> } {
  const data = interaction.data as { options?: Array<{ name: string; options?: Array<{ name: string; value?: unknown }> }> };
  const sub = data.options?.[0];
  return { name: sub?.name ?? "status", options: sub?.options ?? [] };
}

export async function handleScanner(interaction: APIInteraction): Promise<HandlerOutcome> {
  const staff = await requireStaff(interaction);
  if (!staff.ok) return ok(`⛔ ${staff.error}`);
  const sub = subcommand(interaction);
  const guild = guildIdOf(interaction)!;

  switch (sub.name) {
    case "start": {
      await updateSettings(guild, { scanner_enabled: true });
      return ok("🟢 Scanner enabled for this server. New qualifying leads will be posted automatically.");
    }
    case "stop": {
      await updateSettings(guild, { scanner_enabled: false });
      return ok("⏸️ Scanner paused for this server. Existing data and messages remain untouched.");
    }
    case "run": {
      await schedulerTick().catch(() => undefined);
      const id = await enqueue("discover", {}, { priority: 10 });
      return ok(`🔬 Manual discovery pass queued (job #${id}). It will run within seconds and post qualifying leads.`);
    }
    case "status": {
      const stats = (await unwrap(await db().rpc("scanner_status_stats"), "status")) as StatusStats;
      const guildSettings = await getSettings(guild);
      const hot = await countOf(
        db()
          .from("lead_scores")
          .select("score", { count: "exact", head: true })
          .gte("score", guildSettings.hot_score_threshold),
        "status.hot",
      );
      const next = await nextScanSeconds().catch(() => null);
      const embed = buildStatusEmbed({
        gamesDiscovered: stats.games_discovered ?? 0,
        gamesMonitored: stats.games_monitored ?? 0,
        qualifiedLeads: stats.qualified_leads ?? 0,
        newLeadsToday: stats.new_leads_today ?? 0,
        hotLeads: hot ?? 0,
        discordRate:
          stats.discord_enriched > 0 ? (stats.discord_discovered ?? 0) / stats.discord_enriched : null,
        revenueCoverage:
          stats.games_monitored > 0 ? (stats.revenue_covered ?? 0) / stats.games_monitored : null,
        lastScanAt: stats.last_discover_at ?? null,
        nextScanInSeconds: next,
        failedRequests24h: stats.failed_requests_24h ?? 0,
        pendingJobs: stats.pending_jobs ?? 0,
      });
      return okEmbed(embed.toJSON(), { ephemeral: false });
    }
    case "stats": {
      const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
      const [qualified, posted, contacted, saved, ignored, avgRows] = await Promise.all([
        countOf(db().from("lead_status").select("universe_id", { count: "exact", head: true }).eq("qualified", true), "q"),
        countOf(db().from("posted_messages").select("id", { count: "exact", head: true }).gte("posted_at", dayAgo), "p"),
        countOf(db().from("lead_status").select("universe_id", { count: "exact", head: true }).eq("status", "contacted"), "c"),
        countOf(db().from("saved_leads").select("universe_id", { count: "exact", head: true }).eq("guild_id", guild), "s"),
        countOf(db().from("ignored_leads").select("universe_id", { count: "exact", head: true }).eq("guild_id", guild), "i"),
        db().from("lead_scores").select("score").limit(1000),
      ]);
      const scores = ((avgRows.data ?? []) as Array<{ score: number }>).map((r) => r.score);
      const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
      return ok(
        [
          "**📈 RoLeads stats**",
          `Qualified leads: **${qualified}**`,
          `Posted (24h): **${posted}**`,
          `Contacted: **${contacted}**`,
          `Saved here: **${saved}**`,
          `Ignored here: **${ignored}**`,
          `Average score: **${avg.toFixed(1)}/100**`,
        ].join("\n"),
      );
    }
    default:
      return ok("Unknown subcommand. Use `/scanner start|stop|status|run|stats`.");
  }
}

export type { APIInteractionResponse };
