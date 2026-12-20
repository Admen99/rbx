/** /leads latest|top|saved|contacted|ignored|random|search|export */

import type { APIInteraction } from "discord.js";
import { ok } from "./common";
import type { HandlerOutcome } from "./types";
import { db, unwrap } from "../../db/client";
import { buildLeadEmbed } from "../embeds";
import { loadContext } from "../../scanner/enrich";
import { scoreLead } from "../../scoring/engine";

type Opt = { name: string; value?: unknown };

function sub(interaction: APIInteraction): { name: string; options: Opt[] } {
  const data = interaction.data as { options?: Array<{ name: string; options?: Opt[] }> };
  const s = data.options?.[0];
  return { name: s?.name ?? "latest", options: s?.options ?? [] };
}

function opt(options: Opt[], name: string): unknown {
  return options.find((o) => o.name === name)?.value;
}

interface LeadRow {
  universe_id: number;
  score: number;
  classification: string;
  games: {
    name: string;
    current_ccu: number;
    icon_url: string | null;
    url: string | null;
    growth_7d: number | null;
  } | null;
}

function listEmbed(title: string, rows: LeadRow[]): HandlerOutcome {
  if (!rows.length) return ok(`**${title}** — no leads found yet.`, { ephemeral: true });
  const lines = rows.map((r, i) => {
    const g = r.games;
    const growth = g?.growth_7d != null ? ` (${g.growth_7d > 0 ? "+" : ""}${g.growth_7d.toFixed(1)}%)` : "";
    return `${i + 1}. **${g?.name ?? "Unknown"}** — \`${r.universe_id}\` · ${r.score}/100 ${r.classification} · ${g?.current_ccu ?? 0} CCU${growth}`;
  });
  return ok(`**${title}** (${rows.length})\n${lines.join("\n")}`.slice(0, 1900), { ephemeral: true });
}

async function qualifiedRows(order: "latest" | "top", limit: number): Promise<LeadRow[]> {
  let q = db()
    .from("lead_scores")
    .select("universe_id, score, classification, games(name, current_ccu, icon_url, url, growth_7d)")
    .limit(limit);
  if (order === "top") q = q.order("score", { ascending: false });
  else q = q.order("scored_at", { ascending: false });
  return (await unwrap(await q, "qualifiedRows")) as unknown as LeadRow[];
}

