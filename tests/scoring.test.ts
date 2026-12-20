import { describe, it, expect } from "vitest";
import { scoreLead, classify, CLASSIFICATION_COLORS, computeDiscordRatio } from "../src/scoring/engine";
import type { LeadContext } from "../src/types";

function baseCtx(overrides: Partial<LeadContext> = {}): LeadContext {
  return {
    game: {
      universe_id: 1001,
      root_place_id: 1001,
      name: "Test Game",
      description: "desc",
      url: "https://www.roblox.com/games/1001",
      icon_url: null,
      genre: "Simulation",
      current_ccu: 2500,
      avg_ccu_24h: 2500,
      peak_ccu_24h: 3000,
      growth_7d: 18.4,
      total_visits: 84_200_000,
      favorites: 500_000,
      up_votes: 900_000,
      down_votes: 55_000,
      like_pct: 94.2,
      roblox_created_at: "2020-01-01T00:00:00Z",
      roblox_updated_at: "2026-12-01T00:00:00Z",
      creator_id: 42,
      creator_type: "Group",
      creator_name: "TestCreator",
      discovery_source: "explore:top-playing-now",
      first_seen_at: "2026-12-19T00:00:00Z",
      last_refreshed_at: "2026-12-20T00:00:00Z",
      enriched_at: "2026-12-20T00:00:00Z",
      in_ccu_range: true,
      last_in_range_at: "2026-12-20T00:00:00Z",
      is_active: true,
    },
    creator: {
      creator_id: 42,
      creator_type: "Group",
      name: "TestCreator",
      description: null,
      member_count: 10_000,
      icon_url: null,
      url: "https://www.roblox.com/groups/42/",
      other_discovered_games: 2,
      last_refreshed_at: null,
    },
    discord: {
      serverId: "999",
      serverName: "Test Server",
      serverIcon: null,
      memberCount: 2000,
      onlineCount: 200,
      inviteCode: "abc123",
      inviteUrl: "https://discord.gg/abc123",
      isValid: true,
      source: "game_description",
      sharedGames: 0,
    },
    revenue: {
      provider: "player_hours_model",
      isModel: true,
      dailyLow: 200,
      dailyPoint: 300,
      dailyHigh: 480,
      monthlyLow: 6000,
      monthlyPoint: 9000,
      monthlyHigh: 14400,
      confidence: "Low",
      methodology: "test",
    },
    warnings: [],
    ...overrides,
  };
}

function points(ctx: LeadContext, key: string): number {
  const r = scoreLead(ctx);
  const c = r.breakdown.find((b) => b.key === key);
  expect(c, `component ${key} exists`).toBeTruthy();
  return c!.points;
}

describe("revenue points (30)", () => {
  const cases: Array<[number, number]> = [
    [35_000, 30],
    [30_000, 30],
    [29_999, 27],
    [15_000, 27],
    [14_999, 24],
    [10_000, 24],
    [9_999, 20],
    [5_000, 20],
    [4_999, 15],
    [2_500, 15],
    [2_499, 10],
    [1_000, 10],
    [999, 5],
    [0, 5],
  ];
  for (const [monthly, expected] of cases) {
    it(`$${monthly}/mo → ${expected} pts`, () => {
      const ctx = baseCtx();
      ctx.revenue!.monthlyPoint = monthly;
      expect(points(ctx, "revenue")).toBe(expected);
    });
  }

  it("missing revenue scores 0 and is flagged", () => {
    const ctx = baseCtx({ revenue: null });
    const r = scoreLead(ctx);
    expect(r.breakdown.find((b) => b.key === "revenue")!.available).toBe(false);
    expect(r.missing).toContain("revenue");
  });
});

describe("discord ratio points (30)", () => {
  const cases: Array<[number, number]> = [
    [0.4, 30],
    [0.5, 28],
    [0.99, 28],
    [1.0, 25],
    [1.99, 25],
    [2.0, 20],
    [3.99, 20],
    [4.0, 15],
    [6.99, 15],
    [7.0, 10],
    [9.99, 10],
    [10.0, 5],
    [19.99, 5],
    [20.0, 0],
    [50.0, 0],
  ];
  for (const [ratio, expected] of cases) {
    it(`ratio ${ratio}x → ${expected} pts`, () => {
      const ctx = baseCtx();
      ctx.discord!.memberCount = Math.round(ratio * ctx.game.avg_ccu_24h!);
      expect(points(ctx, "discord_ratio")).toBe(expected);
    });
  }

  it("missing Discord data never earns tiny-community points", () => {
    const ctx = baseCtx({ discord: null });
    const r = scoreLead(ctx);
    expect(r.breakdown.find((b) => b.key === "discord_ratio")!.points).toBe(0);
    expect(r.breakdown.find((b) => b.key === "discord_ratio")!.available).toBe(false);
    expect(r.breakdown.find((b) => b.key === "discord_access")!.points).toBe(0);
    expect(r.missing).toContain("discord_ratio");
  });

  it("ratio uses current CCU as provisional fallback", () => {
    const ctx = baseCtx();
    ctx.game.avg_ccu_24h = null;
    const { ratio, provisional } = computeDiscordRatio(ctx);
    expect(provisional).toBe(true);
    expect(ratio).toBeCloseTo(2000 / 2500, 5);
  });
});

