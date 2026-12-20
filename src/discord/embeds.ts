/**
 * Embed builders — layout follows the reference screenshot:
 * author (creator icon) • linked title • truncated description •
 * emoji-labelled bold fields • classification colour • footer.
 */

import { EmbedBuilder } from "discord.js";
import { CLASSIFICATION_COLORS } from "../scoring/engine";
import {
  ago,
  durationSec,
  formatCompactNumber,
  formatMoney,
  formatMoneyRange,
  pct,
  truncate,
} from "../util/format";
import type { GuildSettingsRow, LeadContext, ScoreResult } from "../types";

const DESCRIPTION_MAX = 200;

export interface LeadEmbedOptions {
  footerLabel?: string; // e.g. "Newly Discovered", "Refreshed"
  durationMs?: number;
}

export function buildLeadEmbed(
  ctx: LeadContext,
  score: ScoreResult,
  opts: LeadEmbedOptions = {},
): EmbedBuilder {
  const g = ctx.game;
  const color = CLASSIFICATION_COLORS[score.classification];

  const embed = new EmbedBuilder()
    .setColor(color)
    .setAuthor({
      name: g.name || "Unknown experience",
      iconURL: ctx.creator?.icon_url || undefined,
    })
    .setTitle(g.name || "Unknown experience")
    .setURL(g.url ?? `https://www.roblox.com/games/${g.root_place_id}`)
    .setThumbnail(g.icon_url ?? null)
    .setDescription(truncate(g.description, DESCRIPTION_MAX) || "No description provided.");

  // 🎯 Lead Score
  embed.addFields({
    name: "🎯 Lead Score",
    value: `${score.score}/100 — ${score.classification}\n${score.explanation}`,
    inline: false,
  });

  // 🎮 Players
  const growth = g.growth_7d;
  embed.addFields({
    name: "🎮 Players",
    value:
      `${g.current_ccu.toLocaleString("en-US")} CCU` +
      (growth !== null ? ` | ${pct(growth)} weekly` : " | growth pending history"),
    inline: true,
  });

  // 💰 Est. Revenue
  const rev = ctx.revenue;
  embed.addFields({
    name: "💰 Est. Revenue",
    value: rev && rev.monthlyPoint !== null
      ? [
          `${formatMoneyRange(rev.monthlyLow, rev.monthlyHigh)}/month`,
          `${formatMoneyRange(rev.dailyLow, rev.dailyHigh)}/day`,
          `Confidence: ${rev.confidence}${rev.isModel ? " (model)" : ""}`,
        ].join("\n")
      : "Unavailable\nInsufficient data for an estimate.",
    inline: true,
  });

  // 📊 Statistics
  const rating = g.like_pct !== null ? `${g.like_pct.toFixed(1)}% Rating` : "Rating —";
  embed.addFields({
    name: "📊 Statistics",
    value: `${formatCompactNumber(g.total_visits)} Visits • ${rating}`,
    inline: true,
  });

  // 👥 Creator
  const creatorLabel = `${g.creator_name ?? "Unknown"} (${g.creator_type})`;
  const memberLine =
    ctx.creator?.member_count !== null && ctx.creator?.member_count !== undefined
      ? `${ctx.creator.member_count.toLocaleString("en-US")} Members`
      : "Members —";
  embed.addFields({
    name: "👥 Creator",
    value: `${creatorLabel}\n${memberLine}`,
    inline: true,
  });

  // 💬 Discord
  embed.addFields({
    name: "💬 Discord",
    value: discordFieldValue(ctx),
    inline: true,
  });

  // 🆔 Universe ID
  embed.addFields({
    name: "🆔 Universe ID",
    value: String(g.universe_id),
    inline: true,
  });

  const footerParts = ["RoLeads"];
  if (opts.footerLabel) footerParts.push(opts.footerLabel);
  if (opts.durationMs !== undefined) footerParts.push(durationSec(opts.durationMs));
  embed.setFooter({ text: footerParts.join(" • ") });
  embed.setTimestamp();

  return embed;
}

