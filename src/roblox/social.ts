/**
 * Discord invite discovery for a Roblox experience.
 *
 * Sources (per spec order):
 *  1. Game social links  — games.roblox.com/v1/games/{id}/social-links/list
 *                          (requires an authenticated 13+ Roblox session;
 *                          enabled by the optional ROBLOSECURITY env var)
 *  2. Creator group social links — groups.roblox.com/v1/groups/{id}/social-links
 *                          (same auth requirement)
 *  3. Game description   — public, always available
 *  4. Group description  — public, always available
 *
 * Invites are recognised as discord.gg/… and discord.com/invite/… only.
 * Nothing is joined or messaged — discovery is read-only.
 */

import { getJson } from "../util/http";
import { extractInviteCodes } from "../util/ids";
import { recordProvider } from "../db/logs";
import { logger } from "../util/logger";
import type { DiscordLinkSource } from "../types";

const log = logger("social");

export interface FoundInvite {
  code: string;
  source: DiscordLinkSource;
}

function cookieHeaders(): Record<string, string> | null {
  const cookie = process.env.ROBLOSECURITY?.trim();
  if (!cookie) return null;
  return { cookie: `.ROBLOSECURITY=${cookie}` };
}

interface SocialLinksResponse {
  data?: Array<{ url?: string; type?: string; title?: string }>;
}

async function fetchGameSocialLinks(universeId: number): Promise<string[]> {
  const headers = cookieHeaders();
  if (!headers) return [];
  try {
    const res = await getJson<SocialLinksResponse>(
      `https://games.roblox.com/v1/games/${universeId}/social-links/list`,
      { headers, minIntervalMs: 400 },
    );
    return (res.data ?? [])
      .map((s) => s.url ?? "")
      .filter((u) => /discord(?:app)?\.com\/invite\/|discord\.gg\//i.test(u));
  } catch (err) {
    log.debug("game social-links unavailable", { universeId, error: String(err) });
    return [];
  }
}

async function fetchGroupSocialLinks(groupId: number): Promise<string[]> {
  const headers = cookieHeaders();
  if (!headers) return [];
  try {
    const res = await getJson<SocialLinksResponse>(
      `https://groups.roblox.com/v1/groups/${groupId}/social-links`,
      { headers, minIntervalMs: 400 },
    );
    return (res.data ?? [])
      .map((s) => s.url ?? "")
      .filter((u) => /discord(?:app)?\.com\/invite\/|discord\.gg\//i.test(u));
  } catch (err) {
    log.debug("group social-links unavailable", { groupId, error: String(err) });
    return [];
  }
}

export interface CollectInput {
  universeId: number;
  gameDescription: string;
  creatorId: number;
  creatorType: string;
  groupDescription?: string | null;
}

/** Gather every discoverable invite with its source (order = spec order). */
export async function collectInvites(input: CollectInput): Promise<FoundInvite[]> {
  const out: FoundInvite[] = [];
  const seen = new Set<string>();
  const push = (codes: string[], source: DiscordLinkSource) => {
    for (const code of codes) {
      const key = `${code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ code, source });
    }
  };

  // 1. game social links (authenticated, optional)
  const gameLinks = await fetchGameSocialLinks(input.universeId);
  for (const url of gameLinks) push(extractInviteCodes(url), "game_social_links");

  // 2. creator group social links (authenticated, optional)
  if (input.creatorType === "Group") {
    const groupLinks = await fetchGroupSocialLinks(input.creatorId);
    for (const url of groupLinks) push(extractInviteCodes(url), "group_social_links");
    void recordProvider("roblox_groups", true);
  }

  // 3. game description (public)
  push(extractInviteCodes(input.gameDescription ?? ""), "game_description");

  // 4. group description (public)
  if (input.groupDescription) {
    push(extractInviteCodes(input.groupDescription), "group_description");
  }

  if (out.length) {
    log.info("invites discovered", {
      universeId: input.universeId,
      count: out.length,
      sources: [...new Set(out.map((i) => i.source))],
    });
  }
  return out;
}