export async function handleLeads(interaction: APIInteraction): Promise<HandlerOutcome> {
  const s = sub(interaction);
  const guild = interaction.guild_id ?? "dm";

  switch (s.name) {
    case "latest":
      return listEmbed("Latest qualified leads", await qualifiedRows("latest", 15));

    case "top":
      return listEmbed("Top scoring leads", await qualifiedRows("top", 15));

    case "random": {
      const rows = await qualifiedRows("top", 100);
      if (!rows.length) return ok("No qualified leads yet.", { ephemeral: true });
      const pick = rows[Math.floor(Math.random() * rows.length)];
      return embedOne(pick.universe_id);
    }

    case "saved": {
      const rows = (await unwrap(
        await db()
          .from("saved_leads")
          .select("universe_id, saved_at, lead_scores(universe_id, score, classification), games(name, current_ccu)")
          .eq("guild_id", guild)
          .order("saved_at", { ascending: false })
          .limit(20),
        "saved",
      )) as unknown as Array<{ universe_id: number; lead_scores: { score: number } | null; games: { name: string } | null }>;
      if (!rows.length) return ok("Nothing saved yet — press **Save** on a lead embed.", { ephemeral: true });
      const lines = rows.map(
        (r, i) => `${i + 1}. **${r.games?.name ?? "Unknown"}** — \`${r.universe_id}\` · ${r.lead_scores?.score ?? "?"}/100`,
      );
      return ok(`**💾 Saved leads** (${rows.length})\n${lines.join("\n")}`.slice(0, 1900), { ephemeral: true });
    }

    case "contacted": {
      const rows = (await unwrap(
        await db()
          .from("lead_status")
          .select("universe_id, contacted_by, contacted_at, games(name, current_ccu), lead_scores(score)")
          .eq("status", "contacted")
          .order("contacted_at", { ascending: false })
          .limit(20),
        "contacted",
      )) as unknown as Array<{
        universe_id: number;
        contacted_by: string | null;
        contacted_at: string | null;
        games: { name: string } | null;
        lead_scores: { score: number } | null;
      }>;
      if (!rows.length) return ok("No contacted leads yet.", { ephemeral: true });
      const lines = rows.map(
        (r, i) =>
          `${i + 1}. **${r.games?.name ?? "Unknown"}** — \`${r.universe_id}\` · ${r.lead_scores?.score ?? "?"}/100 · by <@${r.contacted_by}>`,
      );
      return ok(`**📞 Contacted leads** (${rows.length})\n${lines.join("\n")}`.slice(0, 1900), { ephemeral: true });
    }

    case "ignored": {
      const rows = (await unwrap(
        await db()
          .from("ignored_leads")
          .select("universe_id, ignored_at, games(name)")
          .eq("guild_id", guild)
          .order("ignored_at", { ascending: false })
          .limit(20),
        "ignored",
      )) as unknown as Array<{ universe_id: number; games: { name: string } | null }>;
      if (!rows.length) return ok("Nothing ignored.", { ephemeral: true });
      const lines = rows.map((r, i) => `${i + 1}. **${r.games?.name ?? "Unknown"}** — \`${r.universe_id}\``);
      return ok(`**🙈 Ignored leads** (${rows.length})\n${lines.join("\n")}`.slice(0, 1900), { ephemeral: true });
    }

    case "search": {
      const term = String(opt(s.options, "name") ?? "").trim();
      if (!term) return ok("Provide a name fragment to search.", { ephemeral: true });
      const safe = term.replace(/[%_,()]/g, " ").trim();
      const games = (await unwrap(
        await db()
          .from("games")
          .select("universe_id")
          .ilike("name", `%${safe}%`)
          .limit(50),
        "search.games",
      )) as unknown as Array<{ universe_id: number }>;
      if (!games.length) return ok(`No leads match **${term}**.`, { ephemeral: true });
      const ids = games.map((g) => g.universe_id);
      const rows = (await unwrap(
        await db()
          .from("lead_scores")
          .select("universe_id, score, classification, games(name, current_ccu, icon_url, url, growth_7d)")
          .in("universe_id", ids)
          .order("score", { ascending: false })
          .limit(15),
        "search.scores",
      )) as unknown as LeadRow[];
      if (!rows.length) return ok(`Games match **${term}** but none are tracked leads yet.`, { ephemeral: true });
      return listEmbed(`Search "${term}"`, rows);
    }

    case "export": {
      const rows = (await unwrap(
        await db()
          .from("lead_scores")
          .select("universe_id, score, classification, confidence, explanation, games(name, current_ccu, total_visits, like_pct, creator_name)")
          .order("score", { ascending: false })
          .limit(1000),
        "export",
      )) as unknown as Array<{
        universe_id: number;
        score: number;
        classification: string;
        confidence: string;
        explanation: string;
        games: { name: string; current_ccu: number; total_visits: number; like_pct: number | null; creator_name: string | null } | null;
      }>;

      if (!rows.length) return ok("Nothing to export yet.", { ephemeral: true });

      const esc = (v: unknown) => {
        const s2 = v === null || v === undefined ? "" : String(v);
        return /[",\n]/.test(s2) ? `"${s2.replace(/"/g, '""')}"` : s2;
      };
      const header = "universe_id,name,score,classification,confidence,ccu,visits,like_pct,creator,explanation";
      const body = rows
        .map((r) =>
          [
            r.universe_id,
            esc(r.games?.name),
            r.score,
            r.classification,
            r.confidence,
            r.games?.current_ccu ?? 0,
            r.games?.total_visits ?? 0,
            r.games?.like_pct ?? "",
            esc(r.games?.creator_name),
            esc(r.explanation),
          ].join(","),
        )
        .join("\n");
      const csv = `${header}\n${body}`;
      const name = `roleads-leads-${new Date().toISOString().slice(0, 10)}.csv`;
      if (Buffer.byteLength(csv, "utf8") < 1900) {
        return { ephemeral: true, payload: { content: `\`\`\`csv\n${csv}\n\`\`\`` } };
      }
      return { ephemeral: true, payload: { content: `Exported **${rows.length}** leads.`, files: [{ name, data: Buffer.from(csv, "utf8") }] } };
    }

    default:
      return ok("Unknown subcommand. Use `/leads latest|top|saved|contacted|ignored|random|search|export`.", {
        ephemeral: true,
      });
  }
}

async function embedOne(universeId: number): Promise<HandlerOutcome> {
  const ctx = await loadContext(universeId);
  if (!ctx) return ok("Lead data unavailable.", { ephemeral: true });
  const score = scoreLead(ctx);
  const embed = buildLeadEmbed(ctx, score, { footerLabel: "Random Pick" }).toJSON();
  return { ephemeral: true, payload: { embeds: [embed] } };
}
