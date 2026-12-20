/** /game lookup <url-or-id>  ·  /game refresh <universe-id> */

import type { APIInteraction } from "discord.js";
import { ok, okEmbed } from "./common";
import type { HandlerOutcome } from "./types";
import { parseGameInput, parseUniverseId } from "../../util/ids";
import { fetchGames, fetchGroup, fetchUser } from "../../roblox/api";
import { buildLeadEmbed, buildDetailsEmbed } from "../embeds";
import { leadActionRows } from "../components";
import { enrichGame, loadContext } from "../../scanner/enrich";
import { getGame, insertGame } from "../../db/games";
import { scoreLead } from "../../scoring/engine";
import { upsertLeadScore, isContacted, isSaved, isIgnored } from "../../db/leads";
import { gameUrl } from "../../util/ids";
import { recentSnapshots } from "../../db/games";
import { db, unwrap } from "../../db/client";
import type { LeadContext, ScoreResult } from "../../types";

type Opt = { name: string; value?: unknown };

function sub(interaction: APIInteraction): { name: string; options: Opt[] } {
  const data = interaction.data as { options?: Array<{ name: string; options?: Opt[] }> };
  const s = data.options?.[0];
  return { name: s?.name ?? "lookup", options: s?.options ?? [] };
}

function opt(options: Opt[], name: string): unknown {
  return options.find((o) => o.name === name)?.value;
}

async function lookupBy(input: string): Promise<number | null> {
  const parsed = parseGameInput(input);
  if (!parsed) return null;

  // Bare numeric input is ambiguous: prefer it as a universe id (that is
  // what RoLeads displays), then fall back to place→universe resolution.
  if (parsed.kind === "id") {
    try {
      const [g] = await fetchGames([parsed.id]);
      if (g && g.id === parsed.id) return parsed.id;
    } catch {
      /* try place interpretation next */
    }
  }

  // place id → universe id (validated endpoint)
  try {
    const res = await fetch(
      `https://apis.roblox.com/universes/v1/places/${parsed.id}/universe`,
    );
    if (res.ok) {
      const body = (await res.json()) as { universeId?: number };
      if (body.universeId) return body.universeId;
    }
  } catch {
    /* fall through */
  }
  return parsed.kind === "id" ? parsed.id : null;
}

export async function handleGame(interaction: APIInteraction): Promise<HandlerOutcome> {
  const s = sub(interaction);

  if (s.name === "refresh") {
    const raw = String(opt(s.options, "universe-id") ?? "").trim();
    const universeId = parseUniverseId(raw);
    if (!universeId) return ok("Provide a numeric universe ID.", { ephemeral: true });

    const enriched = await enrichGame(universeId);
    if (!enriched) {
      // not monitored yet — try to import it first
      const imported = await importGame(universeId);
      if (!imported) return ok(`Universe **${universeId}** could not be found on Roblox.`, { ephemeral: true });
      const again = await enrichGame(universeId);
      if (!again) return ok(`Universe **${universeId}** could not be imported.`, { ephemeral: true });
      return renderLead(again.ctx, again.score, universeId, interaction);
    }
    return renderLead(enriched.ctx, enriched.score, universeId, interaction);
  }

  // lookup
  const raw = String(opt(s.options, "url-or-id") ?? "").trim();
  if (!raw) return ok("Provide a game URL, place ID or universe ID.", { ephemeral: true });

  const universeId = await lookupBy(raw);
  if (!universeId) return ok(`Could not resolve **${raw}** to a Roblox experience.`, { ephemeral: true });

  let game = await getGame(universeId);
  if (!game) {
    const imported = await importGame(universeId);
    if (!imported) return ok(`Universe **${universeId}** was not found on Roblox.`, { ephemeral: true });
    game = await getGame(universeId);
  }
  if (!game) return ok(`Universe **${universeId}** could not be imported.`, { ephemeral: true });

  // Enrich on lookup so the panel is complete (still deferred by router).
  const enriched = await enrichGame(universeId);
  if (enriched) return renderLead(enriched.ctx, enriched.score, universeId, interaction);

  const ctx = await loadContext(universeId);
  if (!ctx) return ok("Game data unavailable right now — try `/game refresh`.", { ephemeral: true });
  const score = scoreLead(ctx);
  await upsertLeadScore(universeId, score);
  return renderLead(ctx, score, universeId, interaction);
}

async function importGame(universeId: number): Promise<boolean> {
  const [g] = await fetchGames([universeId]);
  if (!g) return false;
  const inserted = await insertGame({
    universeId: g.id,
    rootPlaceId: g.rootPlaceId,
    name: g.name,
    description: g.description ?? "",
    iconUrl: null,
    genre: g.genre ?? null,
    ccu: g.playing ?? 0,
    visits: g.visits ?? 0,
    favorites: g.favoritedCount ?? 0,
    upVotes: g.totalUpVotes ?? null,
    downVotes: g.totalDownVotes ?? null,
    creatorId: g.creator?.id ?? 0,
    creatorType: g.creator?.type ?? "User",
    creatorName: g.creator?.name ?? "",
    robloxCreated: g.created ?? null,
    robloxUpdated: g.updated ?? null,
    discoverySource: "manual_lookup",
    url: gameUrl(g.rootPlaceId, g.name),
  });
  return inserted || !!(await getGame(universeId));
}

async function renderLead(
  ctx: LeadContext,
  score: ScoreResult,
  universeId: number,
  interaction: APIInteraction,
): Promise<HandlerOutcome> {
  const guild = interaction.guild_id ?? "dm";
  const [contacted, saved, ignored] = await Promise.all([
    isContacted(universeId),
    isSaved(universeId, guild),
    isIgnored(universeId, guild),
  ]);

  const embed = buildLeadEmbed(ctx, score, { footerLabel: "Lookup" }).toJSON();
  const rows = leadActionRows(ctx, { contacted, saved, ignored }).map((r) => r.toJSON());

  // Compact details panel attached as a second embed for context.
  const details = buildDetailsEmbed(ctx, score, {
    fullDescription: ctx.game.description,
    history: await recentSnapshots(universeId, 12),
    otherGames: await otherGames(ctx.game.creator_id, ctx.game.creator_type),
    contactHistory: await contacts(universeId),
  }).toJSON();

  return {
    ephemeral: true,
    payload: { embeds: [embed, details], components: rows },
  };
}

async function otherGames(creatorId: number, creatorType: string): Promise<Array<{ name: string; playing: number; visits: number }>> {
  const base =
    creatorType === "Group"
      ? `https://games.roblox.com/v2/groups/${creatorId}/games`
      : `https://games.roblox.com/v2/users/${creatorId}/games`;
  try {
    const res = await fetch(`${base}?accessFilter=Public&limit=10&sortOrder=Desc`);
    if (!res.ok) return [];
    const body = (await res.json()) as {
      data?: Array<{ name: string; playing: number; visits: number }>;
    };
    return (body.data ?? []).map((g) => ({ name: g.name, playing: g.playing ?? 0, visits: g.visits ?? 0 }));
  } catch {
    return [];
  }
}

async function contacts(universeId: number): Promise<Array<{ action: string; discord_user_id: string; created_at: string }>> {
  return (await unwrap(
    await db()
      .from("contact_history")
      .select("action, discord_user_id, created_at")
      .eq("universe_id", universeId)
      .order("created_at", { ascending: false })
      .limit(10),
    "contacts",
  )) as Array<{ action: string; discord_user_id: string; created_at: string }>;
}

export { okEmbed, fetchGroup, fetchUser };
