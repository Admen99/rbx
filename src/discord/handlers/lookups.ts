/** /creator lookup · /discord lookup · /stats · /help */

import type { APIInteraction } from "discord.js";
import { ok, okEmbed } from "./common";
import type { HandlerOutcome } from "./types";
import { db, unwrap, countOf } from "../../db/client";
import { fetchCreatorGames, fetchGroup, fetchUser } from "../../roblox/api";
import { validateInvite } from "../invites";
import { extractInviteCodes } from "../../util/ids";
import { ago, formatCompactNumber } from "../../util/format";

type Opt = { name: string; value?: unknown };

function opts(interaction: APIInteraction): Opt[] {
  const data = interaction.data as { options?: Array<{ name: string; options?: Opt[] }> };
  return data.options?.[0]?.options ?? [];
}

function opt(options: Opt[], name: string): unknown {
  return options.find((o) => o.name === name)?.value;
}

export async function handleCreator(interaction: APIInteraction): Promise<HandlerOutcome> {
  const options = opts(interaction);
  const id = Number(opt(options, "id"));
  const type = (opt(options, "type") as string | undefined) ?? "User";
  if (!Number.isFinite(id) || id <= 0) return ok("Provide a numeric creator ID.", { ephemeral: true });

  const isGroup = type === "Group";
  const info = isGroup ? await fetchGroup(id) : await fetchUser(id);
  if (!info) return ok(`Creator **${id}** (${type}) not found.`, { ephemeral: true });

  const owned = await fetchCreatorGames(id, isGroup ? "Group" : "User");
  const tracked = (await unwrap(
    await db()
      .from("games")
      .select("universe_id, name, current_ccu, lead_scores(score)")
      .eq("creator_id", id)
      .eq("creator_type", type)
      .order("current_ccu", { ascending: false })
      .limit(15),
    "creator.tracked",
  )) as unknown as Array<{
    universe_id: number;
    name: string;
    current_ccu: number;
    lead_scores: { score: number } | null;
  }>;

  const contactedGames = (await unwrap(
    await db()
      .from("games")
      .select("universe_id")
      .eq("creator_id", id)
      .eq("creator_type", type),
    "creator.games",
  )) as unknown as Array<{ universe_id: number }>;
  const ids = contactedGames.map((g) => g.universe_id);
  let contacted = 0;
  if (ids.length) {
    const hits = (await unwrap(
      await db().from("lead_status").select("universe_id").in("universe_id", ids).eq("status", "contacted"),
      "creator.contacted",
    )) as unknown[];
    contacted = hits.length;
  }

  const name = "name" in info ? info.name : "Unknown";
  const lines: string[] = [];
  lines.push(`**${name}** (${type}${isGroup ? `, ${formatCompactNumber((info as { memberCount?: number }).memberCount ?? null)} members` : ""})`);
  lines.push(`Public experiences: **${owned.length}** · Tracked by RoLeads: **${tracked.length}**`);
  if (contacted > 0) lines.push(`⚠️ **Previously contacted** on ${contacted} game${contacted === 1 ? "" : "s"}.`);
  if (tracked.length) {
    lines.push("", "**Tracked games**");
    for (const t of tracked.slice(0, 10)) {
      lines.push(`• ${t.name} — \`${t.universe_id}\` · ${t.current_ccu} CCU${t.lead_scores ? ` · ${t.lead_scores.score}/100` : ""}`);
    }
  }
  if (owned.length) {
    lines.push("", "**Other public experiences**");
    for (const o of owned.slice(0, 8)) {
      lines.push(`• ${o.name} — ${o.playing} playing, ${formatCompactNumber(o.visits)} visits`);
    }
  }

  const embed = {
    title: `👤 ${name}`,
    description: lines.join("\n").slice(0, 3900),
    url: isGroup ? `https://www.roblox.com/groups/${id}/` : `https://www.roblox.com/users/${id}/profile`,
    color: 0x5865f2,
    footer: { text: `RoLeads • ${type} ${id}` },
  };
  return okEmbed(embed, { ephemeral: true });
}

