import { describe, it, expect } from "vitest";
import { buildLeadEmbed, buildStatusEmbed, buildSummaryEmbed } from "../src/discord/embeds";
import { CLASSIFICATION_COLORS, classify } from "../src/scoring/engine";
import { leadActionRows, buttonId, parseButtonId } from "../src/discord/components";
import type { LeadContext, ScoreResult } from "../src/types";
import { truncate, formatMoneyRange, formatCompactNumber, pct } from "../src/util/format";

function ctx(): LeadContext {
  return {
    game: {
      universe_id: 10773885180,
      root_place_id: 123,
      name: "Trade To Be Rich",
      description: "A".repeat(300),
      url: "https://www.roblox.com/games/123",
      icon_url: "https://example.com/icon.png",
      genre: null,
      current_ccu: 2847,
      avg_ccu_24h: 2800,
      peak_ccu_24h: 3100,
      growth_7d: 18.4,
      total_visits: 84_200_000,
      favorites: 100_000,
      up_votes: 90_000,
      down_votes: 5_500,
      like_pct: 94.2,
      roblox_created_at: null,
      roblox_updated_at: null,
      creator_id: 1,
      creator_type: "Group",
      creator_name: "TradingFinalBoss",
      discovery_source: "test",
      first_seen_at: "2026-12-20T00:00:00Z",
      last_refreshed_at: null,
      enriched_at: null,
      in_ccu_range: true,
      last_in_range_at: null,
      is_active: true,
    },
    creator: {
      creator_id: 1,
      creator_type: "Group",
      name: "TradingFinalBoss",
      description: null,
      member_count: 38291,
      icon_url: "https://example.com/creator.png",
      url: "https://www.roblox.com/groups/1/",
      other_discovered_games: 4,
      last_refreshed_at: null,
    },
    discord: {
      serverId: "555",
      serverName: "Baron Games",
      serverIcon: null,
      memberCount: 2319,
      onlineCount: 283,
      inviteCode: "baron",
      inviteUrl: "https://discord.gg/baron",
      isValid: true,
      source: "game_social_links",
      sharedGames: 2,
    },
    revenue: {
      provider: "rostats",
      isModel: false,
      dailyLow: 240,
      dailyPoint: 300,
      dailyHigh: 480,
      monthlyLow: 7200,
      monthlyPoint: 10000,
      monthlyHigh: 14400,
      confidence: "Medium",
      methodology: "RoStats estimate.",
    },
    warnings: ["Previously contacted creator."],
  };
}

function score(): ScoreResult {
  return {
    score: 87,
    classification: "Excellent",
    breakdown: [],
    explanation: "Strong revenue, tiny Discord, positive growth.",
    confidence: "High",
    missing: [],
  };
}

describe("lead embed", () => {
  const embed = buildLeadEmbed(ctx(), score(), { footerLabel: "Newly Discovered", durationMs: 2440 });

  it("matches the reference structure", () => {
    const data = embed.toJSON();
    expect(data.author?.name).toBe("Trade To Be Rich");
    expect(data.author?.icon_url).toBe("https://example.com/creator.png");
    expect(data.title).toBe("Trade To Be Rich");
    expect(data.url).toContain("/games/123");
    expect(data.thumbnail?.url).toBe("https://example.com/icon.png");
    // description truncated to 200 chars
    expect(data.description!.length).toBeLessThanOrEqual(200);
    expect(data.footer?.text).toBe("RoLeads • Newly Discovered • 2.44s");
  });

  it("uses the classification colour", () => {
    expect(embed.toJSON().color).toBe(CLASSIFICATION_COLORS.Excellent);
    expect(embed.toJSON().color).toBe(0x10b981);
  });

  it("contains all reference fields with emoji labels", () => {
    const names = embed.toJSON().fields!.map((f) => f.name);
    expect(names).toEqual([
      "🎯 Lead Score",
      "🎮 Players",
      "💰 Est. Revenue",
      "📊 Statistics",
      "👥 Creator",
      "💬 Discord",
      "🆔 Universe ID",
    ]);
  });

  it("renders the score, players, revenue and discord values", () => {
    const fields = Object.fromEntries(embed.toJSON().fields!.map((f) => [f.name, f.value]));
    expect(fields["🎯 Lead Score"]).toContain("87/100 — Excellent");
    expect(fields["🎯 Lead Score"]).toContain("Strong revenue, tiny Discord, positive growth.");
    expect(fields["🎮 Players"]).toContain("2,847 CCU");
    expect(fields["🎮 Players"]).toContain("+18.4%");
    expect(fields["💰 Est. Revenue"]).toContain("$7,200–$14,400/month");
    expect(fields["💰 Est. Revenue"]).toContain("Confidence: Medium");
    expect(fields["📊 Statistics"]).toContain("84.2M Visits");
    expect(fields["📊 Statistics"]).toContain("94.2% Rating");
    expect(fields["👥 Creator"]).toContain("TradingFinalBoss (Group)");
    expect(fields["👥 Creator"]).toContain("38,291 Members");
    expect(fields["💬 Discord"]).toContain("Baron Games");
    expect(fields["💬 Discord"]).toContain("283 Online");
    expect(fields["💬 Discord"]).toContain("0.83x Discord-to-CCU Ratio");
    expect(fields["🆔 Universe ID"]).toBe("10773885180");
  });

  it("shows Unavailable revenue instead of fabricating numbers", () => {
    const c = ctx();
    c.revenue = null;
    const e = buildLeadEmbed(c, score()).toJSON();
    const rev = e.fields!.find((f) => f.name === "💰 Est. Revenue")!;
    expect(rev.value).toContain("Unavailable");
  });

  it("shows growth pending when history is missing", () => {
    const c = ctx();
    c.game.growth_7d = null;
    const e = buildLeadEmbed(c, score()).toJSON();
    const players = e.fields!.find((f) => f.name === "🎮 Players")!;
    expect(players.value).toContain("growth pending history");
    expect(players.value).not.toContain("weekly");
  });
});

