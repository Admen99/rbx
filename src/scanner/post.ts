/**
 * Lead posting flow: evaluate a game against every active guild's
 * settings, build the reference embed, route to matching channels and
 * persist message ids. Duplicate-safe per (guild, channel, game).
 */

import { buildLeadEmbed } from "../discord/embeds";
import { leadActionRows } from "../discord/components";
import { decideRoutes, dedupeRoutes, qualifies } from "../discord/router";
import { sendChannelMessage } from "../discord/rest";
import { activeGuilds } from "../db/settings";
import { isContacted, isIgnored, recordPosted, touchQualified, upsertLeadScore } from "../db/leads";
import { creatorContacted } from "../db/leads";
import { loadContext, enrichGame } from "./enrich";
import { scoreLead } from "../scoring/engine";
import { logger } from "../util/logger";
import { enqueue } from "../db/jobs";
import type { LeadContext, ScoreResult } from "../types";

const log = logger("post");

interface GuildSkip {
  guildId: string;
  reason: string;
}

export interface PostOutcome {
  posted: Array<{ guildId: string; channelKey: string; messageId: string }>;
  skipped: GuildSkip[];
  notQualified: string | null;
}

/**
 * Attempt to post one game as a lead to all configured guilds.
 * @param enrichFirst run the full enrichment pipeline before posting
 */
export async function tryPostLead(
  universeId: number,
  opts: { enrichFirst?: boolean; retry?: number } = {},
): Promise<PostOutcome> {
  const outcome: PostOutcome = { posted: [], skipped: [], notQualified: null };

  let ctx: LeadContext | null = null;
  let score: ScoreResult | null = null;

  if (opts.enrichFirst) {
    const enriched = await enrichGame(universeId);
    if (enriched) {
      ctx = enriched.ctx;
      score = enriched.score;
    }
  } else {
    ctx = await loadContext(universeId);
    if (ctx) {
      score = scoreLead(ctx);
      await upsertLeadScore(universeId, score);
    }
  }
  if (!ctx || !score) {
    outcome.notQualified = "game not found";
    return outcome;
  }

  const guilds = await activeGuilds();
  let anyQualified = false;
  let attempted = 0;
  let failed = 0;

  for (const settings of guilds) {
    if (!settings.scanner_enabled) {
      outcome.skipped.push({ guildId: settings.guild_id, reason: "scanner paused" });
      continue;
    }
    if (!settings.all_leads_channel_id && !settings.hot_leads_channel_id && !settings.tiny_discords_channel_id &&
        !settings.high_revenue_channel_id && !settings.trending_games_channel_id) {
      outcome.skipped.push({ guildId: settings.guild_id, reason: "no channels configured" });
      continue;
    }
    if (settings.exclude_contacted && (await isContacted(universeId))) {
      outcome.skipped.push({ guildId: settings.guild_id, reason: "already contacted" });
      continue;
    }
    if (settings.exclude_contacted_creators && (await creatorContacted(ctx.game.creator_id, ctx.game.creator_type))) {
      outcome.skipped.push({ guildId: settings.guild_id, reason: "creator previously contacted" });
      continue;
    }
    if (await isIgnored(universeId, settings.guild_id)) {
      outcome.skipped.push({ guildId: settings.guild_id, reason: "ignored in this server" });
      continue;
    }

    const gate = qualifies(settings, ctx, score);
    if (!gate.ok) {
      outcome.notQualified = gate.reason;
      continue;
    }
    anyQualified = true;

    const routes = await dedupeRoutes(settings.guild_id, decideRoutes(settings, ctx, score), universeId);
    for (const route of routes) {
      attempted++;
      try {
        const embed = buildLeadEmbed(ctx, score, { footerLabel: "Newly Discovered" }).toJSON();
        const rows = leadActionRows(ctx, { contacted: false, saved: false, ignored: false }).map((r) => r.toJSON());
        const msg = await sendChannelMessage(route.channelId, { embeds: [embed], components: rows });
        await recordPosted(settings.guild_id, route.channelKey, universeId, route.channelId, msg.id);
        outcome.posted.push({ guildId: settings.guild_id, channelKey: route.channelKey, messageId: msg.id });
        log.info("lead posted", { universeId, guild: settings.guild_id, channel: route.channelKey, reason: route.reason });
      } catch (err) {
        failed++;
        log.error("failed to post lead", {
          universeId,
          guild: settings.guild_id,
          channel: route.channelKey,
          error: String(err),
        });
      }
    }
  }

  if (anyQualified || outcome.posted.length) {
    await touchQualified(universeId, true);
  }

  // Retry only when a send was actually attempted and failed (channels
  // already posted to, or no channels configured, are not failures) —
  // bounded (12 tries ≈ 1 h) and deduped per game.
  if (failed > 0 && attempted > 0 && anyQualified) {
    const retry = opts.retry ?? 0;
    if (retry < 12) {
      await enqueue(
        "post_lead",
        { universeId, retry: retry + 1 },
        { runAfter: new Date(Date.now() + 5 * 60_000), priority: 60, dedupeKey: `post:${universeId}` },
      );
    } else {
      log.warn("post retry budget exhausted", { universeId });
    }
  }

  return outcome;
}
