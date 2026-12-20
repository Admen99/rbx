/**
 * Enrichment pipeline: turns a raw game row into a full LeadContext
 * (creator intelligence + Discord discovery + revenue + warnings) and
 * recomputes its lead score. Used by scanner jobs, /game lookup and
 * the Refresh button — one code path, no duplication.
 */

import { db, unwrap } from "../db/client";
import {
  fetchCreatorGames,
  fetchGameIcon,
  fetchGroup,
  fetchGroupIcon,
  fetchUser,
  fetchUserAvatar,
  fetchVotes,
} from "../roblox/api";
import { collectInvites } from "../roblox/social";
import { validateInvites, attachInviteCounts } from "../discord/invites";
import { resolveRevenue, storeRevenue } from "../revenue";
import { scoreLead } from "../scoring/engine";
import { upsertLeadScore, creatorContacted, gamesSharingInvite } from "../db/leads";
import { getSettings, unionRangeBounds } from "../db/settings";
import { enqueue } from "../db/jobs";
import { likePct, recordSnapshot, setRange, markEnriched } from "../db/games";
import { logger } from "../util/logger";
import { inviteUrl } from "../util/ids";
import type {
  CreatorRow,
  CreatorType,
  DiscordLinkSource,
  GameRow,
  LeadContext,
  ScoreResult,
} from "../types";

const log = logger("enrich");

export interface EnrichResult {
  ctx: LeadContext;
  score: ScoreResult;
}

async function upsertCreator(
  creatorId: number,
  creatorType: CreatorType,
  data: Partial<CreatorRow>,
): Promise<void> {
  await unwrap(
    await db().from("creators").upsert(
      {
        creator_id: creatorId,
        creator_type: creatorType,
        ...data,
        last_refreshed_at: new Date().toISOString(),
      },
      { onConflict: "creator_id,creator_type" },
    ),
    "upsertCreator",
  );
}

async function getCreator(creatorId: number, creatorType: CreatorType): Promise<CreatorRow | null> {
  const row = await unwrap(
    await db()
      .from("creators")
      .select("*")
      .eq("creator_id", creatorId)
      .eq("creator_type", creatorType)
      .maybeSingle(),
    "getCreator",
  );
  return (row as CreatorRow | null) ?? null;
}

/** Refresh creator record from Roblox (name, description, members, icon). */
export async function refreshCreator(creatorId: number, creatorType: CreatorType): Promise<CreatorRow | null> {
  if (creatorType === "Group") {
    const group = await fetchGroup(creatorId);
    const icon = await fetchGroupIcon(creatorId);
    if (!group) return getCreator(creatorId, creatorType);
    const data: Partial<CreatorRow> = {
      name: group.name,
      description: group.description ?? null,
      member_count: group.memberCount ?? null,
      icon_url: icon,
      url: `https://www.roblox.com/groups/${creatorId}/`,
    };
    await upsertCreator(creatorId, creatorType, data);
    return getCreator(creatorId, creatorType);
  }
  const user = await fetchUser(creatorId);
  const avatar = await fetchUserAvatar(creatorId);
  if (!user) return getCreator(creatorId, creatorType);
  await upsertCreator(creatorId, creatorType, {
    name: user.name,
    description: null,
    member_count: null,
    icon_url: avatar,
    url: `https://www.roblox.com/users/${creatorId}/profile`,
  });
  return getCreator(creatorId, creatorType);
}

interface StoredInviteRow {
  code: string;
  server_id: string | null;
  is_valid: boolean | null;
  approximate_member_count: number | null;
  approximate_online_count: number | null;
  expired: boolean;
}