export async function handleDiscordLookup(interaction: APIInteraction): Promise<HandlerOutcome> {
  const options = opts(interaction);
  const raw = String(opt(options, "invite") ?? "").trim();
  const codes = extractInviteCodes(raw.includes("discord") ? raw : `https://discord.gg/${raw}`);
  if (!codes.length) return ok("That doesn't look like a Discord invite.", { ephemeral: true });

  const info = await validateInvite(codes[0], "game_description");
  const lines: string[] = [];
  lines.push(`Invite: \`${info.code}\``);
  lines.push(`Status: ${info.isValid ? "✅ valid" : info.expired ? "❌ expired/unknown" : "⚠️ could not verify"}`);
  if (info.serverName) lines.push(`Server: **${info.serverName}**`);
  if (info.memberCount !== null) lines.push(`Members: **${info.memberCount.toLocaleString("en-US")}**`);
  if (info.onlineCount !== null) lines.push(`Online: **${info.onlineCount.toLocaleString("en-US")}**`);
  if (info.serverId) lines.push(`Server ID: \`${info.serverId}\``);

  // Which tracked games link here?
  const links = (await unwrap(
    await db()
      .from("game_discord_links")
      .select("universe_id, source, games(name, current_ccu)")
      .eq("invite_code", info.code)
      .limit(15),
    "discordLookup.links",
  )) as unknown as Array<{ universe_id: number; source: string; games: { name: string; current_ccu: number } | null }>;
  if (links.length) {
    lines.push("", "**Linked games**");
    for (const l of links) {
      lines.push(`• ${l.games?.name ?? "Unknown"} (\`${l.universe_id}\`) — ${l.games?.current_ccu ?? 0} CCU · via ${l.source.replace(/_/g, " ")}`);
    }
  }

  return ok(lines.join("\n").slice(0, 1900), { ephemeral: true });
}

export async function handleStats(interaction: APIInteraction): Promise<HandlerOutcome> {
  const guild = interaction.guild_id;
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();

  const statsRaw = (await unwrap(await db().rpc("scanner_status_stats"), "stats")) as Record<string, unknown>;
  const num = (k: string): number => Number(statsRaw[k] ?? 0);
  const str = (k: string): string | null => (typeof statsRaw[k] === "string" ? (statsRaw[k] as string) : null);

  let saved = 0;
  let ignored = 0;
  let postedHere = 0;
  if (guild) {
    saved = await countOf(
      db().from("saved_leads").select("universe_id", { count: "exact", head: true }).eq("guild_id", guild),
      "stats.saved",
    );
    ignored = await countOf(
      db().from("ignored_leads").select("universe_id", { count: "exact", head: true }).eq("guild_id", guild),
      "stats.ignored",
    );
    postedHere = await countOf(
      db().from("posted_messages").select("id", { count: "exact", head: true }).eq("guild_id", guild).gte("posted_at", dayAgo),
      "stats.posted",
    );
  }

  const discovered = num("games_discovered");
  const discordRate = num("discord_enriched") ? (num("discord_discovered") / num("discord_enriched")) * 100 : null;
  const revenueRate = num("games_monitored") ? (num("revenue_covered") / num("games_monitored")) * 100 : null;

  return ok(
    [
      "**📊 RoLeads statistics**",
      `Games discovered: **${discovered.toLocaleString("en-US")}** · monitored: **${num("games_monitored").toLocaleString("en-US")}**`,
      `Qualified leads: **${num("qualified_leads").toLocaleString("en-US")}** (new today: **${num("new_leads_today")}**)`,
      `Discord discovery rate: **${discordRate === null ? "—" : `${discordRate.toFixed(1)}%`}** · revenue coverage: **${revenueRate === null ? "—" : `${revenueRate.toFixed(1)}%`}**`,
      `This server — posted 24h: **${postedHere}** · saved: **${saved}** · ignored: **${ignored}**`,
      `Last scan: **${str("last_discover_at") ? ago(str("last_discover_at")) : "never"}** · pending jobs: **${num("pending_jobs")}**`,
    ].join("\n"),
    { ephemeral: false },
  );
}

export async function handleHelp(): Promise<HandlerOutcome> {
  return ok(
    [
      "**🤖 RoLeads — 24/7 Roblox lead discovery**",
      "",
      "RoLeads scans Roblox discovery feeds, tracks games in your configured CCU range, finds their Discord communities, estimates revenue and posts qualified leads with a transparent 0–100 score.",
      "",
      "**Commands**",
      "• `/scanner start|stop|status|run|stats` — control & monitor the scanner",
      "• `/config …` — channels, CCU range, interval, score/revenue gates, staff roles",
      "• `/game lookup <url-or-id>` · `/game refresh <universe-id>`",
      "• `/leads latest|top|saved|contacted|ignored|random|search|export`",
      "• `/creator lookup <id>` · `/discord lookup <invite>`",
      "• `/stats` · `/help`",
      "",
      "**Lead embed buttons**",
      "• **Join Discord / Play Roblox / Owner Profile** — open links",
      "• **Mark Contacted** — records who contacted, when (persisted)",
      "• **Save** — keeps the lead in `/leads saved` (+ optional repost)",
      "• **Ignore** — excludes it from future posts",
      "• **Refresh** — re-pulls live stats and re-scores",
      "• **Details** — full breakdown, methodology, history, contact log",
      "",
      "**Scoring** — revenue 30 · Discord ratio 30 · CCU 15 · growth 15 · Discord access 5 · rating 5. Missing data is never invented; confidence drops instead.",
      "",
      "Data sources & limits: see `docs/DATA_SOURCES.md` in the repo.",
    ].join("\n"),
    { ephemeral: false },
  );
}
