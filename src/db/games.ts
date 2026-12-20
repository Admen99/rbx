import { db, unwrap } from "./client";
import type { GameRow, RobloxGame } from "../types";

export interface UpsertGameInput {
  universeId: number;
  rootPlaceId: number;
  name: string;
  description: string;
  iconUrl?: string | null;
  genre?: string | null;
  ccu: number;
  visits: number;
  favorites: number;
  upVotes: number | null;
  downVotes: number | null;
  creatorId: number;
  creatorType: string;
  creatorName: string;
  robloxCreated: string | null;
  robloxUpdated: string | null;
  discoverySource: string;
  url: string;
}

export function likePct(up: number | null, down: number | null): number | null {
  if (up === null || down === null) return null;
  const total = up + down;
  if (total <= 0) return null;
  return Math.round((up / total) * 10000) / 100;
}

export function ccuRangeFor(game: Pick<GameRow, "current_ccu">, min: number, max: number): boolean {
  return game.current_ccu >= min && game.current_ccu <= max;
}

/** Insert a newly discovered game (idempotent on universe_id). */
export async function insertGame(input: UpsertGameInput): Promise<boolean> {
  const { data, error } = await db()
    .from("games")
    .upsert(
      {
        universe_id: input.universeId,
        root_place_id: input.rootPlaceId,
        name: input.name,
        description: input.description,
        url: input.url,
        icon_url: input.iconUrl ?? null,
        genre: input.genre ?? null,
        current_ccu: input.ccu,
        total_visits: input.visits,
        favorites: input.favorites,
        up_votes: input.upVotes,
        down_votes: input.downVotes,
        like_pct: likePct(input.upVotes, input.downVotes),
        creator_id: input.creatorId,
        creator_type: input.creatorType,
        creator_name: input.creatorName,
        roblox_created_at: input.robloxCreated,
        roblox_updated_at: input.robloxUpdated,
        discovery_source: input.discoverySource,
        last_refreshed_at: new Date().toISOString(),
        first_seen_at: new Date().toISOString(),
      },
      { onConflict: "universe_id", ignoreDuplicates: true },
    )
    .select("universe_id");
  if (error) throw new Error(`insertGame(${input.universeId}): ${error.message}`);
  return (data?.length ?? 0) > 0;
}

/** Update live statistics from a fresh Roblox Games API row. */
export async function refreshGameStats(universeId: number, g: RobloxGame): Promise<GameRow | null> {
  const patch: Record<string, unknown> = {
    name: g.name,
    description: g.description ?? "",
    current_ccu: g.playing ?? 0,
    total_visits: g.visits ?? 0,
    up_votes: g.totalUpVotes ?? null,
    down_votes: g.totalDownVotes ?? null,
    creator_id: g.creator?.id,
    creator_type: g.creator?.type,
    creator_name: g.creator?.name,
    roblox_created_at: g.created ?? null,
    roblox_updated_at: g.updated ?? null,
    last_refreshed_at: new Date().toISOString(),
  };
  if (g.favoritedCount !== undefined) patch.favorites = g.favoritedCount;
  const lp = likePct(g.totalUpVotes ?? null, g.totalDownVotes ?? null);
  if (lp !== null) patch.like_pct = lp;

  const data = await unwrap(
    await db()
      .from("games")
      .update(patch)
      .eq("universe_id", universeId)
      .select("*")
      .maybeSingle(),
    `refreshGameStats(${universeId})`,
  );
  return (data as GameRow | null) ?? null;
}

export async function setIcon(universeId: number, iconUrl: string): Promise<void> {
  await unwrap(
    await db().from("games").update({ icon_url: iconUrl }).eq("universe_id", universeId),
    "setIcon",
  );
}

export async function setRange(universeId: number, inRange: boolean): Promise<void> {
  await unwrap(
    await db()
      .from("games")
      .update({
        in_ccu_range: inRange,
        last_in_range_at: inRange ? new Date().toISOString() : undefined,
      })
      .eq("universe_id", universeId),
    "setRange",
  );
}

