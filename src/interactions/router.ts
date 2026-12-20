/**
 * Interaction router shared by the Vercel HTTP endpoint and the
 * Railway gateway client. Handles PING, slash commands and button
 * components with the correct Discord response protocol:
 *
 *   • PING                → PONG
 *   • public commands     → deferred (5) then PATCH original
 *   • private commands    → deferred ephemerally (5 + flag 64)
 *   • fast commands       → immediate (4)
 *   • state buttons       → deferred message update (7) then PATCH
 *   • details button      → deferred ephemeral (5 + flag 64)
 *
 * Deferring first keeps every response well inside Discord's 3-second
 * acknowledgement window no matter how slow the database is.
 */

import type { APIInteraction } from "discord.js";
import { handleCommand } from "../discord/handlers";
import { handleButton } from "../discord/handlers/buttons";
import { sendInteractionCallback, editOriginal, deleteChannelMessage } from "../discord/rest";
import { loadConfig } from "../config";
import { logger } from "../util/logger";

const log = logger("interactions");

const enum ResponseType {
  Pong = 1,
  ChannelMessageWithSource = 4,
  DeferredChannelMessageWithSource = 5,
  DeferredMessageUpdate = 7,
}

const FLAG_EPHEMERAL = 64;

/** Commands whose response should be visible to the whole channel. */
const PUBLIC_COMMANDS = new Set(["scanner:status", "scanner:stats", "stats"]);

/** Commands fast enough to answer without deferring. */
const FAST_COMMANDS = new Set(["help"]);

function commandKey(interaction: APIInteraction): string {
  const data = interaction.data as { name: string; options?: Array<{ name: string }> };
  const sub = data.options?.[0]?.name;
  return sub ? `${data.name}:${sub}` : data.name;
}

export async function routeInteraction(
  interaction: APIInteraction,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Discord response unions are exhaustive; we build them incrementally.
  send: (body: any) => Promise<void>,
): Promise<void> {
  // ── PING (endpoint verification) ──
  if (interaction.type === 1) {
    await send({ type: ResponseType.Pong  });
    return;
  }

  // ── Private bot: only the owner's guild may use it ──
  // Anyone who invites the bot elsewhere gets a polite refusal; DMs are
  // refused too. Commands are additionally registered guild-scoped, so
  // other servers never even see them.
  {
    const allowed = loadConfig().discord.allowedGuildIds;
    const gid = interaction.guild_id ?? null;
    if (!gid || !allowed.has(gid)) {
      log.info("rejected interaction from non-allowed guild", { guildId: gid, type: interaction.type });
      await send({
        type: ResponseType.ChannelMessageWithSource,
        data: {
          content: "⛔ This bot is private — it only works in its owner's server.",
          flags: FLAG_EPHEMERAL,
        },
      });
      return;
    }
  }

  // ── Slash commands ──
  if (interaction.type === 2) {
    const key = commandKey(interaction);
    const fast = FAST_COMMANDS.has(key);
    const isPublic = PUBLIC_COMMANDS.has(key);

    if (!fast) {
      await send({
        type: ResponseType.DeferredChannelMessageWithSource ,
        data: isPublic ? {} : { flags: FLAG_EPHEMERAL },
      });
    }

    try {
      const outcome = await handleCommand(interaction);
      if (fast) {
        await send({
          type: ResponseType.ChannelMessageWithSource ,
          data: {
            content: outcome.payload.content,
            embeds: outcome.payload.embeds as never,
            components: outcome.payload.components as never,
            ...(outcome.ephemeral ? { flags: FLAG_EPHEMERAL } : {}),
          },
        });
      } else {
        await editOriginal(String(interaction.token), {
          content: outcome.payload.content ?? null,
          embeds: outcome.payload.embeds as never,
          components: outcome.payload.components as never,
        });
      }
    } catch (err) {
      log.error("command failed", { key, error: String(err) });
      const fallback = { content: `⚠️ Command failed: ${err instanceof Error ? err.message : String(err)}` };
      if (fast) {
        await send({
          type: ResponseType.ChannelMessageWithSource ,
          data: { ...fallback, flags: FLAG_EPHEMERAL },
        }).catch(() => undefined);
      } else {
        await editOriginal(String(interaction.token), fallback).catch(() => undefined);
      }
    }
    return;
  }

  // ── Buttons / components ──
  if (interaction.type === 3) {
    const customId = (interaction.data as { custom_id: string }).custom_id;

    // Owner contacted → persist the blacklist, then DELETE the message so
    // the lead can never appear again.
    if (customId.startsWith("rl:owner_contacted:")) {
      console.log(`[owner_contacted] ack for ${customId}`);
      await send({ type: ResponseType.DeferredMessageUpdate });
      try {
        await handleButton(interaction, customId);
        console.log(`[owner_contacted] persisted for ${customId}`);
        const channelId = interaction.channel_id;
        const messageId = interaction.message?.id;
        if (channelId && messageId) {
          await deleteChannelMessage(channelId, messageId);
          console.log(`[owner_contacted] message deleted ${channelId}/${messageId}`);
          log.info("lead message deleted after owner_contacted", { customId, channelId });
        } else {
          console.log(`[owner_contacted] missing channel/message ids`, { channelId, messageId });
        }
      } catch (err) {
        console.error(`[owner_contacted] FAILED`, err);
        log.error("owner_contacted failed", { customId, error: String(err) });
        await editOriginal(String(interaction.token), {
          content: "✅ Owner contacted — this lead will not be sent again.",
        }).catch(() => undefined);
      }
      return;
    }

    const wantsEphemeralPanel = customId.startsWith("rl:details:");

    if (wantsEphemeralPanel) {
      // New ephemeral message (does not touch the original embed).
      await send({
        type: ResponseType.DeferredChannelMessageWithSource ,
        data: { flags: FLAG_EPHEMERAL },
      });
      try {
        const outcome = await handleButton(interaction, customId);
        await editOriginal(String(interaction.token), {
          content: outcome.payload.content ?? null,
          embeds: outcome.payload.embeds as never,
          components: outcome.payload.components as never,
        });
      } catch (err) {
        log.error("details button failed", { customId, error: String(err) });
        await editOriginal(String(interaction.token), {
          content: `⚠️ Details failed: ${err instanceof Error ? err.message : String(err)}`,
        }).catch(() => undefined);
      }
      return;
    }

    // In-place update of the lead embed.
    await send({ type: ResponseType.DeferredMessageUpdate  });
    try {
      const outcome = await handleButton(interaction, customId);
      await editOriginal(String(interaction.token), {
        content: outcome.payload.content ?? null,
        embeds: outcome.payload.embeds as never,
        components: outcome.payload.components as never,
      });
    } catch (err) {
      log.error("button failed", { customId, error: String(err) });
      await editOriginal(String(interaction.token), {
        content: `⚠️ Action failed: ${err instanceof Error ? err.message : String(err)}`,
      }).catch(() => undefined);
    }
    return;
  }

  log.warn("unsupported interaction type", { type: interaction.type });
}
