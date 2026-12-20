/** Shared domain types for RoLeads. */

export type CreatorType = "User" | "Group" | "Team";

export type DiscordLinkSource =
  | "game_social_links"
  | "game_description"
  | "group_social_links"
  | "group_description";

export interface GameRow {
  universe_id: number;
  root_place_id: number | null;
  name: string;
  description: string;
  url: string | null;
  icon_url: string | null;
  genre: string | null;
  current_ccu: number;
  avg_ccu_24h: number | null;
  peak_ccu_24h: number | null;
  growth_7d: number | null;
  total_visits: number;
  favorites: number;
  up_votes: number | null;
  down_votes: number | null;
  like_pct: number | null;
  roblox_created_at: string | null;
  roblox_updated_at: string | null;
  creator_id: number;
  creator_type: CreatorType;
  creator_name: string | null;
  discovery_source: string | null;
  first_seen_at: string;
  last_refreshed_at: string | null;
  enriched_at: string | null;
  in_ccu_range: boolean;
  last_in_range_at: string | null;
  is_active: boolean;
}

/** Raw game payload returned by games.roblox.com/v1/games. */
export interface RobloxGame {
  id: number;
  rootPlaceId: number;
  name: string;
  description: string;
  creator: { id: number; name: string; type: CreatorType };
  playing: number;
  visits: number;
  favoritedCount?: number;
  created: string;
  updated: string;
  genre?: string;
  totalUpVotes?: number;
  totalDownVotes?: number;
  price?: number | null;
}

export interface CreatorRow {
  creator_id: number;
  creator_type: CreatorType;
  name: string | null;
  description: string | null;
  member_count: number | null;
  icon_url: string | null;
  url: string | null;
  other_discovered_games: number;
  last_refreshed_at: string | null;
}

export interface RevenueEstimate {
  provider: string;
  isModel: boolean;
  dailyLow: number | null;
  dailyPoint: number | null;
  dailyHigh: number | null;
  monthlyLow: number | null;
  monthlyPoint: number | null;
  monthlyHigh: number | null;
  confidence: "High" | "Medium" | "Low";
  methodology: string;
}

export interface DiscordInviteInfo {
  code: string;
  url: string;
  serverId: string | null;
  serverName: string | null;
  serverIcon: string | null;
  memberCount: number | null;
  onlineCount: number | null;
  isValid: boolean;
  expired: boolean;
  /** True when the invite exists but validation was inconclusive (rate limit/network). */
  unverified?: boolean;
  source: DiscordLinkSource;
}

export interface ScoreComponent {
  key: string;
  label: string;
  points: number;
  max: number;
  detail: string;
  available: boolean;
}

export type ClassificationName =
  | "Exceptional"
  | "Excellent"
  | "Good"
  | "Promising"
  | "Average"
  | "Low Priority";

export interface ScoreResult {
  score: number;
  classification: ClassificationName;
  breakdown: ScoreComponent[];
  explanation: string;
  confidence: "High" | "Medium" | "Low";
  missing: string[];
}

export interface LeadContext {
  game: GameRow;
  creator: CreatorRow | null;
  discord:
    | {
        serverId: string;
        serverName: string | null;
        serverIcon: string | null;
        memberCount: number | null;
        onlineCount: number | null;
        inviteCode: string;
        inviteUrl: string;
        isValid: boolean;
        expired?: boolean;
        unverified?: boolean;
        source: DiscordLinkSource;
        sharedGames: number;
      }
    | null;
  revenue: RevenueEstimate | null;
  warnings: string[];
}

export interface GuildSettingsRow {
  guild_id: string;
  all_leads_channel_id: string | null;
  hot_leads_channel_id: string | null;
  tiny_discords_channel_id: string | null;
  high_revenue_channel_id: string | null;
  trending_games_channel_id: string | null;
  saved_leads_channel_id: string | null;
  contacted_channel_id: string | null;
  scanner_logs_channel_id: string | null;
  summary_channel_id: string | null;
  min_ccu: number;
  max_ccu: number;
  scan_interval_minutes: number;
  min_score: number;
  min_revenue_monthly: number;
  max_discord_ratio: number | null;
  require_discord: boolean;
  exclude_contacted: boolean;
  exclude_contacted_creators: boolean;
  hot_score_threshold: number;
  tiny_ratio_threshold: number;
  high_revenue_threshold: number;
  trending_growth_threshold: number;
  scanner_enabled: boolean;
  daily_summary_enabled: boolean;
  staff_role_ids: string[];
  revenue_per_player_hour: number;
  revenue_per_player_hour_low: number;
  revenue_per_player_hour_high: number;
  updated_at: string;
}

export interface JobRow {
  id: number;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

export type ChannelKey =
  | "all_leads"
  | "hot_leads"
  | "tiny_discords"
  | "high_revenue"
  | "trending_games"
  | "saved_leads"
  | "contacted"
  | "scanner_logs";
