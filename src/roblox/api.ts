/**
 * Roblox web API client — only endpoints validated as live in
 * docs/DATA_SOURCES.md (2026-12):
 *   GET games.roblox.com/v1/games?universeIds=…      (batch ≤ 20)
 *   GET games.roblox.com/v1/games/{id}/votes
 *   GET games.roblox.com/v1/games/{id}/favorites/count
 *   GET thumbnails.roblox.com/v1/games/icons
 *   GET groups.roblox.com/v1/groups/{id}
 *   GET users.roblox.com/v1/users/{id}
 *   GET games.roblox.com/v2/{users|groups}/{id}/games
 *   GET apis.roblox.com/explore-api/… (discovery)
 *   GET apis.roblox.com/search-api/omni-search (discovery)
 */

import { getJson } from "../util/http";
import { chunk } from "../util/ids";
import { recordProvider } from "../db/logs";
import type { CreatorType, RobloxGame } from "../types";

const GAMES = "https://games.roblox.com/v1/games";
const THUMBS = "https://thumbnails.roblox.com/v1";

const logSource = "roblox.api";

async function tracked<T>(provider: string, fn: () => Promise<T>): Promise<T> {
  try {
    const out = await fn();
    void recordProvider(provider, true);
    return out;
  } catch (err) {
    void recordProvider(provider, false, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

export interface GamesResponse {
  data: RobloxGame[];
}

/** Batch-fetch game details (validated: 50 ids per request work). */
export async function fetchGames(universeIds: number[]): Promise<RobloxGame[]> {
  const out: RobloxGame[] = [];
  for (const part of chunk(universeIds, 50)) {
    if (!part.length) continue;
    const res = await tracked("roblox_games", () =>
      getJson<GamesResponse>(`${GAMES}?universeIds=${part.join(",")}`, {
        // 1 req/s against games.roblox.com — the sustained rate Roblox
        // accepts without 429 (larger bursts trip "Too many requests").
        minIntervalMs: 1000,
      }),
    );
    out.push(...(res.data ?? []));
  }
  return out;
}

export async function fetchVotes(universeId: number): Promise<{ up: number; down: number } | null> {
  try {
    const res = await tracked("roblox_games", () =>
      getJson<{ upVotes: number; downVotes: number }>(`${GAMES}/${universeId}/votes`),
    );
    return { up: res.upVotes ?? 0, down: res.downVotes ?? 0 };
  } catch {
    return null;
  }
}

/** Resolve an experience icon URL via the thumbnails API. */
export async function fetchGameIcon(universeId: number): Promise<string | null> {
  try {
    const res = await tracked("roblox_games", () =>
      getJson<{ data: Array<{ state: string; imageUrl: string | null }> }>(
        `${THUMBS}/games/icons?universeIds=${universeId}&size=512x512&format=Png&isCircular=false`,
      ),
    );
    const item = res.data?.[0];
    return item?.state === "Completed" ? item.imageUrl : null;
  } catch {
    return null;
  }
}

export async function fetchGroupIcon(groupId: number): Promise<string | null> {
  try {
    const res = await tracked("roblox_groups", () =>
      getJson<{ data: Array<{ state: string; imageUrl: string | null }> }>(
        `${THUMBS}/groups/icons?groupIds=${groupId}&size=150x150&format=Png&isCircular=false`,
      ),
    );
    const item = res.data?.[0];
    return item?.state === "Completed" ? item.imageUrl : null;
  } catch {
    return null;
  }
}

export async function fetchUserAvatar(userId: number): Promise<string | null> {
  try {
    const res = await tracked("roblox_groups", () =>
      getJson<{ data: Array<{ state: string; imageUrl: string | null }> }>(
        `${THUMBS}/users/avatar-headshot?userIds=${userId}&size=150x150&format=Png&isCircular=false`,
      ),
    );
    const item = res.data?.[0];
    return item?.state === "Completed" ? item.imageUrl : null;
  } catch {
    return null;
  }
}

export interface GroupInfo {
  id: number;
  name: string;
  description: string;
  memberCount: number;
  shout: string | null;
}

export async function fetchGroup(groupId: number): Promise<GroupInfo | null> {
  try {
    return await tracked("roblox_groups", () =>
      getJson<GroupInfo>(`https://groups.roblox.com/v1/groups/${groupId}`),
    );
  } catch {
    return null;
  }
}

export interface UserInfo {
  id: number;
  name: string;
  displayName: string;
  created: string;
}

export async function fetchUser(userId: number): Promise<UserInfo | null> {
  try {
    return await tracked("roblox_groups", () =>
      getJson<UserInfo>(`https://users.roblox.com/v1/users/${userId}`),
    );
  } catch {
    return null;
  }
}

export interface OwnedGameSummary {
  id: number;
  name: string;
  rootPlaceId: number;
  visits: number;
  playing: number;
  creator: { id: number; name: string; type: CreatorType };
}

interface OwnedGamesResponse {
  data: Array<{
    id: number;
    name: string;
    rootPlaceId: number;
    visits: number;
    playing: number;
    creator: { id: number; name: string; type: CreatorType };
  }>;
}

/** Other experiences owned by a creator (v2 users/groups games endpoints). */
export async function fetchCreatorGames(
  creatorId: number,
  creatorType: CreatorType,
): Promise<OwnedGameSummary[]> {
  const base =
    creatorType === "Group"
      ? `https://games.roblox.com/v2/groups/${creatorId}/games`
      : `https://games.roblox.com/v2/users/${creatorId}/games`;
  try {
    const res = await tracked("roblox_games", () =>
      getJson<OwnedGamesResponse>(
        `${base}?accessFilter=Public&limit=25&sortOrder=Desc`,
      ),
    );
    return (res.data ?? []).map((g) => ({
      id: g.id,
      name: g.name,
      rootPlaceId: g.rootPlaceId,
      visits: g.visits,
      playing: g.playing,
      creator: g.creator,
    }));
  } catch {
    return [];
  }
}
