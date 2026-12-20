/**
 * Transparent opportunity scoring (0–100).
 *
 * Weights (spec):
 *   Estimated monthly revenue ……… 30 pts
 *   Discord-to-CCU ratio …………… 30 pts
 *   Current CCU …………………………… 15 pts
 *   7-day growth …………………………… 15 pts
 *   Discord accessibility ……………  5 pts
 *   Game rating ………………………………  5 pts
 *
 * Missing data is never invented: the component scores 0, is listed in
 * `missing`, and lowers the displayed score confidence. Missing Discord
 * data is explicitly NOT treated as a tiny community (it earns neither
 * the ratio points nor accessibility points).
 */

import type {
  ClassificationName,
  LeadContext,
  ScoreComponent,
  ScoreResult,
} from "../types";
import { buildExplanation } from "./explain";

export function classify(score: number): ClassificationName {
  if (score >= 90) return "Exceptional";
  if (score >= 80) return "Excellent";
  if (score >= 70) return "Good";
  if (score >= 60) return "Promising";
  if (score >= 40) return "Average";
  return "Low Priority";
}

export const CLASSIFICATION_COLORS: Record<ClassificationName, number> = {
  Exceptional: 0xa855f7, // purple
  Excellent: 0x10b981,   // emerald
  Good: 0x22c55e,        // green
  Promising: 0x3b82f6,   // blue
  Average: 0xf97316,     // orange
  "Low Priority": 0xef4444, // red
};

function revenuePoints(monthly: number | null): { points: number; detail: string; available: boolean } {
  if (monthly === null) return { points: 0, detail: "unavailable", available: false };
  const t =
    monthly >= 30_000 ? 30 :
    monthly >= 15_000 ? 27 :
    monthly >= 10_000 ? 24 :
    monthly >= 5_000 ? 20 :
    monthly >= 2_500 ? 15 :
    monthly >= 1_000 ? 10 : 5;
  return { points: t, detail: `$${Math.round(monthly).toLocaleString("en-US")}/mo`, available: true };
}

function ratioPoints(ratio: number | null): { points: number; detail: string; available: boolean } {
  if (ratio === null || !Number.isFinite(ratio)) {
    return { points: 0, detail: "unknown — no Discord data", available: false };
  }
  const t =
    ratio < 0.5 ? 30 :
    ratio < 1 ? 28 :
    ratio < 2 ? 25 :
    ratio < 4 ? 20 :
    ratio < 7 ? 15 :
    ratio < 10 ? 10 :
    ratio < 20 ? 5 : 0;
  return { points: t, detail: `${ratio.toFixed(2)}x members/CCU`, available: true };
}

function ccuPoints(ccu: number): { points: number; detail: string; available: boolean } {
  const t =
    ccu >= 4_000 ? 15 :
    ccu >= 3_000 ? 13 :
    ccu >= 2_000 ? 11 :
    ccu >= 1_500 ? 9 :
    ccu >= 1_000 ? 7 : 0;
  return { points: t, detail: `${ccu.toLocaleString("en-US")} CCU`, available: ccu > 0 };
}

function growthPoints(growth: number | null): { points: number; detail: string; available: boolean } {
  if (growth === null || !Number.isFinite(growth)) {
    return { points: 0, detail: "unknown — insufficient history", available: false };
  }
  const t =
    growth >= 50 ? 15 :
    growth >= 25 ? 13 :
    growth >= 10 ? 10 :
    growth >= 0 ? 7 :
    growth >= -10 ? 4 : 0;
  return { points: t, detail: `${growth > 0 ? "+" : ""}${growth.toFixed(1)}% / 7d`, available: true };
}

function accessPoints(ctx: LeadContext): { points: number; detail: string; available: boolean } {
  const d = ctx.discord;
  if (!d) return { points: 0, detail: "no invite found", available: true };
  if (d.isValid) return { points: 5, detail: `valid invite (${d.serverName ?? d.inviteCode})`, available: true };
  if (d.expired) return { points: 0, detail: "invite expired/invalid", available: true };
  if (d.unverified) return { points: 2, detail: "invite check inconclusive", available: true };
  return { points: 0, detail: "invite could not be verified", available: true };
}

function ratingPoints(likePct: number | null): { points: number; detail: string; available: boolean } {
  if (likePct === null || !Number.isFinite(likePct)) {
    return { points: 0, detail: "unknown rating", available: false };
  }
  const t =
    likePct >= 95 ? 5 :
    likePct >= 90 ? 4 :
    likePct >= 85 ? 3 :
    likePct >= 80 ? 2 : 0;
  return { points: t, detail: `${likePct.toFixed(1)}% rating`, available: true };
}

/** Discord ratio = members / average CCU (current CCU as fallback). */
export function computeDiscordRatio(ctx: LeadContext): { ratio: number | null; provisional: boolean } {
  if (!ctx.discord || ctx.discord.memberCount === null) return { ratio: null, provisional: false };
  const avg = ctx.game.avg_ccu_24h;
  if (avg && avg > 0) return { ratio: ctx.discord.memberCount / avg, provisional: false };
  if (ctx.game.current_ccu > 0) return { ratio: ctx.discord.memberCount / ctx.game.current_ccu, provisional: true };
  return { ratio: null, provisional: false };
}

export function scoreLead(ctx: LeadContext): ScoreResult {
  const missing: string[] = [];
  const components: ScoreComponent[] = [];

  const add = (key: string, label: string, r: { points: number; detail: string; available: boolean }, max: number) => {
    if (!r.available) missing.push(key);
    components.push({ key, label, points: r.points, max, detail: r.detail, available: r.available });
  };

  const monthlyRevenue = ctx.revenue?.monthlyPoint ?? null;
  add("revenue", "Estimated monthly revenue", revenuePoints(monthlyRevenue), 30);

  const { ratio } = computeDiscordRatio(ctx);
  add("discord_ratio", "Discord-to-CCU ratio", ratioPoints(ratio), 30);

  add("ccu", "Current CCU", ccuPoints(ctx.game.current_ccu), 15);
  add("growth", "7-day growth", growthPoints(ctx.game.growth_7d), 15);
  add("discord_access", "Discord accessibility", accessPoints(ctx), 5);
  add("rating", "Game rating", ratingPoints(ctx.game.like_pct), 5);

  const score = components.reduce((sum, c) => sum + c.points, 0);
  const classification = classify(score);

  let confidence: ScoreResult["confidence"];
  if (missing.length === 0) confidence = ctx.revenue?.isModel ? "Medium" : "High";
  else if (missing.length === 1) confidence = "Medium";
  else confidence = "Low";

  return {
    score,
    classification,
    breakdown: components,
    explanation: buildExplanation(components),
    confidence,
    missing,
  };
}
