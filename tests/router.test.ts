import { describe, it, expect } from "vitest";
import { decideRoutes, qualifies } from "../src/discord/router";
import type { GuildSettingsRow, LeadContext, ScoreResult } from "../src/types";

function settings(patch: Partial<GuildSettingsRow> = {}): GuildSettingsRow {
  return {
    guild_id: "g1",
    all_leads_channel_id: "100",
    hot_leads_channel_id: "200",
    tiny_discords_channel_id: "300",
    high_revenue_channel_id: "400",
    trending_games_channel_id: "500",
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
    updated_at: "2026-12-20T00:00:00Z",
    ...patch,
  };
}

function ctx(patch: Partial<LeadContext> = {}): LeadContext {
  const base: LeadContext = {
    game: {
      universe_id: 1,
      root_place_id: 1,
      name: "G",
      description: "",
      url: null,
      icon_url: null,
      genre: null,
      current_ccu: 2000,
      avg_ccu_24h: 2000,
      peak_ccu_24h: 2000,
      growth_7d: 30,
      total_visits: 1000,
      favorites: 10,
      up_votes: 90,
      down_votes: 10,
      like_pct: 90,
      roblox_created_at: null,
      roblox_updated_at: null,
      creator_id: 7,
      creator_type: "User",
      creator_name: "c",
      discovery_source: "test",
      first_seen_at: "2026-12-20T00:00:00Z",
      last_refreshed_at: null,
      enriched_at: null,
      in_ccu_range: true,
      last_in_range_at: null,
      is_active: true,
    },
    creator: null,
    discord: {
      serverId: "s",
      serverName: "S",
      serverIcon: null,
      memberCount: 500,
      onlineCount: 50,
      inviteCode: "x",
      inviteUrl: "https://discord.gg/x",
      isValid: true,
      source: "game_description",
      sharedGames: 0,
    },
    revenue: {
      provider: "test",
      isModel: false,
      dailyLow: 100,
      dailyPoint: 120,
      dailyHigh: 150,
      monthlyLow: 3000,
      monthlyPoint: 3600,
      monthlyHigh: 4500,
      confidence: "Medium",
      methodology: "t",
    },
    warnings: [],
    ...patch,
  };
  return base;
}

function score(patch: Partial<ScoreResult> = {}): ScoreResult {
  return {
    score: 85,
    classification: "Excellent",
    breakdown: [],
    explanation: "Test.",
    confidence: "High",
    missing: [],
    ...patch,
  };
}

describe("qualifies gate", () => {
  it("accepts a game inside all default gates", () => {
    expect(qualifies(settings(), ctx(), score()).ok).toBe(true);
  });

  it("rejects below min CCU", () => {
    const c = ctx();
    c.game.current_ccu = 999;
    const r = qualifies(settings(), c, score());
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("CCU");
  });

  it("rejects above max CCU", () => {
    const c = ctx();
    c.game.current_ccu = 5000;
    expect(qualifies(settings(), c, score()).ok).toBe(false);
  });

  it("rejects below min score", () => {
    expect(qualifies(settings({ min_score: 90 }), ctx(), score({ score: 85 })).ok).toBe(false);
  });

  it("rejects below min revenue", () => {
    expect(qualifies(settings({ min_revenue_monthly: 5000 }), ctx(), score()).ok).toBe(false);
  });

  it("rejects missing discord when required", () => {
    expect(qualifies(settings({ require_discord: true }), ctx({ discord: null }), score()).ok).toBe(false);
  });

  it("rejects ratio above configured cap", () => {
    // 5000 members / 2000 CCU = 2.5x
    const c = ctx();
    c.discord!.memberCount = 5000;
    expect(qualifies(settings({ max_discord_ratio: 2 }), c, score()).ok).toBe(false);
    expect(qualifies(settings({ max_discord_ratio: 3 }), c, score()).ok).toBe(true);
  });
});

describe("decideRoutes", () => {
  it("always routes to all-leads when configured", () => {
    const routes = decideRoutes(settings(), ctx(), score({ score: 50 }));
    expect(routes.map((r) => r.channelKey)).toContain("all_leads");
    expect(routes.map((r) => r.channelKey)).not.toContain("hot_leads");
  });

  it("routes hot leads at threshold", () => {
    const routes = decideRoutes(settings(), ctx(), score({ score: 80 }));
    expect(routes.map((r) => r.channelKey)).toContain("hot_leads");
  });

  it("routes tiny discords below 1x", () => {
    const routes = decideRoutes(settings(), ctx(), score()); // 500/2000 = 0.25x
    expect(routes.map((r) => r.channelKey)).toContain("tiny_discords");
  });

  it("routes high revenue at threshold", () => {
    const c = ctx();
    c.revenue!.monthlyPoint = 12000;
    const routes = decideRoutes(settings(), c, score());
    expect(routes.map((r) => r.channelKey)).toContain("high_revenue");
  });

  it("routes trending games above growth threshold", () => {
    const routes = decideRoutes(settings(), ctx(), score()); // growth 30 > 25
    expect(routes.map((r) => r.channelKey)).toContain("trending_games");
  });

  it("skips channels that are not configured", () => {
    const routes = decideRoutes(
      settings({ hot_leads_channel_id: null, tiny_discords_channel_id: null, high_revenue_channel_id: null, trending_games_channel_id: null }),
      ctx(),
      score({ score: 99 }),
    );
    expect(routes.map((r) => r.channelKey)).toEqual(["all_leads"]);
  });

  it("respects custom thresholds", () => {
    const c = ctx();
    c.revenue!.monthlyPoint = 9000;
    const routes = decideRoutes(settings({ high_revenue_threshold: 10000 }), c, score());
    expect(routes.map((r) => r.channelKey)).not.toContain("high_revenue");
  });
});