async function storeInvite(
  info: { code: string; url: string; serverId: string | null; serverName: string | null; serverIcon: string | null; memberCount: number | null; onlineCount: number | null; isValid: boolean; expired: boolean },
  source: DiscordLinkSource,
): Promise<void> {
  const client = db();
  if (info.serverId) {
    await unwrap(
      await client.from("discord_servers").upsert(
        {
          server_id: info.serverId,
          name: info.serverName,
          icon_url: info.serverIcon,
          member_count: info.memberCount,
          online_count: info.onlineCount,
          is_valid: info.isValid,
          last_checked_at: new Date().toISOString(),
        },
        { onConflict: "server_id" },
      ),
      "storeInvite.server",
    );
  }
  await unwrap(
    await client.from("discord_invites").upsert(
      {
        code: info.code,
        server_id: info.serverId,
        url: info.url,
        is_valid: info.isValid,
        expired: info.expired,
        approximate_member_count: info.memberCount,
        approximate_online_count: info.onlineCount,
        last_source: source,
        last_checked_at: new Date().toISOString(),
      },
      { onConflict: "code" },
    ),
    "storeInvite.invite",
  );
}

/** Persist the game↔invite association properly (separate from storeInvite). */
async function linkInvite(universeId: number, code: string, source: DiscordLinkSource): Promise<void> {
  await unwrap(
    await db().from("game_discord_links").upsert(
      { universe_id: universeId, invite_code: code, source },
      { onConflict: "universe_id,invite_code,source" },
    ),
    "linkInvite",
  );
}

async function refreshDiscordForGame(game: GameRow, creator: CreatorRow | null): Promise<LeadContext["discord"]> {
  const found = await collectInvites({
    universeId: game.universe_id,
    gameDescription: game.description,
    creatorId: game.creator_id,
    creatorType: game.creator_type,
    groupDescription: creator?.description ?? null,
  });

  if (!found.length) return null;

  // Validate in source order (fast — no count fetches yet); keep the
  // first valid invite, else first found. Counts are fetched only for
  // the chosen one so enrichment stays quick.
  const validated = await validateInvites(found.slice(0, 4), { withCounts: false });

  const best =
    validated.find((v) => v.isValid) ??
    validated.find((v) => !v.expired) ??
    validated[0];
  if (!best) return null;
  // Counts (page + widget) for the chosen invite only — BEFORE storing,
  // so discord_invites/discord_servers persist member + online numbers.
  if (!best.expired) await attachInviteCounts(best);

  for (let i = 0; i < Math.min(found.length, 4); i++) {
    await storeInvite(validated[i], found[i].source);
    await linkInvite(game.universe_id, found[i].code, found[i].source);
  }

  const sharedGames = await gamesSharingInvite(best.code, game.universe_id);
  const serverId = best.serverId ?? `pending:${best.code}`;

  // keep discord_servers.linked_games current
  if (best.serverId) {
    const links = await unwrap(
      await db().from("game_discord_links").select("universe_id").eq("invite_code", best.code),
      "refreshDiscord.links",
    );
    const distinct = new Set((links as Array<{ universe_id: number }>).map((l) => l.universe_id));
    await db()
      .from("discord_servers")
      .update({ linked_games: distinct.size, is_shared: distinct.size > 1 })
      .eq("server_id", best.serverId);
  }

  return {
    serverId,
    serverName: best.serverName,
    serverIcon: best.serverIcon,
    memberCount: best.memberCount,
    onlineCount: best.onlineCount,
    inviteCode: best.code,
    inviteUrl: inviteUrl(best.code),
    isValid: best.isValid,
    source: best.source,
    sharedGames,
  };
}

async function buildWarnings(
  game: GameRow,
  creator: CreatorRow | null,
  discord: LeadContext["discord"],
  otherGamesCount: number,
): Promise<string[]> {
  const warnings: string[] = [];
  if (await creatorContacted(game.creator_id, game.creator_type)) {
    warnings.push("Previously contacted creator.");
  }
  if (otherGamesCount > 0) {
    warnings.push(`Creator owns ${otherGamesCount} other discovered game${otherGamesCount === 1 ? "" : "s"}.`);
  }
  if (discord && discord.sharedGames > 0) {
    warnings.push(`Shared Discord server across ${discord.sharedGames + 1} games.`);
  }
  void creator;
  return warnings;
}

