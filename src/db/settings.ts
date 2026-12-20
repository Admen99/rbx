import { db, unwrap } from "./client";
import type { GuildSettingsRow } from "../types";

export const DEFAULT_SETTINGS: Omit<GuildSettingsRow, "guild_id" | "updated_at"> = {
  all_leads_channel_id: null,
  hot_leads_channel_id: null,
  tiny_discords_channel_id: null,
  high_revenue_channel_id: null,
  trending_games_channel_id: null,
  saved_leads_channel_id: null,
  contacted_channel_id: null,
  scanner_logs_channel_id: null,
  summary_channel_id: null,
  min_ccu: 1000,
  max_ccu: 4999,
  scan_interval_minutes: 10,
  min_score: 0,
  min_revenue_monthly: 0,
  max_discord_ratio: null,
  require_discord: false,
  exclude_contacted: true,
  exclude_contacted_creators: false,
  hot_score_threshold: 80,
  tiny_ratio_threshold: 1,
  high_revenue_threshold: 10000,
  trending_growth_threshold: 25,
  scanner_enabled: true,
  daily_summary_enabled: true,
  staff_role_ids: [],
  revenue_per_player_hour: 0.01,
  revenue_per_player_hour_low: 0.006,
  revenue_per_player_hour_high: 0.016,
};

/** Fetch guild settings, creating defaults on first use. */
export async function getSettings(guildId: string): Promise<GuildSettingsRow> {
  const existing = await unwrap(
    await db().from("guild_settings").select("*").eq("guild_id", guildId).maybeSingle(),
    "getSettings",
  );
  if (existing) return existing as GuildSettingsRow;

  const created = await unwrap(
    await db()
      .from("guild_settings")
      .upsert({ guild_id: guildId, ...DEFAULT_SETTINGS }, { onConflict: "guild_id" })
      .select("*")
      .single(),
    "getSettings.create",
  );
  return created as GuildSettingsRow;
}

export async function updateSettings(
  guildId: string,
  patch: Partial<Omit<GuildSettingsRow, "guild_id" | "updated_at">>,
): Promise<GuildSettingsRow> {
  await getSettings(guildId); // ensure row
  const data = await unwrap(
    await db()
      .from("guild_settings")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("guild_id", guildId)
      .select("*")
      .single(),
    "updateSettings",
  );
  return data as GuildSettingsRow;
}

export async function resetSettings(guildId: string): Promise<GuildSettingsRow> {
  const data = await unwrap(
    await db()
      .from("guild_settings")
      .update({ ...DEFAULT_SETTINGS, updated_at: new Date().toISOString() })
      .eq("guild_id", guildId)
      .select("*")
      .single(),
    "resetSettings",
  );
  return data as GuildSettingsRow;
}

/** All guilds that have a leads channel configured. */
export async function activeGuilds(): Promise<GuildSettingsRow[]> {
  return (await unwrap(
    await db()
      .from("guild_settings")
      .select("*")
      .or("all_leads_channel_id.not.is.null,scanner_logs_channel_id.not.is.null"),
    "activeGuilds",
  )) as GuildSettingsRow[];
}

/**
 * The CCU band covering every active guild (union of per-guild ranges),
 * falling back to the default 1000–4999 when no guild is configured.
 * Single source of truth for the scanner's range gate.
 */
export async function unionRangeBounds(): Promise<{ min: number; max: number }> {
  const guilds = await activeGuilds().catch(() => [] as GuildSettingsRow[]);
  if (!guilds.length) return { min: 1000, max: 4999 };
  return {
    min: Math.min(...guilds.map((g) => g.min_ccu)),
    max: Math.max(...guilds.map((g) => g.max_ccu)),
  };
}
