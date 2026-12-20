/**
 * Discord invite validation via the public Discord REST API.
 * GET /api/v10/invites/{code}?with_counts=true — no auth required.
 * Detects expired/invalid invites and captures member/online counts.
 * Never joins servers; read-only.
 */

import { getJson, getText, HttpError } from "../util/http";
import { inviteUrl } from "../util/ids";
import { recordProvider } from "../db/logs";
import type { DiscordInviteInfo, DiscordLinkSource } from "../types";

interface DiscordInvitePayload {
  code: string;
  guild?: {
    id: string;
    name: string;
    icon: string | null;
    approximate_member_count?: number;
    approximate_online_count?: number;
  };
  expires_at?: string | null;
}

export async function validateInvite(
  code: string,
  source: DiscordLinkSource,
  opts: { withCounts?: boolean } = {},
): Promise<DiscordInviteInfo> {
  const url = inviteUrl(code);
  const base: DiscordInviteInfo = {
    code,
    url,
    serverId: null,
    serverName: null,
    serverIcon: null,
    memberCount: null,
    onlineCount: null,
    isValid: false,
    expired: false,
    source,
  };
  try {
    const res = await getJson<DiscordInvitePayload>(
      `https://discord.com/api/v10/invites/${encodeURIComponent(code)}?with_counts=true`,
      { minIntervalMs: 350, retries: 2 },
    );
    void recordProvider("discord_invites", true);
    if (!res.guild) {
      // group DM / channel invites are out of scope for lead scoring
      return { ...base, isValid: false };
    }
    const expired = !!res.expires_at && new Date(res.expires_at).getTime() < Date.now();
    // Counts (invite page + widget) only when asked — the post pipeline
    // fetches them for the single chosen invite to keep enrichment fast;
    // the 6 h revalidation pass fetches for everything.
    const memberCount =
      opts.withCounts === false ? null : res.guild.approximate_member_count ?? (await fetchMemberCount(code));
    const onlineCount =
      opts.withCounts === false ? null : res.guild.approximate_online_count ?? (await fetchOnlineCount(res.guild.id));
    return {
      ...base,
      serverId: res.guild.id,
      serverName: res.guild.name,
      serverIcon: res.guild.icon
        ? `https://cdn.discordapp.com/icons/${res.guild.id}/${res.guild.icon}.png?size=128`
        : null,
      memberCount,
      onlineCount,
      isValid: !expired,
      expired,
    };
  } catch (err) {
    const status = err instanceof HttpError ? err.status : null;
    const notFound = status === 404;
    void recordProvider("discord_invites", false, err instanceof Error ? err.message : String(err));
    return {
      ...base,
      isValid: false,
      expired: notFound, // unknown invite ⇒ expired or never existed
      unverified: !notFound, // rate limit / network → cannot confirm either way
    };
  }
}

/**
 * Discord removed approximate member/online counts from the invite API
 * (all versions — verified live). The public invite PAGE still embeds
 * the member total in its meta description ("… | 859 members"), and the
 * widget endpoint exposes the online count when the server has its
 * widget enabled. Both are public, read-only fetches.
 */
export function parseMemberCount(html: string): number | null {
  const meta = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i.exec(html);
  const haystack = meta?.[1] ?? html;
  const m = /(?:\|\s*)?([\d,]+)\s+members/i.exec(haystack);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function fetchMemberCount(code: string): Promise<number | null> {
  try {
    const html = await getText(`https://discord.com/invite/${encodeURIComponent(code)}`, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
      minIntervalMs: 750,
      retries: 1,
    });
    return parseMemberCount(html);
  } catch {
    return null;
  }
}

async function fetchOnlineCount(guildId: string): Promise<number | null> {
  try {
    const res = await getJson<{ presence_count?: number }>(
      `https://discord.com/api/v10/guilds/${guildId}/widget.json`,
      { minIntervalMs: 750, retries: 1 },
    );
    const n = res.presence_count;
    return typeof n === "number" ? n : null;
  } catch {
    return null; // widget disabled (403) or unavailable
  }
}

/** Validate several invites (bounded by host spacing). */
export async function validateInvites(
  entries: Array<{ code: string; source: DiscordLinkSource }>,
  opts: { withCounts?: boolean } = {},
): Promise<DiscordInviteInfo[]> {
  const out: DiscordInviteInfo[] = [];
  for (const e of entries) {
    out.push(await validateInvite(e.code, e.source, opts));
  }
  return out;
}

/** Fetch member/online counts for one already-validated invite. */
export async function attachInviteCounts(info: DiscordInviteInfo): Promise<void> {
  if (info.memberCount === null) info.memberCount = await fetchMemberCount(info.code);
  if (info.onlineCount === null && info.serverId) info.onlineCount = await fetchOnlineCount(info.serverId);
}
