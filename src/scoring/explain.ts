/** Short automatic explanation lines, matching the reference phrasing. */

import type { ScoreComponent } from "../types";

function pick(components: ScoreComponent[], key: string): ScoreComponent | undefined {
  return components.find((c) => c.key === key);
}

function revenuePhrase(rev: ScoreComponent | undefined): string | null {
  if (!rev || !rev.available) return null;
  if (rev.points >= 24) return "High revenue";
  if (rev.points >= 15) return "Good revenue";
  if (rev.points >= 10) return "Moderate revenue";
  return null; // low/unavailable → let the player base speak instead
}

function discordPhrase(ratio: ScoreComponent | undefined, access: ScoreComponent | undefined): string {
  if (!ratio || !ratio.available) {
    if (access && access.available && access.points === 2) return "unverified Discord";
    return "No Discord found";
  }
  if (ratio.points >= 28) return "tiny Discord";
  if (ratio.points >= 25) return "small Discord";
  if (ratio.points >= 20) return "undersized Discord";
  if (ratio.points >= 15) return "moderate Discord size";
  if (ratio.points >= 10) return "fairly large Discord";
  if (ratio.points >= 5) return "large Discord";
  return "Large established Discord";
}

function growthPhrase(growth: ScoreComponent | undefined): string | null {
  if (!growth || !growth.available) return null;
  if (growth.points >= 13) return "rapid growth";
  if (growth.points >= 10) return "positive growth";
  if (growth.points >= 7) return "stable numbers";
  if (growth.points >= 4) return "slight decline";
  return "declining players";
}

function ccuPhrase(ccu: ScoreComponent | undefined): string | null {
  if (!ccu || !ccu.available || ccu.points === 0) return null;
  if (ccu.points >= 13) return "Strong player base";
  if (ccu.points >= 11) return "healthy player base";
  return null;
}

/** e.g. "High revenue, tiny Discord, rapid growth." */
export function buildExplanation(components: ScoreComponent[]): string {
  const revenue = revenuePhrase(pick(components, "revenue"));
  const discord = discordPhrase(pick(components, "discord_ratio"), pick(components, "discord_access"));
  const growth = growthPhrase(pick(components, "growth"));
  const ccu = ccuPhrase(pick(components, "ccu"));

  const phrases: string[] = [];
  if (revenue) phrases.push(revenue);
  else if (ccu) phrases.push(ccu);
  phrases.push(discord);
  if (growth) phrases.push(growth);
  else if (phrases.length < 3 && ccu && !revenue) phrases.push(ccu);

  const capped = phrases.slice(0, 3);
  const body = capped
    .map((p, i) => (i === 0 ? p.charAt(0).toUpperCase() + p.slice(1) : p))
    .join(", ");
  return `${body}.`;
}
