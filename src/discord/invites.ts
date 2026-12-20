/**
 * Discord invite validation via the public Discord REST API.
 * GET /api/v10/invites/{code}?with_counts=true — no auth required.
 * Detects expired/invalid invites and captures member/online counts.
 * Never joins servers; read-only.
 */

import { getJson, HttpError } from "../util/http";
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
    return {
      ...base,
      serverId: res.guild.id,
      serverName: res.guild.name,
      serverIcon: res.guild.icon
        ? `https://cdn.discordapp.com/icons/${res.guild.id}/${res.guild.icon}.png?size=128`
        : null,
      memberCount: res.guild.approximate_member_count ?? null,
      onlineCount: res.guild.approximate_online_count ?? null,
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

/** Validate several invites concurrently (bounded by host spacing). */
export async function validateInvites(
  entries: Array<{ code: string; source: DiscordLinkSource }>,
): Promise<DiscordInviteInfo[]> {
  const out: DiscordInviteInfo[] = [];
  for (const e of entries) {
    out.push(await validateInvite(e.code, e.source));
  }
  return out;
}