/**
 * Assemble a LeadContext purely from the database (no network).
 * Used for rescoring after stat refreshes and for rendering embeds.
 */
export async function loadContext(universeId: number): Promise<LeadContext | null> {
  const client = db();
  const game = (await unwrap(
    await client.from("games").select("*").eq("universe_id", universeId).maybeSingle(),
    "loadContext.game",
  )) as GameRow | null;
  if (!game) return null;

  const creator = (await unwrap(
    await client
      .from("creators")
      .select("*")
      .eq("creator_id", game.creator_id)
      .eq("creator_type", game.creator_type)
      .maybeSingle(),
    "loadContext.creator",
  )) as CreatorRow | null;

  // best invite for this game
  const links = (await unwrap(
    await client
      .from("game_discord_links")
      .select("invite_code, source, discord_invites!inner(code, server_id, is_valid, expired, approximate_member_count, approximate_online_count, url)")
      .eq("universe_id", universeId),
    "loadContext.links",
  )) as unknown as Array<{
    invite_code: string;
    source: DiscordLinkSource;
    discord_invites: {
      code: string;
      server_id: string | null;
      is_valid: boolean | null;
      expired: boolean;
      approximate_member_count: number | null;
      approximate_online_count: number | null;
      url: string;
    };
  }>;

  let discord: LeadContext["discord"] = null;
  if (links.length) {
    const rows = links.map((l) => l.discord_invites);
    const pick =
      rows.find((r) => r.is_valid) ?? rows.find((r) => !r.expired) ?? rows[0];
    const source = links.find((l) => l.invite_code === pick.code)?.source ?? "game_description";
    let server: { name: string | null; icon_url: string | null; linked_games: number } | null = null;
    let sharedGames = 0;
    if (pick.server_id) {
      const s = (await unwrap(
        await client
          .from("discord_servers")
          .select("name, icon_url, linked_games")
          .eq("server_id", pick.server_id)
          .maybeSingle(),
        "loadContext.server",
      )) as { name: string | null; icon_url: string | null; linked_games: number } | null;
      server = s;
      sharedGames = Math.max(0, (s?.linked_games ?? 1) - 1);
    }
    discord = {
      serverId: pick.server_id ?? `invite:${pick.code}`,
      serverName: server?.name ?? null,
      serverIcon: server?.icon_url ?? null,
      memberCount: pick.approximate_member_count,
      onlineCount: pick.approximate_online_count,
      inviteCode: pick.code,
      inviteUrl: pick.url || inviteUrl(pick.code),
      isValid: !!pick.is_valid,
      source,
      sharedGames,
    };
    if (pick.expired) discord.isValid = false;
  }

  const { getStoredRevenue } = await import("../revenue");
  const revenue = await getStoredRevenue(universeId);

  const warnings = await buildWarnings(game, creator, discord, creator?.other_discovered_games ?? 0);
  return { game, creator, discord, revenue, warnings };
}

/**
 * Full enrichment for one game. Idempotent and safe to re-run
 * (used by enrich, refresh and lookup flows).
 */
