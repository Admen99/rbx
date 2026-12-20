/**
 * Configurable player-hours revenue model (fallback provider).
 *
 *   Monthly Player Hours = Average CCU × 24 × 30
 *   Monthly Revenue      = Monthly Player Hours × Revenue Per Player Hour
 *
 * The per-hour rate is a calibrated assumption (not a verified earning):
 * the default $0.010 sits just below the ~$0.0119/hour Roblox disclosed
 * it paid creators platform-wide in Q3 2026, and the low/high band
 * ($0.006–$0.016) brackets smaller-vs-better-monetised experiences.
 * Rates are per-guild configurable (/config … model rate is stored in
 * guild_settings.revenue_per_player_hour*).
 *
 * Confidence is always Low: this is a modelled estimate, never a
 * verified earning figure.
 */

import type { RevenueEstimate } from "../types";

export interface ModelRates {
  point: number;
  low: number;
  high: number;
}

export const DEFAULT_RATES: ModelRates = { point: 0.01, low: 0.006, high: 0.016 };

export interface ModelInput {
  avgCcu24h: number | null;
  currentCcu: number;
  rates?: ModelRates;
}

export function estimateFromPlayerHours(input: ModelInput): RevenueEstimate | null {
  const rates = input.rates ?? DEFAULT_RATES;
  const avg = input.avgCcu24h && input.avgCcu24h > 0 ? input.avgCcu24h : null;
  const ccu = avg ?? (input.currentCcu > 0 ? input.currentCcu : null);
  if (ccu === null) return null; // no engagement data → unavailable, never invented

  const monthlyHours = ccu * 24 * 30;
  const point = monthlyHours * rates.point;
  const low = monthlyHours * rates.low;
  const high = monthlyHours * rates.high;

  return {
    provider: "player_hours_model",
    isModel: true,
    dailyLow: low / 30,
    dailyPoint: point / 30,
    dailyHigh: high / 30,
    monthlyLow: low,
    monthlyPoint: point,
    monthlyHigh: high,
    confidence: "Low",
    methodology:
      `Monthly Player Hours = ${Math.round(ccu).toLocaleString("en-US")} avg CCU × 24 × 30 = ` +
      `${Math.round(monthlyHours).toLocaleString("en-US")} h; × $${rates.point.toFixed(4)}/player-hour ` +
      `(band $${rates.low.toFixed(4)}–$${rates.high.toFixed(4)}).` +
      (avg === null ? " Current CCU used as provisional average (no 24h history yet)." : "") +
      " Modelled estimate — not verified earnings.",
  };
}
