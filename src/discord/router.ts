/**
 * Channel routing: decide which configured channels a qualifying lead
 * belongs to and prevent duplicate posts per channel.
 *
 *   #all-leads        every qualified lead
 *   #hot-leads        score ≥ hot_score_threshold (default 80)
 *   #tiny-discords    Discord ratio < tiny_ratio_threshold (default 1x)
 *   #high-revenue     estimated monthly revenue ≥ high_revenue_threshold ($10k)
 *   #trending-games   7d growth > trending_growth_threshold (default 25%)
 *   #saved-leads      mirrors of leads users pressed Save on
 *   #contacted        leads marked contacted
 *   #scanner-logs     scanner health events / daily summary fallback
 *
 * All thresholds live in guild_settings and are configurable.
 */

import type { ChannelKey, GuildSettingsRow, LeadContext, ScoreResult } from "../types";
import { alreadyPosted } from "../db/leads";

export interface RouteDecision {
  channelKey: ChannelKey;
  channelId: string;
  reason: string;
}

export function decideRoutes(
  settings: GuildSettingsRow,
  ctx: LeadContext,
  score: ScoreResult,
): RouteDecision[] {
  const routes: RouteDecision[] = [];
  const push = (key: ChannelKey, channelId: string | null | undefined, reason: string, cond: boolean) => {
    if (cond && channelId) routes.push({ channelKey: key, channelId, reason });
  };

  const monthly = ctx.revenue?.monthlyPoint ?? 0;
  const ratio =
    ctx.discord && ctx.discord.memberCount !== null && ctx.game.avg_ccu_24h
      ? ctx.discord.memberCount / ctx.game.avg_ccu_24h
      : null;

  push("all_leads", settings.all_leads_channel_id, "qualified", true);
  push(
    "hot_leads",
    settings.hot_leads_channel_id,
    `score ${score.score} ≥ ${settings.hot_score_threshold}`,
    score.score >= settings.hot_score_threshold,
  );
  push(
    "tiny_discords",
    settings.tiny_discords_channel_id,
    ratio !== null && ratio < settings.tiny_ratio_threshold
      ? `ratio ${ratio.toFixed(2)}x < ${settings.tiny_ratio_threshold}x`
      : "",
    ratio !== null && ratio < settings.tiny_ratio_threshold,
  );
  push(
    "high_revenue",
    settings.high_revenue_channel_id,
    `revenue $${Math.round(monthly).toLocaleString("en-US")} ≥ $${settings.high_revenue_threshold}`,
    monthly >= settings.high_revenue_threshold,
  );
  push(
    "trending_games",
    settings.trending_games_channel_id,
    `growth ${ctx.game.growth_7d?.toFixed(1)}% > ${settings.trending_growth_threshold}%`,
    ctx.game.growth_7d !== null && ctx.game.growth_7d > settings.trending_growth_threshold,
  );

  return routes;
}

/** Filter out (channel, universe) pairs already posted. */
export async function dedupeRoutes(
  guildId: string,
  routes: RouteDecision[],
  universeId: number,
): Promise<RouteDecision[]> {
  const out: RouteDecision[] = [];
  for (const r of routes) {
    if (await alreadyPosted(guildId, r.channelKey, universeId)) continue;
    out.push(r);
  }
  return out;
}

/** Global qualification gate using guild settings. */
export function qualifies(settings: GuildSettingsRow, ctx: LeadContext, score: ScoreResult): { ok: boolean; reason: string } {
  const g = ctx.game;
  if (g.current_ccu < settings.min_ccu) return { ok: false, reason: `CCU ${g.current_ccu} < min ${settings.min_ccu}` };
  if (g.current_ccu > settings.max_ccu) return { ok: false, reason: `CCU ${g.current_ccu} > max ${settings.max_ccu}` };
  if (score.score < settings.min_score) return { ok: false, reason: `score ${score.score} < min ${settings.min_score}` };
  const monthly = ctx.revenue?.monthlyPoint ?? 0;
  if (monthly < settings.min_revenue_monthly) {
    return { ok: false, reason: `revenue $${Math.round(monthly)} < min $${settings.min_revenue_monthly}` };
  }
  if (settings.require_discord && (!ctx.discord || !ctx.discord.isValid || ctx.discord.expired)) {
    return { ok: false, reason: "Discord required but no valid invite" };
  }
  if (
    settings.max_discord_ratio !== null &&
    settings.max_discord_ratio > 0 &&
    ctx.discord &&
    ctx.discord.memberCount !== null &&
    g.avg_ccu_24h &&
    ctx.discord.memberCount / g.avg_ccu_24h > settings.max_discord_ratio
  ) {
    return { ok: false, reason: "Discord ratio above configured maximum" };
  }
  return { ok: true, reason: "qualified" };
}
