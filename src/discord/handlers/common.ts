/** Shared helpers for command handlers. */

import { PermissionFlagsBits, type APIInteraction } from "discord.js";
import { getSettings, updateSettings, resetSettings } from "../../db/settings";
import type { HandlerOutcome } from "./types";
import type { GuildSettingsRow } from "../../types";
import type { APIEmbed } from "discord.js";

export type { HandlerOutcome };

export function guildIdOf(interaction: APIInteraction): string | null {
  return interaction.guild_id ?? null;
}

export function userIdOf(interaction: APIInteraction): string {
  return interaction.member?.user?.id ?? interaction.user?.id ?? "unknown";
}

export function memberRoleIds(interaction: APIInteraction): string[] {
  return (interaction.member?.roles as string[] | undefined) ?? [];
}

/** Admin (Manage Guild) or a configured staff role. DMs are rejected. */
export async function requireStaff(interaction: APIInteraction): Promise<{ ok: true; settings: GuildSettingsRow } | { ok: false; error: string }> {
  const guild = guildIdOf(interaction);
  if (!guild) return { ok: false, error: "This command only works inside a server." };

  const settings = await getSettings(guild);
  const member = interaction.member;
  if (!member) return { ok: false, error: "Member context missing." };

  const hasAdmin =
    typeof member.permissions === "string"
      ? false
      : Boolean(member.permissions) && hasPerm(member.permissions, PermissionFlagsBits.ManageGuild);
  const roles = memberRoleIds(interaction);
  const hasStaffRole = settings.staff_role_ids.some((r) => roles.includes(r));

  if (!hasAdmin && !hasStaffRole) {
    return { ok: false, error: "You need **Manage Server** or a configured staff role to use this command." };
  }
  return { ok: true, settings };
}

function hasPerm(perms: unknown, bit: bigint): boolean {
  try {
    // API gives a string bitfield; gateway gives a PermissionsBitField
    if (typeof perms === "string") return (BigInt(perms) & bit) === bit;
    if (perms && typeof perms === "object" && "has" in perms) {
      return (perms as { has: (b: bigint) => boolean }).has(bit);
    }
  } catch {
    /* fall through */
  }
  return false;
}

export function ok(content: string, opts: { ephemeral?: boolean } = {}): HandlerOutcome {
  return { ephemeral: opts.ephemeral ?? true, payload: { content } };
}

export function okEmbed(embed: unknown, opts: { ephemeral?: boolean; content?: string } = {}): HandlerOutcome {
  return {
    ephemeral: opts.ephemeral ?? true,
    payload: { content: opts.content, embeds: [embed as APIEmbed] },
  };
}

export { getSettings, updateSettings, resetSettings };
