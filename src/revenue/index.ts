/**
 * Revenue provider registry. Providers are modular: add an adapter
 * implementing `fetch()` and register it below. The best available
 * estimate wins (external estimates preferred over the local model).
 */

import type { RevenueEstimate } from "../types";
import { estimateFromPlayerHours, DEFAULT_RATES, type ModelRates } from "./model";
import { fetchRostats } from "./rostats";
import { db, unwrap } from "../db/client";
import { logger } from "../util/logger";

const log = logger("revenue");

export interface RevenueBundle {
  estimate: RevenueEstimate | null; // best estimate for display/scoring
  all: RevenueEstimate[];
  avgCcu24h: number | null;
  peakCcu24h: number | null;
  avgCcu7d: number | null;
}

export interface ResolveInput {
  universeId: number;
  avgCcu24h: number | null;
  currentCcu: number;
  rates?: ModelRates;
}

/** Fetch every configured provider and pick the best estimate. */
export async function resolveRevenue(input: ResolveInput): Promise<RevenueBundle> {
  const rostats = await fetchRostats(input.universeId);

  const model = estimateFromPlayerHours({
    avgCcu24h: rostats.avgCcu24h ?? input.avgCcu24h,
    currentCcu: input.currentCcu,
    rates: input.rates ?? DEFAULT_RATES,
  });

  const all: RevenueEstimate[] = [];
  if (rostats.estimate) all.push(rostats.estimate);
  if (model) all.push(model);

  const best =
    all.find((e) => !e.isModel) ?? all.find((e) => e.isModel) ?? null;

  return {
    estimate: best,
    all,
    avgCcu24h: rostats.avgCcu24h ?? input.avgCcu24h,
    peakCcu24h: rostats.peakCcu24h,
    avgCcu7d: rostats.avgCcu7d,
  };
}

/** Persist provider rows for a game (upsert per provider). */
export async function storeRevenue(universeId: number, estimates: RevenueEstimate[]): Promise<void> {
  if (!estimates.length) return;
  const rows = estimates.map((e) => ({
    universe_id: universeId,
    provider: e.provider,
    is_model: e.isModel,
    daily_low: e.dailyLow,
    daily_point: e.dailyPoint,
    daily_high: e.dailyHigh,
    monthly_low: e.monthlyLow,
    monthly_point: e.monthlyPoint,
    monthly_high: e.monthlyHigh,
    confidence: e.confidence,
    methodology: e.methodology,
    computed_at: new Date().toISOString(),
  }));
  try {
    await unwrap(
      await db().from("revenue_estimates").upsert(rows, { onConflict: "universe_id,provider" }),
      "storeRevenue",
    );
  } catch (err) {
    log.warn("storeRevenue failed", { universeId, error: String(err) });
  }
}

/** Best stored estimate for a game (external provider preferred). */
export async function getStoredRevenue(universeId: number): Promise<RevenueEstimate | null> {
  const rows = (await unwrap(
    await db()
      .from("revenue_estimates")
      .select("*")
      .eq("universe_id", universeId)
      .order("computed_at", { ascending: false }),
    "getStoredRevenue",
  )) as Array<Record<string, unknown>>;
  if (!rows.length) return null;
  const external = rows.find((r) => !r.is_model) ?? rows[0];
  return {
    provider: String(external.provider),
    isModel: Boolean(external.is_model),
    dailyLow: external.daily_low === null ? null : Number(external.daily_low),
    dailyPoint: external.daily_point === null ? null : Number(external.daily_point),
    dailyHigh: external.daily_high === null ? null : Number(external.daily_high),
    monthlyLow: external.monthly_low === null ? null : Number(external.monthly_low),
    monthlyPoint: external.monthly_point === null ? null : Number(external.monthly_point),
    monthlyHigh: external.monthly_high === null ? null : Number(external.monthly_high),
    confidence: (external.confidence as "High" | "Medium" | "Low") ?? "Low",
    methodology: String(external.methodology ?? ""),
  };
}
