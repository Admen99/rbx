/**
 * RoStats external revenue provider (https://rostats.io/api-docs).
 *
 * Validated 2026-12: real, documented API; requires an active RoStats
 * Pro subscription key (60 req/min, 5000 req/day). Returns per-game
 * estimated revenue plus avg/peak CCU series. Field names are probed
 * defensively — anything absent is reported as unavailable rather than
 * guessed. Confidence: Medium (third-party estimate, methodology
 * published by RoStats).
 */

import { getJson, HttpError } from "../util/http";
import { recordProvider } from "../db/logs";
import { logger } from "../util/logger";
import type { RevenueEstimate } from "../types";

const log = logger("revenue.rostats");

interface RostatsGame {
  id?: number;
  universe_id?: number;
  playing?: number;
  avg_ccu_1d?: number;
  avg_ccu_7d?: number;
  avg_ccu_14d?: number;
  avg_ccu_28d?: number;
  peak?: number;
  peak_24h?: number;
  est_revenue?: number | null;
  est_revenue_monthly?: number | null;
  est_revenue_daily?: number | null;
  session?: number;
}

export interface RostatsResult {
  estimate: RevenueEstimate | null;
  avgCcu24h: number | null;
  peakCcu24h: number | null;
  avgCcu7d: number | null;
  disabled: boolean;
}

function key(): string | null {
  const k = process.env.ROSTATS_API_KEY?.trim();
  return k && k.startsWith("rs_") ? k : null;
}

export async function fetchRostats(universeId: number): Promise<RostatsResult> {
  const empty: RostatsResult = {
    estimate: null,
    avgCcu24h: null,
    peakCcu24h: null,
    avgCcu7d: null,
    disabled: false,
  };
  const apiKey = key();
  if (!apiKey) return { ...empty, disabled: true };

  try {
    const res = await getJson<RostatsGame>(
      `https://api.rostats.io/v1/games/${universeId}`,
      { headers: { Authorization: `Bearer ${apiKey}` }, minIntervalMs: 1100, retries: 2 },
    );
    void recordProvider("rostats", true);

    const monthlyRaw = res.est_revenue_monthly ?? res.est_revenue ?? null;
    const dailyRaw = res.est_revenue_daily ?? null;
    let estimate: RevenueEstimate | null = null;

    if (monthlyRaw !== null && monthlyRaw !== undefined && monthlyRaw > 0) {
      const monthly = Number(monthlyRaw);
      // RoStats publishes a point estimate only; ±25% is a labelled
      // display band, not a claim about the true figure.
      estimate = {
        provider: "rostats",
        isModel: false,
        dailyLow: dailyRaw ? Number(dailyRaw) * 0.75 : (monthly * 0.75) / 30,
        dailyPoint: dailyRaw ? Number(dailyRaw) : monthly / 30,
        dailyHigh: dailyRaw ? Number(dailyRaw) * 1.25 : (monthly * 1.25) / 30,
        monthlyLow: monthly * 0.75,
        monthlyPoint: monthly,
        monthlyHigh: monthly * 1.25,
        confidence: "Medium",
        methodology:
          "RoStats estimated revenue (third-party model, see rostats.io/methodology); " +
          "display band ±25% around their point estimate. Not verified earnings.",
      };
    } else if (dailyRaw && Number(dailyRaw) > 0) {
      const daily = Number(dailyRaw);
      estimate = {
        provider: "rostats",
        isModel: false,
        dailyLow: daily * 0.75,
        dailyPoint: daily,
        dailyHigh: daily * 1.25,
        monthlyLow: daily * 0.75 * 30,
        monthlyPoint: daily * 30,
        monthlyHigh: daily * 1.25 * 30,
        confidence: "Medium",
        methodology:
          "RoStats estimated daily revenue × 30; display band ±25%. Not verified earnings.",
      };
    }

    return {
      estimate,
      avgCcu24h: res.avg_ccu_1d ?? null,
      peakCcu24h: res.peak_24h ?? null,
      avgCcu7d: res.avg_ccu_7d ?? null,
      disabled: false,
    };
  } catch (err) {
    const status = err instanceof HttpError ? err.status : null;
    const noPro = status === 403;
    const noKey = status === 401;
    void recordProvider("rostats", false, err instanceof Error ? err.message : String(err));
    if (noPro || noKey) {
      log.warn("rostats key rejected — falling back to model only", { status });
      return { ...empty, disabled: true };
    }
    if (status === 404) return empty; // game not tracked by rostats
    log.warn("rostats fetch failed", { universeId, error: String(err) });
    return empty;
  }
}
