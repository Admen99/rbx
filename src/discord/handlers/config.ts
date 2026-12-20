/** /config … — all configuration commands (admin/staff only). */

import type { APIInteraction } from "discord.js";
import { requireStaff, ok, guildIdOf, updateSettings, resetSettings, getSettings } from "./common";
import type { HandlerOutcome } from "./types";

type Opt = { name: string; value?: unknown };

function sub(interaction: APIInteraction): { name: string; options: Opt[] } {
  const data = interaction.data as { options?: Array<{ name: string; options?: Opt[] }> };
  const s = data.options?.[0];
  return { name: s?.name ?? "view", options: s?.options ?? [] };
}

function opt(options: Opt[], name: string): unknown {
  return options.find((o) => o.name === name)?.value;
}

const CHANNEL_KEYS = new Set([
  "all_leads",
  "hot_leads",
  "tiny_discords",
  "high_revenue",
  "trending_games",
  "saved_leads",
  "contacted",
  "scanner_logs",
  "summary",
]);

const CHANNEL_COLUMNS: Record<string, string> = {
  all_leads: "all_leads_channel_id",
  hot_leads: "hot_leads_channel_id",
  tiny_discords: "tiny_discords_channel_id",
  high_revenue: "high_revenue_channel_id",
  trending_games: "trending_games_channel_id",
  saved_leads: "saved_leads_channel_id",
  contacted: "contacted_channel_id",
  scanner_logs: "scanner_logs_channel_id",
  summary: "summary_channel_id",
};

const CHANNEL_LABELS: Record<string, string> = {
  all_leads: "#all-leads",
  hot_leads: "#hot-leads",
  tiny_discords: "#tiny-discords",
  high_revenue: "#high-revenue",
  trending_games: "#trending-games",
  saved_leads: "#saved-leads",
  contacted: "#contacted",
  scanner_logs: "#scanner-logs",
  summary: "#daily-summary",
};

export async function handleConfig(interaction: APIInteraction): Promise<HandlerOutcome> {
  const staff = await requireStaff(interaction);
  if (!staff.ok) return ok(`⛔ ${staff.error}`);
  const s = sub(interaction);
  const guild = guildIdOf(interaction)!;

  switch (s.name) {
    case "channel": {
      const type = String(opt(s.options, "type") ?? "");
      const channel = opt(s.options, "channel") as string | undefined;
      if (!CHANNEL_KEYS.has(type) || !channel || !CHANNEL_COLUMNS[type]) {
        return ok("Unknown channel type.");
      }
      await updateSettings(guild, { [CHANNEL_COLUMNS[type]]: channel } as never);
      return ok(`✅ ${CHANNEL_LABELS[type]} routing set to <#${channel}>.`);
    }
    case "min-ccu": {
      const value = Number(opt(s.options, "value"));
      if (!Number.isFinite(value) || value < 0) return ok("Provide a non-negative integer.");
      await updateSettings(guild, { min_ccu: Math.round(value) });
      return ok(`✅ Minimum CCU set to **${Math.round(value).toLocaleString("en-US")}**.`);
    }
    case "max-ccu": {
      const value = Number(opt(s.options, "value"));
      if (!Number.isFinite(value) || value < 0) return ok("Provide a non-negative integer.");
      await updateSettings(guild, { max_ccu: Math.round(value) });
      return ok(`✅ Maximum CCU set to **${Math.round(value).toLocaleString("en-US")}**.`);
    }
    case "interval": {
      const value = Number(opt(s.options, "minutes"));
      if (!Number.isFinite(value) || value < 2 || value > 120) return ok("Interval must be 2–120 minutes.");
      await updateSettings(guild, { scan_interval_minutes: Math.round(value) });
      return ok(
        `✅ Scan interval set to **${Math.round(value)} minutes** (the scanner honours the fastest configured server).`,
      );
    }
    case "min-score": {
      const value = Number(opt(s.options, "value"));
      if (!Number.isFinite(value) || value < 0 || value > 100) return ok("Score must be 0–100.");
      await updateSettings(guild, { min_score: Math.round(value) });
      return ok(`✅ Minimum lead score set to **${Math.round(value)}/100**.`);
    }
    case "min-revenue": {
      const value = Number(opt(s.options, "value"));
      if (!Number.isFinite(value) || value < 0) return ok("Provide a non-negative USD amount.");
      await updateSettings(guild, { min_revenue_monthly: value });
      return ok(`✅ Minimum estimated monthly revenue set to **$${value.toLocaleString("en-US")}**.`);
    }
    case "max-discord": {
      const value = Number(opt(s.options, "value"));
      if (!Number.isFinite(value) || value < 0) return ok("Provide a non-negative ratio (0 disables the cap).");
      await updateSettings(guild, { max_discord_ratio: value === 0 ? null : value });
      return ok(value === 0 ? "✅ Discord ratio cap disabled." : `✅ Maximum Discord-to-CCU ratio set to **${value}x**.`);
    }
    case "require-discord": {
      const enabled = Boolean(opt(s.options, "enabled"));
      await updateSettings(guild, { require_discord: enabled });
      return ok(`✅ Require Discord: **${enabled ? "on" : "off"}**.`);
    }
    case "exclude-contacted": {
      const enabled = Boolean(opt(s.options, "enabled"));
      await updateSettings(guild, { exclude_contacted: enabled });
      return ok(`✅ Exclude contacted leads: **${enabled ? "on" : "off"}**.`);
    }
    case "exclude-contacted-creators": {
      const enabled = Boolean(opt(s.options, "enabled"));
      await updateSettings(guild, { exclude_contacted_creators: enabled });
      return ok(`✅ Exclude previously contacted creators: **${enabled ? "on" : "off"}**.`);
    }
    case "staff-roles": {
      const roles = opt(s.options, "roles") as string[] | undefined;
      if (!Array.isArray(roles)) return ok("Provide one or more roles.");
      await updateSettings(guild, { staff_role_ids: roles });
      return ok(`✅ Staff roles updated (${roles.length} role${roles.length === 1 ? "" : "s"}).`);
    }
    case "reset": {
      const fresh = await resetSettings(guild);
      const shown = view(fresh);
      shown.payload.content = `♻️ Configuration reset to defaults.\n\n${shown.payload.content ?? ""}`;
      return shown;
    }
    case "view":
    default: {
      const current = await getSettings(guild);
      return view(current);
    }
  }
}