export async function markEnriched(universeId: number): Promise<void> {
  await unwrap(
    await db()
      .from("games")
      .update({ enriched_at: new Date().toISOString() })
      .eq("universe_id", universeId),
    "markEnriched",
  );
}

export async function getGame(universeId: number): Promise<GameRow | null> {
  const data = await unwrap(
    await db().from("games").select("*").eq("universe_id", universeId).maybeSingle(),
    "getGame",
  );
  return (data as GameRow | null) ?? null;
}

export async function getGames(ids: number[]): Promise<GameRow[]> {
  if (!ids.length) return [];
  return (await unwrap(
    await db().from("games").select("*").in("universe_id", ids),
    "getGames",
  )) as GameRow[];
}

/** Insert a historical snapshot + recompute rolling 24h avg/peak and 7d growth. */
export async function recordSnapshot(
  universeId: number,
  snap: {
    ccu: number | null;
    visits: number | null;
    favorites: number | null;
    upVotes?: number | null;
    downVotes?: number | null;
    revenue?: { low: number | null; point: number | null; high: number | null; provider: string } | null;
  },
): Promise<void> {
  const client = db();
  await unwrap(
    await client.from("game_snapshots").insert({
      universe_id: universeId,
      ccu: snap.ccu,
      visits: snap.visits,
      favorites: snap.favorites,
      up_votes: snap.upVotes ?? null,
      down_votes: snap.downVotes ?? null,
      revenue_monthly_low: snap.revenue?.low ?? null,
      revenue_monthly_point: snap.revenue?.point ?? null,
      revenue_monthly_high: snap.revenue?.high ?? null,
      revenue_provider: snap.revenue?.provider ?? null,
    }),
    "recordSnapshot",
  );

  // Rolling metrics from our own observations (no third party needed).
  const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();

  const [day, week] = await Promise.all([
    client
      .from("game_snapshots")
      .select("ccu")
      .eq("universe_id", universeId)
      .gte("captured_at", dayAgo),
    client
      .from("game_snapshots")
      .select("ccu, captured_at")
      .eq("universe_id", universeId)
      .gte("captured_at", weekAgo)
      .order("captured_at", { ascending: true }),
  ]);

  const dayValues = (day.data ?? [])
    .map((r) => r.ccu as number | null)
    .filter((v): v is number => v !== null);
  const patch: Record<string, unknown> = {};
  if (dayValues.length >= 4) {
    patch.avg_ccu_24h = Math.round(dayValues.reduce((a, b) => a + b, 0) / dayValues.length);
    patch.peak_ccu_24h = Math.max(...dayValues);
  }

  const weekRows = (week.data ?? []) as { ccu: number | null; captured_at: string }[];
  const withCcu = weekRows.filter((r) => r.ccu !== null);
  if (withCcu.length >= 8) {
    const first = withCcu.slice(0, Math.max(1, Math.floor(withCcu.length * 0.15)));
    const last = withCcu.slice(-Math.max(1, Math.floor(withCcu.length * 0.15)));
    const avg = (rows: typeof withCcu) =>
      rows.reduce((a, r) => a + (r.ccu as number), 0) / rows.length;
    const base = avg(first);
    if (base > 0) {
      const growth = ((avg(last) - base) / base) * 100;
      patch.growth_7d = Math.round(growth * 1000) / 1000;
    }
  }

  if (Object.keys(patch).length) {
    await unwrap(
      await client.from("games").update(patch).eq("universe_id", universeId),
      "recordSnapshot.updateGames",
    );
  }
}

export async function recentSnapshots(universeId: number, limit = 48): Promise<Array<{ captured_at: string; ccu: number | null; visits: number | null }>> {
  return (await unwrap(
    await db()
      .from("game_snapshots")
      .select("captured_at, ccu, visits")
      .eq("universe_id", universeId)
      .order("captured_at", { ascending: false })
      .limit(limit),
    "recentSnapshots",
  )) as Array<{ captured_at: string; ccu: number | null; visits: number | null }>;
}