describe("classification colours", () => {
  it("maps each band to its colour", () => {
    expect(classify(92)).toBe("Exceptional");
    expect(CLASSIFICATION_COLORS.Exceptional).toBe(0xa855f7); // purple
    expect(CLASSIFICATION_COLORS.Excellent).toBe(0x10b981); // emerald
    expect(CLASSIFICATION_COLORS.Good).toBe(0x22c55e); // green
    expect(CLASSIFICATION_COLORS.Promising).toBe(0x3b82f6); // blue
    expect(CLASSIFICATION_COLORS.Average).toBe(0xf97316); // orange
    expect(classify(10)).toBe("Low Priority");
    expect(CLASSIFICATION_COLORS["Low Priority"]).toBe(0xef4444); // red
  });
});

describe("button rows", () => {
  const rows = leadActionRows(ctx(), { contacted: false, saved: false, ignored: false });

  it("row 1 = three link buttons", () => {
    const comps = rows[0].toJSON().components!;
    expect(comps).toHaveLength(3);
    expect(comps.map((c) => c.label)).toEqual(["Join Discord", "Play Roblox", "Owner Profile"]);
    expect(comps.every((c) => c.style === 5)).toBe(true); // Link
    expect(comps[0].url).toBe("https://discord.gg/baron");
  });

  it("row 2 = five action buttons", () => {
    const comps = rows[1].toJSON().components!;
    expect(comps).toHaveLength(5);
    expect(comps.map((c) => c.label)).toEqual([
      "Mark Contacted",
      "Save",
      "Ignore",
      "Refresh",
      "Details",
    ]);
  });

  it("contacted state flips to green 'Contacted ✓' and disables", () => {
    const r = leadActionRows(ctx(), { contacted: true, saved: false, ignored: false });
    const first = r[1].toJSON().components![0];
    expect(first.label).toBe("Contacted ✓");
    expect(first.style).toBe(3); // Success
    expect(first.disabled).toBe(true);
  });

  it("button ids round-trip", () => {
    expect(buttonId("refresh", 42)).toBe("rl:refresh:42");
    expect(parseButtonId("rl:refresh:42")).toEqual({ action: "refresh", universeId: 42 });
    expect(parseButtonId("nope")).toBeNull();
    expect(parseButtonId("rl:x:abc")).toBeNull();
  });
});

describe("status & summary embeds", () => {
  it("status embed renders live stats", () => {
    const e = buildStatusEmbed({
      gamesDiscovered: 12481,
      gamesMonitored: 1284,
      qualifiedLeads: 347,
      newLeadsToday: 38,
      hotLeads: 12,
      discordRate: 0.824,
      revenueCoverage: 0.671,
      lastScanAt: new Date(Date.now() - 120_000).toISOString(),
      nextScanInSeconds: 480,
      failedRequests24h: 3,
      pendingJobs: 24,
    }).toJSON();
    expect(e.title).toContain("Scanner Online");
    const f = Object.fromEntries(e.fields!.map((x) => [x.name, x.value]));
    expect(f["Games discovered"]).toBe("12,481");
    expect(f["Discord discovery rate"]).toBe("82.4%");
    expect(f["Revenue coverage"]).toBe("67.1%");
    expect(f["Failed requests (24h)"]).toBe("3");
    expect(f["Pending jobs"]).toBe("24");
    expect(f["Next scan"]).toContain("min");
  });

  it("summary embed lists top 5", () => {
    const e = buildSummaryEmbed({
      scanned: 500,
      newlyDiscovered: 42,
      qualified: 9,
      hot: 3,
      discordsDiscovered: 7,
      avgScore: 66.5,
      contactedToday: 2,
      health: "🟢 Healthy",
      top5: [
        { name: "Alpha", score: 92, universeId: 1 },
        { name: "Beta", score: 88, universeId: 2 },
      ],
    }).toJSON();
    const top = e.fields!.find((x) => x.name.includes("Top 5"))!;
    expect(top.value).toContain("Alpha");
    expect(top.value).toContain("92/100");
  });
});

describe("formatters", () => {
  it("truncates with ellipsis", () => {
    expect(truncate("hello", 10)).toBe("hello");
    expect(truncate("a".repeat(300), 200).length).toBe(200);
    expect(truncate("a".repeat(300), 200).endsWith("…")).toBe(true);
    expect(truncate(null as unknown as string, 10)).toBe("");
  });

  it("formats money ranges", () => {
    expect(formatMoneyRange(7200, 14400)).toBe("$7,200–$14,400");
    expect(formatMoneyRange(null, 1)).toBe("Unavailable");
  });

  it("formats compact numbers", () => {
    expect(formatCompactNumber(84_200_000)).toBe("84.2M");
    expect(formatCompactNumber(2319)).toBe("2.3K");
    expect(formatCompactNumber(null)).toBe("—");
  });

  it("formats percentages", () => {
    expect(pct(18.4)).toBe("+18.4%");
    expect(pct(-3)).toBe("-3.0%");
    expect(pct(null)).toBe("—");
  });
});