function view(g: {
  min_ccu: number;
  max_ccu: number;
  scan_interval_minutes: number;
  min_score: number;
  min_revenue_monthly: number;
  max_discord_ratio: number | null;
  require_discord: boolean;
  exclude_contacted: boolean;
  exclude_contacted_creators: boolean;
  scanner_enabled: boolean;
  hot_score_threshold: number;
  tiny_ratio_threshold: number;
  high_revenue_threshold: number;
  trending_growth_threshold: number;
  staff_role_ids: string[];
  all_leads_channel_id: string | null;
  hot_leads_channel_id: string | null;
  tiny_discords_channel_id: string | null;
  high_revenue_channel_id: string | null;
  trending_games_channel_id: string | null;
  saved_leads_channel_id: string | null;
  contacted_channel_id: string | null;
  scanner_logs_channel_id: string | null;
  summary_channel_id: string | null;
}): HandlerOutcome {
  const ch = (id: string | null) => (id ? `<#${id}>` : "—");
  return ok(
    [
      "**⚙️ RoLeads configuration**",
      `Scanner: **${g.scanner_enabled ? "🟢 running" : "⏸️ paused"}**`,
      "",
      "**Filters**",
      `CCU range: **${g.min_ccu.toLocaleString("en-US")} – ${g.max_ccu.toLocaleString("en-US")}**`,
      `Scan interval: **${g.scan_interval_minutes} min**`,
      `Min score: **${g.min_score}/100** · Min revenue: **$${Number(g.min_revenue_monthly).toLocaleString("en-US")}/mo**`,
      `Max Discord ratio: **${g.max_discord_ratio === null ? "unlimited" : `${g.max_discord_ratio}x`}**`,
      `Require Discord: **${g.require_discord ? "on" : "off"}** · Exclude contacted: **${g.exclude_contacted ? "on" : "off"}**`,
      `Exclude contacted creators: **${g.exclude_contacted_creators ? "on" : "off"}**`,
      "",
      "**Routing thresholds**",
      `Hot ≥ **${g.hot_score_threshold}** · Tiny Discord < **${g.tiny_ratio_threshold}x**`,
      `High revenue ≥ **$${Number(g.high_revenue_threshold).toLocaleString("en-US")}/mo** · Trending > **${g.trending_growth_threshold}%/wk**`,
      "",
      "**Channels**",
      `all-leads: ${ch(g.all_leads_channel_id)} · hot-leads: ${ch(g.hot_leads_channel_id)} · tiny-discords: ${ch(g.tiny_discords_channel_id)}`,
      `high-revenue: ${ch(g.high_revenue_channel_id)} · trending: ${ch(g.trending_games_channel_id)}`,
      `saved: ${ch(g.saved_leads_channel_id)} · contacted: ${ch(g.contacted_channel_id)}`,
      `logs: ${ch(g.scanner_logs_channel_id)} · summary: ${ch(g.summary_channel_id)}`,
      "",
      `Staff roles: ${g.staff_role_ids.length ? g.staff_role_ids.map((r) => `<@&${r}>`).join(" ") : "— (admins only)"}`,
    ].join("\n"),
    { ephemeral: true },
  );
}