describe("ccu points (15)", () => {
  const cases: Array<[number, number]> = [
    [4500, 15],
    [4000, 15],
    [3999, 13],
    [3000, 13],
    [2999, 11],
    [2000, 11],
    [1999, 9],
    [1500, 9],
    [1499, 7],
    [1000, 7],
    [999, 0],
  ];
  for (const [ccu, expected] of cases) {
    it(`${ccu} CCU → ${expected} pts`, () => {
      const ctx = baseCtx();
      ctx.game.current_ccu = ccu;
      expect(points(ctx, "ccu")).toBe(expected);
    });
  }
});

describe("growth points (15)", () => {
  const cases: Array<[number, number]> = [
    [60, 15],
    [50, 15],
    [49.9, 13],
    [25, 13],
    [24.9, 10],
    [10, 10],
    [9.9, 7],
    [0, 7],
    [-0.1, 4],
    [-10, 4],
    [-10.1, 0],
    [-40, 0],
  ];
  for (const [growth, expected] of cases) {
    it(`${growth}% → ${expected} pts`, () => {
      const ctx = baseCtx();
      ctx.game.growth_7d = growth;
      expect(points(ctx, "growth")).toBe(expected);
    });
  }

  it("missing growth is flagged, not guessed", () => {
    const ctx = baseCtx();
    ctx.game.growth_7d = null;
    const r = scoreLead(ctx);
    expect(r.missing).toContain("growth");
    expect(r.breakdown.find((b) => b.key === "growth")!.points).toBe(0);
  });
});

describe("discord accessibility (5)", () => {
  it("valid invite → 5", () => expect(points(baseCtx(), "discord_access")).toBe(5));
  it("expired invite → 0", () => {
    const ctx = baseCtx();
    ctx.discord!.isValid = false;
    ctx.discord!.expired = true;
    expect(points(ctx, "discord_access")).toBe(0);
  });
  it("unverified invite → 2", () => {
    const ctx = baseCtx();
    ctx.discord!.isValid = false;
    ctx.discord!.expired = false;
    ctx.discord!.unverified = true;
    expect(points(ctx, "discord_access")).toBe(2);
  });
  it("no invite → 0", () => expect(points(baseCtx({ discord: null }), "discord_access")).toBe(0));
});

describe("rating points (5)", () => {
  const cases: Array<[number, number]> = [
    [96, 5],
    [95, 5],
    [94.9, 4],
    [90, 4],
    [89.9, 3],
    [85, 3],
    [84.9, 2],
    [80, 2],
    [79.9, 0],
  ];
  for (const [pct, expected] of cases) {
    it(`${pct}% → ${expected} pts`, () => {
      const ctx = baseCtx();
      ctx.game.like_pct = pct;
      expect(points(ctx, "rating")).toBe(expected);
    });
  }
});

describe("classification", () => {
  it("maps ranges to names and colours", () => {
    expect(classify(95)).toBe("Exceptional");
    expect(classify(90)).toBe("Exceptional");
    expect(classify(89)).toBe("Excellent");
    expect(classify(80)).toBe("Excellent");
    expect(classify(79)).toBe("Good");
    expect(classify(70)).toBe("Good");
    expect(classify(69)).toBe("Promising");
    expect(classify(60)).toBe("Promising");
    expect(classify(59)).toBe("Average");
    expect(classify(40)).toBe("Average");
    expect(classify(39)).toBe("Low Priority");
    expect(classify(0)).toBe("Low Priority");
    for (const name of Object.keys(CLASSIFICATION_COLORS)) {
      expect(CLASSIFICATION_COLORS[name as keyof typeof CLASSIFICATION_COLORS]).toBeTypeOf("number");
    }
  });
});

describe("confidence & explanations", () => {
  it("high confidence only with external revenue and full data", () => {
    const ctx = baseCtx();
    ctx.revenue!.isModel = false;
    expect(scoreLead(ctx).confidence).toBe("High");
  });

  it("model revenue caps confidence at Medium", () => {
    expect(scoreLead(baseCtx()).confidence).toBe("Medium");
  });

  it("two+ missing components → Low confidence", () => {
    const ctx = baseCtx({ discord: null });
    ctx.game.growth_7d = null;
    expect(scoreLead(ctx).confidence).toBe("Low");
  });

  it("produces a readable explanation ending with a period", () => {
    const ctx = baseCtx();
    ctx.revenue!.monthlyPoint = 20_000;
    const r = scoreLead(ctx);
    expect(r.explanation).toMatch(/^[A-Z]/);
    expect(r.explanation.endsWith(".")).toBe(true);
    expect(r.explanation).toContain("revenue");
    expect(r.explanation).toContain("Discord");
  });

  it("no-Discord leads say so instead of 'tiny'", () => {
    const r = scoreLead(baseCtx({ discord: null }));
    expect(r.explanation).toContain("No Discord found");
    expect(r.explanation).not.toContain("tiny Discord");
  });

  it("total equals sum of components and is 0..100", () => {
    const r = scoreLead(baseCtx());
    const sum = r.breakdown.reduce((a, c) => a + c.points, 0);
    expect(r.score).toBe(sum);
    expect(r.score).toBeGreaterThanOrEqual(0);
    expect(r.score).toBeLessThanOrEqual(100);
  });
});