export async function enrichGame(universeId: number): Promise<EnrichResult | null> {
  const game = await unwrap(
    await db().from("games").select("*").eq("universe_id", universeId).maybeSingle(),
    "enrichGame.game",
  );
  if (!game) return null;
  const g = game as GameRow;

  // ── votes + icon (best effort) ──
  if (g.like_pct === null || g.up_votes === null) {
    const votes = await fetchVotes(universeId);
    if (votes) {
      const lp = likePct(votes.up, votes.down);
      await db()
        .from("games")
        .update({ up_votes: votes.up, down_votes: votes.down, like_pct: lp })
        .eq("universe_id", universeId);
      g.up_votes = votes.up;
      g.down_votes = votes.down;
      g.like_pct = lp;
    }
  }
  if (!g.icon_url) {
    const icon = await fetchGameIcon(universeId);
    if (icon) {
      await db().from("games").update({ icon_url: icon }).eq("universe_id", universeId);
      g.icon_url = icon;
    }
  }

  // ── creator intelligence ──
  const creator = await refreshCreator(g.creator_id, g.creator_type as CreatorType);
  let otherGamesCount = 0;
  try {
    const owned = await fetchCreatorGames(g.creator_id, g.creator_type as CreatorType);
    otherGamesCount = owned.filter((o) => o.id !== universeId).length;
    if (creator) {
      await upsertCreator(g.creator_id, g.creator_type as CreatorType, {
        other_discovered_games: otherGamesCount,
      });
    }
  } catch {
    /* creator games endpoint may be empty for users — not fatal */
  }

  // ── Discord discovery ──
  const discord = await refreshDiscordForGame(g, creator);

  // ── revenue (+ optional external CCU series) ──
  const guildDefaults = await getSettings("global").catch(() => null);
  const bundle = await resolveRevenue({
    universeId,
    avgCcu24h: g.avg_ccu_24h,
    currentCcu: g.current_ccu,
    rates: guildDefaults
      ? {
          point: guildDefaults.revenue_per_player_hour,
          low: guildDefaults.revenue_per_player_hour_low,
          high: guildDefaults.revenue_per_player_hour_high,
        }
      : undefined,
  });
  await storeRevenue(universeId, bundle.all);
  if (bundle.avgCcu24h && !g.avg_ccu_24h) {
    await db().from("games").update({ avg_ccu_24h: bundle.avgCcu24h }).eq("universe_id", universeId);
    g.avg_ccu_24h = bundle.avgCcu24h;
  }
  if (bundle.peakCcu24h && !g.peak_ccu_24h) {
    await db().from("games").update({ peak_ccu_24h: bundle.peakCcu24h }).eq("universe_id", universeId);
    g.peak_ccu_24h = bundle.peakCcu24h;
  }

  // ── snapshot for history/growth ──
  await recordSnapshot(universeId, {
    ccu: g.current_ccu,
    visits: g.total_visits,
    favorites: g.favorites,
    upVotes: g.up_votes,
    downVotes: g.down_votes,
    revenue: bundle.estimate
      ? {
          low: bundle.estimate.monthlyLow,
          point: bundle.estimate.monthlyPoint,
          high: bundle.estimate.monthlyHigh,
          provider: bundle.estimate.provider,
        }
      : null,
  });

  const warnings = await buildWarnings(g, creator, discord, otherGamesCount);

  const ctx: LeadContext = {
    game: g,
    creator,
    discord,
    revenue: bundle.estimate,
    warnings,
  };

  const score = scoreLead(ctx);
  await upsertLeadScore(universeId, score);
  await markEnriched(universeId);

  // ── immediate range gate ──
  // refresh.ts only enqueues posts on enter-range *transitions*, which for a
  // brand-new game would mean waiting up to 3 h for refresh_inactive. Evaluate
  // the union range right here so qualifying discoveries post immediately.
  // Range-leave stays with refresh (it owns before/after transitions).
  try {
    const bounds = await unionRangeBounds();
    const isIn = g.current_ccu >= bounds.min && g.current_ccu <= bounds.max;
    if (isIn) {
      if (!g.in_ccu_range) {
        await setRange(universeId, true);
        g.in_ccu_range = true;
        log.info("game entered CCU range (enrich)", { universeId, ccu: g.current_ccu });
      }
      // post_lead is idempotent: per-channel dedupe in post.ts, one live
      // job per game via the dedupe key, retries only on real failures.
      await enqueue("post_lead", { universeId }, { priority: 8, dedupeKey: `post:${universeId}` });
    }
  } catch (err) {
    log.warn("range gate failed", { universeId, error: String(err) });
  }

  log.info("enriched game", {
    universeId,
    score: score.score,
    discord: !!discord,
    revenue: bundle.estimate?.provider ?? "none",
  });

  return { ctx, score };
}