function discordFieldValue(ctx: LeadContext): string {
  const d = ctx.discord;
  if (!d) return "No public Discord found.";
  const lines: string[] = [];
  if (d.serverName) lines.push(d.serverName);
  if (d.onlineCount !== null && d.memberCount !== null) {
    lines.push(`🟢 ${d.onlineCount.toLocaleString("en-US")} Online | 👥 ${d.memberCount.toLocaleString("en-US")} Members`);
  } else if (d.memberCount !== null) {
    lines.push(`👥 ${d.memberCount.toLocaleString("en-US")} Members | 🟢 Online: unavailable`);
  } else if (d.onlineCount !== null) {
    lines.push(`🟢 ${d.onlineCount.toLocaleString("en-US")} Online | 👥 Members: unavailable`);
  } else if (d.isValid) {
    lines.push("👥 Members: unavailable");
  } else {
    lines.push(d.expired ? "⚠️ Invite expired" : "⚠️ Invite unverified");
  }
  const avg = ctx.game.avg_ccu_24h ?? (ctx.game.current_ccu > 0 ? ctx.game.current_ccu : null);
  if (d.memberCount !== null && avg && avg > 0) {
    lines.push(`${(d.memberCount / avg).toFixed(2)}x Discord-to-CCU Ratio`);
  }
  return lines.join("\n") || "No public Discord found.";
}

/** Ephemeral details panel behind the Details button. */
export function buildDetailsEmbed(
  ctx: LeadContext,
  score: ScoreResult,
  extras: {
    fullDescription: string;
    history: Array<{ captured_at: string; ccu: number | null; visits: number | null }>;
    otherGames: Array<{ name: string; playing: number; visits: number }>;
    contactHistory: Array<{ action: string; discord_user_id: string; created_at: string }>;
  },
): EmbedBuilder {
  const g = ctx.game;
  const embed = new EmbedBuilder()
    .setColor(CLASSIFICATION_COLORS[score.classification])
    .setTitle(`Details — ${g.name}`)
    .setURL(g.url ?? null)
    .setThumbnail(g.icon_url ?? null)
    .setDescription(truncate(extras.fullDescription, 3900) || "No description.");

  embed.addFields({
    name: "🧮 Score breakdown",
    value:
      score.breakdown
        .map(
          (b) =>
            `• **${b.label}**: ${b.available ? `${b.points}/${b.max}` : `—/${b.max} (missing)`} — ${b.detail}`,
        )
        .join("\n") +
      `\n\n**Total: ${score.score}/100 — ${score.classification}** · confidence **${score.confidence}**` +
      (score.missing.length ? ` · missing: ${score.missing.join(", ")}` : ""),
    inline: false,
  });

  embed.addFields({
    name: "💰 Revenue methodology",
    value: ctx.revenue?.methodology ?? "Unavailable — no provider returned an estimate.",
    inline: false,
  });

  const historyLine = extras.history.length
    ? extras.history
        .slice(0, 12)
        .map(
          (h) =>
            `• ${new Date(h.captured_at).toISOString().slice(5, 16).replace("T", " ")} — ` +
            `${h.ccu ?? "—"} CCU, ${h.visits !== null ? formatCompactNumber(h.visits) : "—"} visits`,
        )
        .join("\n")
    : "No snapshots yet (history builds every scan interval).";
  embed.addFields({ name: "📈 Historical statistics", value: truncate(historyLine, 1024), inline: false });

  const others = extras.otherGames.length
    ? extras.otherGames.slice(0, 8).map((o) => `• ${o.name} — ${o.playing} playing, ${formatCompactNumber(o.visits)} visits`).join("\n")
    : "None recorded.";
  embed.addFields({
    name: "👤 Other games by creator",
    value: truncate(others, 1024),
    inline: false,
  });

  embed.addFields({
    name: "💬 Discord discovery source",
    value: ctx.discord
      ? `Invite: \`${ctx.discord.inviteCode}\` via **${ctx.discord.source.replace(/_/g, " ")}**\n` +
        `Status: ${ctx.discord.isValid ? "✅ valid" : "⚠️ invalid/expired"} · ` +
        `${ctx.discord.serverName ?? "unknown server"}`
      : "No invite found in social links or descriptions.",
    inline: false,
  });

  const contacts = extras.contactHistory.length
    ? extras.contactHistory
        .slice(0, 8)
        .map((c) => `• ${c.action} by <@${c.discord_user_id}> — ${ago(c.created_at)}`)
        .join("\n")
    : "No contact history yet.";
  embed.addFields({ name: "📇 Contact history", value: truncate(contacts, 1024), inline: false });

  if (ctx.warnings.length) {
    embed.addFields({
      name: "⚠️ Warnings",
      value: truncate(ctx.warnings.map((w) => `• ${w}`).join("\n"), 1024),
      inline: false,
    });
  }

  embed.setFooter({ text: `RoLeads • Universe ${g.universe_id}` });
  return embed;
}

