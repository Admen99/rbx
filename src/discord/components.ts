/**
 * Button row for lead embeds (owner's design):
 *  [ Join Discord ↗ ]  [ Owner Profile ↗ ]  [ Owner contacted ✓ ]
 * Owner contacted deletes the message and blacklists the lead so it is
 * never sent again. State is accepted for API compatibility but ignored —
 * the row is fixed.
 */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import type { LeadContext } from "../types";

export const BUTTON_PREFIX = "rl";

export function buttonId(action: "contacted" | "owner_contacted" | "save" | "ignore" | "refresh" | "details", universeId: number): string {
  return `${BUTTON_PREFIX}:${action}:${universeId}`;
}

export function parseButtonId(customId: string): { action: string; universeId: number } | null {
  const parts = customId.split(":");
  if (parts.length !== 3 || parts[0] !== BUTTON_PREFIX) return null;
  const universeId = Number(parts[2]);
  if (!Number.isFinite(universeId)) return null;
  return { action: parts[1], universeId };
}

export function leadActionRows(
  ctx: LeadContext,
  // Kept for API compatibility; the live design is a fixed two-button row.
  _state?: { contacted: boolean; saved: boolean; ignored: boolean },
): ActionRowBuilder<ButtonBuilder>[] {
  const uid = ctx.game.universe_id;
  const g = ctx.game;
  const ownerProfile =
    g.creator_type === "Group"
      ? `https://www.roblox.com/groups/${g.creator_id}/`
      : `https://www.roblox.com/users/${g.creator_id}/profile`;
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setLabel("Join Discord")
        .setStyle(ButtonStyle.Link)
        .setURL(ctx.discord?.inviteUrl ?? "https://discord.com"),
      new ButtonBuilder()
        .setLabel("Owner Profile")
        .setStyle(ButtonStyle.Link)
        .setURL(ownerProfile),
      new ButtonBuilder()
        .setLabel("Owner contacted")
        .setStyle(ButtonStyle.Success)
        .setCustomId(buttonId("owner_contacted", uid)),
    ),
  ];
}
