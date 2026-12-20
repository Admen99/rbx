/**
 * Button handlers for lead embeds.
 *   rl:contacted:<uid> — mark contacted (green, disabled, persisted)
 *   rl:save:<uid>      — save lead (+ optional repost to #saved-leads)
 *   rl:ignore:<uid>    — ignore lead (excluded from future posts)
 *   rl:refresh:<uid>   — re-fetch stats, re-score, edit embed
 *   rl:details:<uid>   — ephemeral deep-dive panel
 */

import type { APIInteraction, APIEmbed } from "discord.js";
import type { HandlerOutcome } from "./types";
import { parseButtonId } from "../components";
import { leadActionRows } from "../components";
import { buildLeadEmbed, buildDetailsEmbed } from "../embeds";
import { loadContext, enrichGame } from "../../scanner/enrich";
import { scoreLead } from "../../scoring/engine";
import {
  isContacted,
  isSaved,
  isIgnored,
  markContacted,
  markSaved,
  markIgnored,
  creatorContacted,
} from "../../db/leads";
import { getSettings, updateSettings } from "../../db/settings";
import { sendChannelMessage, editChannelMessage } from "../rest";
import { fetchGames } from "../../roblox/api";
import { refreshGameStats, recordSnapshot } from "../../db/games";
import { getStoredRevenue } from "../../revenue";
import { recentSnapshots } from "../../db/games";
import { db, unwrap } from "../../db/client";
import { logger } from "../../util/logger";
import type { LeadContext } from "../../types";

const log = logger("buttons");

function userIdOf(interaction: APIInteraction): string {
  return interaction.member?.user?.id ?? interaction.user?.id ?? "unknown";
}

export async function handleButton(interaction: APIInteraction, customId: string): Promise<HandlerOutcome> {
  const parsed = parseButtonId(customId);
  if (!parsed) return { ephemeral: true, payload: { content: "Unknown button." } };
  const { action, universeId } = parsed;
  const userId = userIdOf(interaction);
  const guild = interaction.guild_id ?? "dm";

  const ctx = await loadContext(universeId);
  if (!ctx) return { ephemeral: true, payload: { content: "This lead no longer exists in the database." } };

  switch (action) {
    case "contacted": {
      if (await isContacted(universeId)) {
        return { payload: { content: "Already marked as contacted." } };
      }
      await markContacted(universeId, userId, interaction.guild_id ?? null);
      // notify #contacted channel (best effort)
      const settings = await getSettings(guild).catch(() => null);
      if (settings?.contacted_channel_id) {
        try {
          const score = scoreLead(ctx);
          await sendChannelMessage(settings.contacted_channel_id, {
            embeds: [buildLeadEmbed(ctx, score, { footerLabel: "Contacted" }).toJSON()],
          });
        } catch (err) {
          log.warn("contacted channel post failed", { error: String(err) });
        }
      }
      const score = scoreLead(ctx);
      return renderUpdated(ctx, score, { contacted: true, saved: await isSaved(universeId, guild), ignored: false }, "✅ Marked as contacted. Your user ID and the timestamp were saved.");
    }

    case "owner_contacted": {
      // Owner contacted → blacklist the lead everywhere: never posted
      // again in this server, creator excluded from future sweeps.
      // (The router deletes the message itself after this returns.)
      await markIgnored(universeId, guild, userId);
      if (!(await isContacted(universeId))) {
        await markContacted(universeId, userId, interaction.guild_id ?? null);
      }
      try {
        await creatorContacted(ctx.game.creator_id, ctx.game.creator_type);
      } catch (err) {
        log.warn("creatorContacted failed", { universeId, error: String(err) });
      }
      return { payload: { content: "✅ Owner contacted — this lead will not be sent again." } };
    }

    case "save": {
      if (await isSaved(universeId, guild)) {
        return { payload: { content: "Already saved in this server." } };
      }
      await markSaved(universeId, guild, userId);
      const settings = await getSettings(guild).catch(() => null);
      if (settings?.saved_leads_channel_id && !(await alreadyPostedHere(guild, universeId))) {
        try {
          const score = scoreLead(ctx);
          const msg = await sendChannelMessage(settings.saved_leads_channel_id, {
            embeds: [buildLeadEmbed(ctx, score, { footerLabel: "Saved" }).toJSON()],
            components: leadActionRows(ctx, { contacted: false, saved: true, ignored: false }).map((r) => r.toJSON()),
          });
          await db().from("posted_messages").upsert(
            {
              guild_id: guild,
              channel_key: "saved_leads",
              universe_id: universeId,
              channel_id: settings.saved_leads_channel_id,
              message_id: msg.id,
              posted_at: new Date().toISOString(),
            },
            { onConflict: "guild_id,channel_key,universe_id" },
          );
        } catch (err) {
          log.warn("saved repost failed", { error: String(err) });
        }
      }
      const score = scoreLead(ctx);
      return renderUpdated(ctx, score, { contacted: false, saved: true, ignored: false }, "💾 Saved to this server's saved leads.");
    }

    case "ignore": {
      await markIgnored(universeId, guild, userId);
      const score = scoreLead(ctx);
      return renderUpdated(
        ctx,
        score,
        { contacted: false, saved: await isSaved(universeId, guild), ignored: true },
        "🙈 Ignored — this lead will not be posted again in this server.",
      );
    }

    case "refresh": {
      // Pull live stats from Roblox, snapshot, re-score with fresh context.
      const [apiGame] = await fetchGames([universeId]);
      if (apiGame) await refreshGameStats(universeId, apiGame);
      const enriched = await enrichGame(universeId);
      const fresh = enriched?.ctx ?? (await loadContext(universeId));
      if (!fresh) return { ephemeral: true, payload: { content: "Refresh failed — game unavailable." } };
      const score = enriched?.score ?? scoreLead(fresh);
      const contacted = await isContacted(universeId);
      const saved = await isSaved(universeId, guild);
      const ignored = await isIgnored(universeId, guild);
      const embed = buildLeadEmbed(fresh, score, { footerLabel: "Refreshed" }).toJSON();
      const rows = leadActionRows(fresh, { contacted, saved, ignored }).map((r) => r.toJSON());
      return {
        payload: {
          content: ignored ? "🙈 This lead is ignored in this server." : undefined,
          embeds: [embed],
          components: rows,
        },
      };
    }

    case "details": {
      const score = enrichedScore(ctx);
      const details = buildDetailsEmbed(ctx, score, {
        fullDescription: ctx.game.description,
        history: await recentSnapshots(universeId, 16),
        otherGames: await otherGames(ctx.game.creator_id, ctx.game.creator_type),
        contactHistory: await contacts(universeId),
      });
      return { ephemeral: true, payload: { embeds: [details.toJSON()] } };
    }

    default:
      return { ephemeral: true, payload: { content: "Unknown action." } };
  }
}

