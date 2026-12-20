import { describe, it, expect } from "vitest";
import { estimateFromPlayerHours, DEFAULT_RATES } from "../src/revenue/model";

describe("player-hours revenue model", () => {
  it("computes Monthly Player Hours = avg CCU × 24 × 30", () => {
    const r = estimateFromPlayerHours({ avgCcu24h: 2500, currentCcu: 100 });
    expect(r).not.toBeNull();
    // 2500 × 720 = 1,800,000 hours × $0.01 = $18,000/mo
    expect(r!.monthlyPoint).toBeCloseTo(1_800_000 * DEFAULT_RATES.point, 6);
    expect(r!.dailyPoint).toBeCloseTo((1_800_000 * DEFAULT_RATES.point) / 30, 6);
  });

  it("bands use the low/high rates", () => {
    const r = estimateFromPlayerHours({ avgCcu24h: 1000, currentCcu: 1000 });
    const hours = 1000 * 24 * 30;
    expect(r!.monthlyLow).toBeCloseTo(hours * DEFAULT_RATES.low, 6);
    expect(r!.monthlyHigh).toBeCloseTo(hours * DEFAULT_RATES.high, 6);
    expect(r!.monthlyLow!).toBeLessThan(r!.monthlyPoint!);
    expect(r!.monthlyHigh!).toBeGreaterThan(r!.monthlyPoint!);
  });

  it("falls back to current CCU when no 24h average exists", () => {
    const r = estimateFromPlayerHours({ avgCcu24h: null, currentCcu: 500 });
    expect(r).not.toBeNull();
    expect(r!.methodology).toContain("provisional");
    expect(r!.monthlyPoint).toBeCloseTo(500 * 24 * 30 * DEFAULT_RATES.point, 6);
  });

  it("returns null (unavailable) with zero engagement — never invents", () => {
    expect(estimateFromPlayerHours({ avgCcu24h: null, currentCcu: 0 })).toBeNull();
    expect(estimateFromPlayerHours({ avgCcu24h: 0, currentCcu: 0 })).toBeNull();
  });

  it("is always labelled a modelled estimate with Low confidence", () => {
    const r = estimateFromPlayerHours({ avgCcu24h: 1200, currentCcu: 1200 });
    expect(r!.isModel).toBe(true);
    expect(r!.confidence).toBe("Low");
    expect(r!.methodology).toContain("not verified earnings");
  });

  it("honours custom guild-configured rates", () => {
    const r = estimateFromPlayerHours({
      avgCcu24h: 1000,
      currentCcu: 1000,
      rates: { point: 0.02, low: 0.01, high: 0.03 },
    });
    expect(r!.monthlyPoint).toBeCloseTo(1000 * 720 * 0.02, 6);
  });
});
