/**
 * Discord REST helpers built on discord.js's REST client.
 * Used by the serverless interaction endpoint AND the Railway worker —
 * both talk to the real bot token (no webhooks).
 */

import { REST, Routes, type APIEmbed, type APIInteractionResponse } from "discord.js";
import { loadConfig } from "../config";

let rest: REST | null = null;

export function getRest(): REST {
  if (!rest) {
    const cfg = loadConfig();
    if (!cfg.discord.token) throw new Error("DISCORD_BOT_TOKEN is required");
    rest = new REST({ version: "10" }).setToken(cfg.discord.token);
  }
  return rest;
}

/** POST an interaction callback (immediate or deferred follow-up). */
export async function sendInteractionCallback(
  interactionId: string,
  interactionToken: string,
  body: APIInteractionResponse,
): Promise<void> {
  await getRest().post(Routes.interactionCallback(interactionId, interactionToken), {
    body,
  });
}

/** PATCH the original message of an interaction (deferred responses). */
export async function editOriginal(
  interactionToken: string,
  body: {
    content?: string | null;
    embeds?: APIEmbed[];
    components?: unknown[];
    files?: Array<{ name: string; data: Buffer }>;
  },
): Promise<void> {
  await getRest().patch(Routes.webhookMessage(loadConfig().discord.applicationId, interactionToken), {
    body: body as Record<string, unknown>,
    files: body.files?.map((f) => ({ data: f.data, name: f.name })) as never,
  });
}

/** POST a followup message to an interaction. */
export async function followup(
  interactionToken: string,
  body: { content?: string; embeds?: APIEmbed[]; components?: unknown[]; flags?: number },
): Promise<void> {
  await getRest().post(Routes.webhook(loadConfig().discord.applicationId, interactionToken), {
    body,
  });
}

/** Send a message to a channel (used by the scanner to post leads). */
export async function sendChannelMessage(
  channelId: string,
  body: { content?: string; embeds?: APIEmbed[]; components?: unknown[] },
): Promise<{ id: string }> {
  const res = (await getRest().post(Routes.channelMessages(channelId), { body })) as { id: string };
  return res;
}

/** Edit an existing channel message (refresh flow). */
export async function editChannelMessage(
  channelId: string,
  messageId: string,
  body: { content?: string | null; embeds?: APIEmbed[]; components?: unknown[] },
): Promise<void> {
  await getRest().patch(Routes.channelMessage(channelId, messageId), { body });
}

/** Delete a channel message (Owner contacted flow). */
export async function deleteChannelMessage(channelId: string, messageId: string): Promise<void> {
  await getRest().delete(Routes.channelMessage(channelId, messageId));
}

/** Register slash commands (global or guild-scoped). */
export async function registerCommands(
  commands: unknown[],
  guildId?: string,
): Promise<unknown> {
  const cfg = loadConfig();
  const route = guildId
    ? Routes.applicationGuildCommands(cfg.discord.applicationId, guildId)
    : Routes.applicationCommands(cfg.discord.applicationId);
  return getRest().put(route, { body: commands });
}

/** Fetch the bot user (health check). */
export async function fetchMe(): Promise<{ id: string; username: string }> {
  return (await getRest().get(Routes.user())) as { id: string; username: string };
}