export interface StatusInput {
  gamesDiscovered: number;
  gamesMonitored: number;
  qualifiedLeads: number;
  newLeadsToday: number;
  hotLeads: number;
  discordRate: number | null;
  revenueCoverage: number | null;
  lastScanAt: string | null;
  nextScanInSeconds: number | null;
  failedRequests24h: number;
  pendingJobs: number;
}

export function buildStatusEmbed(s: StatusInput): EmbedBuilder {
  const online = s.lastScanAt !== null && Date.now() - new Date(s.lastScanAt).getTime() < 30 * 60 * 1000;
  return new EmbedBuilder()
    .setColor(online ? 0x22c55e : 0xef4444)
    .setTitle(`${online ? "🟢" : "🔴"} Scanner ${online ? "Online" : "Stalled"}`)
    .addFields(
      { name: "Games discovered", value: s.gamesDiscovered.toLocaleString("en-US"), inline: true },
      { name: "Games monitored", value: s.gamesMonitored.toLocaleString("en-US"), inline: true },
      { name: "Qualified leads", value: s.qualifiedLeads.toLocaleString("en-US"), inline: true },
      { name: "New leads today", value: s.newLeadsToday.toLocaleString("en-US"), inline: true },
      { name: "Hot leads", value: s.hotLeads.toLocaleString("en-US"), inline: true },
      {
        name: "Discord discovery rate",
        value: s.discordRate === null ? "—" : `${(s.discordRate * 100).toFixed(1)}%`,
        inline: true,
      },
      {
        name: "Revenue coverage",
        value: s.revenueCoverage === null ? "—" : `${(s.revenueCoverage * 100).toFixed(1)}%`,
        inline: true,
      },
      { name: "Last scan", value: ago(s.lastScanAt), inline: true },
      {
        name: "Next scan",
        value: s.nextScanInSeconds === null ? "—" : `~${Math.max(0, Math.round(s.nextScanInSeconds / 60))} min`,
        inline: true,
      },
      { name: "Failed requests (24h)", value: String(s.failedRequests24h), inline: true },
      { name: "Pending jobs", value: String(s.pendingJobs), inline: true },
    )
    .setFooter({ text: "RoLeads • Scanner Status" })
    .setTimestamp();
}

export interface SummaryInput {
  scanned: number;
  newlyDiscovered: number;
  qualified: number;
  hot: number;
  discordsDiscovered: number;
  avgScore: number | null;
  contactedToday: number;
  top5: Array<{ name: string; score: number; universeId: number }>;
  health: string;
}

export function buildSummaryEmbed(input: SummaryInput): EmbedBuilder {
  const top =
    input.top5.length
      ? input.top5
          .map((t, i) => `${i + 1}. **${t.name}** — ${t.score}/100 (universe \`${t.universeId}\`)`)
          .join("\n")
      : "No qualified leads in the last 24 hours.";
  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("📅 RoLeads Daily Summary")
    .addFields(
      { name: "Games scanned", value: input.scanned.toLocaleString("en-US"), inline: true },
      { name: "Newly discovered", value: input.newlyDiscovered.toLocaleString("en-US"), inline: true },
      { name: "Qualified leads", value: input.qualified.toLocaleString("en-US"), inline: true },
      { name: "Hot leads (80+)", value: input.hot.toLocaleString("en-US"), inline: true },
      { name: "Discords discovered", value: input.discordsDiscovered.toLocaleString("en-US"), inline: true },
      { name: "Avg lead score", value: input.avgScore === null ? "—" : input.avgScore.toFixed(1), inline: true },
      { name: "Contacted today", value: String(input.contactedToday), inline: true },
      { name: "Scanner health", value: input.health, inline: true },
      { name: "🏆 Top 5 opportunities", value: top, inline: false },
    )
    .setFooter({ text: "RoLeads • Daily Summary" })
    .setTimestamp();
}

export function buildLogEmbed(level: "info" | "warn" | "error", source: string, message: string): EmbedBuilder {
  const color = level === "error" ? 0xef4444 : level === "warn" ? 0xf97316 : 0x3b82f6;
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(`${level === "error" ? "❌" : level === "warn" ? "⚠️" : "ℹ️"} ${source}`)
    .setDescription(truncate(message, 1900))
    .setFooter({ text: "RoLeads • Scanner Log" })
    .setTimestamp();
}