function enrichedScore(ctx: LeadContext): ReturnType<typeof scoreLead> {
  // Stored score may be stale — recompute from current context.
  return scoreLead(ctx);
}

async function alreadyPostedHere(guild: string, universeId: number): Promise<boolean> {
  const row = await unwrap(
    await db()
      .from("posted_messages")
      .select("message_id")
      .eq("guild_id", guild)
      .eq("channel_key", "saved_leads")
      .eq("universe_id", universeId)
      .maybeSingle(),
    "alreadyPostedHere",
  );
  return !!row;
}

async function renderUpdated(
  ctx: LeadContext,
  score: ReturnType<typeof scoreLead>,
  state: { contacted: boolean; saved: boolean; ignored: boolean },
  note: string,
): Promise<HandlerOutcome> {
  const embed = buildLeadEmbed(ctx, score, {
    footerLabel: state.contacted ? "Contacted" : state.ignored ? "Ignored" : state.saved ? "Saved" : "Newly Discovered",
  }).toJSON();
  const rows = leadActionRows(ctx, state).map((r) => r.toJSON());
  return { payload: { content: note, embeds: [embed as APIEmbed], components: rows } };
}

async function otherGames(creatorId: number, creatorType: string): Promise<Array<{ name: string; playing: number; visits: number }>> {
  const base =
    creatorType === "Group"
      ? `https://games.roblox.com/v2/groups/${creatorId}/games`
      : `https://games.roblox.com/v2/users/${creatorId}/games`;
  try {
    const res = await fetch(`${base}?accessFilter=Public&limit=10&sortOrder=Desc`);
    if (!res.ok) return [];
    const body = (await res.json()) as { data?: Array<{ name: string; playing: number; visits: number }> };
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

export { editChannelMessage, updateSettings, recordSnapshot, getStoredRevenue };
