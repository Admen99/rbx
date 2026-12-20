/**
 * Button rows for lead embeds (matches the reference design):
 *  Row 1 — link buttons:  Join Discord ↗ | Play Roblox ↗ | Owner Profile ↗
 *  Row 2 — actions:       Mark Contacted | Save | Ignore | Refresh | Details
 */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import type { LeadContext } from "../types";

export const BUTTON_PREFIX = "rl";

export function buttonId(action: "contacted" | "save" | "ignore" | "refresh" | "details", universeId: number): string {
  return `${BUTTON_PREFIX}:${action}:${universeId}`;
}

export function parseButtonId(customId: string): { action: string; universeId: number } | null {
  const parts = customId.split(":");
  if (parts.length !== 3 || parts[0] !== BUTTON_PREFIX) return null;
  const universeId = Number(parts[2]);
  if (!Number.isFinite(universeId)) return null;
  return { action: parts[1], universeId };
}

export function leadActionRows(ctx: LeadContext, state: { contacted: boolean; saved: boolean; ignored: boolean }): ActionRowBuilder<ButtonBuilder>[] {
  const uid = ctx.game.universe_id;
  const linkRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setLabel("Join Discord")
      .setStyle(ButtonStyle.Link)
      .setURL(ctx.discord?.inviteUrl ?? "https://discord.com"),
    new ButtonBuilder()
      .setLabel("Play Roblox")
      .setStyle(ButtonStyle.Link)
      .setURL(ctx.game.url ?? `https://www.roblox.com/games/${ctx.game.root_place_id}`),
    new ButtonBuilder()
      .setLabel("Owner Profile")
      .setStyle(ButtonStyle.Link)
      .setURL(
        ctx.game.creator_type === "Group"
          ? `https://www.roblox.com/groups/${ctx.game.creator_id}/`
          : `https://www.roblox.com/users/${ctx.game.creator_id}/profile`,
      ),
  );

  const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    state.contacted
      ? new ButtonBuilder()
          .setLabel("Contacted ✓")
          .setStyle(ButtonStyle.Success)
          .setCustomId(buttonId("contacted", uid))
          .setDisabled(true)
      : new ButtonBuilder()
          .setLabel("Mark Contacted")
          .setStyle(ButtonStyle.Secondary)
          .setCustomId(buttonId("contacted", uid)),
    state.saved
      ? new ButtonBuilder()
          .setLabel("Saved ✓")
          .setStyle(ButtonStyle.Success)
          .setCustomId(buttonId("save", uid))
          .setDisabled(true)
      : new ButtonBuilder()
          .setLabel("Save")
          .setStyle(ButtonStyle.Primary)
          .setCustomId(buttonId("save", uid)),
    new ButtonBuilder()
      .setLabel(state.ignored ? "Ignored ✓" : "Ignore")
      .setStyle(state.ignored ? ButtonStyle.Danger : ButtonStyle.Secondary)
      .setCustomId(buttonId("ignore", uid))
      .setDisabled(state.ignored),
    new ButtonBuilder()
      .setLabel("Refresh")
      .setStyle(ButtonStyle.Secondary)
      .setCustomId(buttonId("refresh", uid)),
    new ButtonBuilder()
      .setLabel("Details")
      .setStyle(ButtonStyle.Secondary)
      .setCustomId(buttonId("details", uid)),
  );

  return [linkRow, actionRow];
}
