import { db, unwrap } from "./client";
import type { ChannelKey, ScoreResult } from "../types";

export async function upsertLeadScore(universeId: number, result: ScoreResult): Promise<void> {
  await unwrap(
    await db().from("lead_scores").upsert(
      {
        universe_id: universeId,
        score: result.score,
        classification: result.classification,
        breakdown: result.breakdown as unknown as object[],
        explanation: result.explanation,
        confidence: result.confidence,
        missing: result.missing,
        scored_at: new Date().toISOString(),
      },
      { onConflict: "universe_id" },
    ),
    "upsertLeadScore",
  );
}

export async function getScore(universeId: number): Promise<{
  score: number;
  classification: string;
  explanation: string;
  confidence: string;
  breakdown: unknown;
  missing: string[];
  scored_at: string;
} | null> {
  const data = await unwrap(
    await db().from("lead_scores").select("*").eq("universe_id", universeId).maybeSingle(),
    "getScore",
  );
  return (data as never) ?? null;
}

export async function setQualified(universeId: number, qualified: boolean): Promise<void> {
  await unwrap(
    await db()
      .from("lead_status")
      .upsert(
        {
          universe_id: universeId,
          qualified,
          qualified_at: qualified ? new Date().toISOString() : null,
          status: "new",
          updated_at: new Date().toISOString(),
        },
        { onConflict: "universe_id" },
      ),
    "setQualified",
  );
}

/** Update qualification, preserving qualified_at once already qualified. */
export async function touchQualified(universeId: number, qualified: boolean): Promise<void> {
  const existing = (await unwrap(
    await db()
      .from("lead_status")
      .select("status, qualified, qualified_at")
      .eq("universe_id", universeId)
      .maybeSingle(),
    "touchQualified",
  )) as { status: string; qualified: boolean; qualified_at: string | null } | null;

  if (!existing) {
    await setQualified(universeId, qualified);
    return;
  }
  const patch: Record<string, unknown> = {
    qualified,
    updated_at: new Date().toISOString(),
  };
  if (qualified && !existing.qualified) patch.qualified_at = new Date().toISOString();
  if (!qualified) patch.qualified_at = null;
  await unwrap(
    await db().from("lead_status").update(patch).eq("universe_id", universeId),
    "touchQualified.update",
  );
}

export async function markContacted(
  universeId: number,
  userId: string,
  guildId: string | null,
): Promise<void> {
  const client = db();
  await unwrap(
    await client
      .from("lead_status")
      .upsert(
        {
          universe_id: universeId,
          status: "contacted",
          contacted_by: userId,
          contacted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "universe_id" },
      ),
    "markContacted",
  );
  await unwrap(
    await client.from("contact_history").insert({
      universe_id: universeId,
      discord_user_id: userId,
      action: "contacted",
      guild_id: guildId,
    }),
    "markContacted.history",
  );
}

export async function markSaved(
  universeId: number,
  guildId: string,
  userId: string,
): Promise<void> {
  const client = db();
  await unwrap(
    await client
      .from("saved_leads")
      .upsert(
        { universe_id: universeId, guild_id: guildId, saved_by: userId },
        { onConflict: "universe_id,guild_id" },
      ),
    "markSaved",
  );
  await unwrap(
    await client.from("contact_history").insert({
      universe_id: universeId,
      discord_user_id: userId,
      action: "saved",
      guild_id: guildId,
    }),
    "markSaved.history",
  );
}

export async function markIgnored(
  universeId: number,
  guildId: string,
  userId: string,
): Promise<void> {
  const client = db();
  await unwrap(
    await client
      .from("ignored_leads")
      .upsert(
        { universe_id: universeId, guild_id: guildId, ignored_by: userId },
        { onConflict: "universe_id,guild_id" },
      ),
    "markIgnored",
  );
  await unwrap(
    await client
      .from("lead_status")
      .upsert(
        {
          universe_id: universeId,
          status: "ignored",
          updated_at: new Date().toISOString(),
        },
        { onConflict: "universe_id" },
      ),
    "markIgnored.status",
  );
  await unwrap(
    await client.from("contact_history").insert({
      universe_id: universeId,
      discord_user_id: userId,
      action: "ignored",
      guild_id: guildId,
    }),
    "markIgnored.history",
  );
}

export async function isIgnored(universeId: number, guildId: string): Promise<boolean> {
  const data = await unwrap(
    await db()
      .from("ignored_leads")
      .select("universe_id")
      .eq("universe_id", universeId)
      .eq("guild_id", guildId)
      .maybeSingle(),
    "isIgnored",
  );
  return !!data;
}

export async function isSaved(universeId: number, guildId: string): Promise<boolean> {
  const data = await unwrap(
    await db()
      .from("saved_leads")
      .select("universe_id")
      .eq("universe_id", universeId)
      .eq("guild_id", guildId)
      .maybeSingle(),
    "isSaved",
  );
  return !!data;
}

export async function isContacted(universeId: number): Promise<boolean> {
  const data = await unwrap(
    await db()
      .from("lead_status")
      .select("status")
      .eq("universe_id", universeId)
      .maybeSingle(),
    "isContacted",
  );
  return data?.status === "contacted";
}

/** True when any other game by the same creator was already contacted. */
export async function creatorContacted(creatorId: number, creatorType: string): Promise<boolean> {
  const games = await unwrap(
    await db()
      .from("games")
      .select("universe_id")
      .eq("creator_id", creatorId)
      .eq("creator_type", creatorType),
    "creatorContacted.games",
  );
  const ids = (games as Array<{ universe_id: number }>).map((g) => g.universe_id);
  if (!ids.length) return false;
  const hits = await unwrap(
    await db()
      .from("lead_status")
      .select("universe_id")
      .in("universe_id", ids)
      .eq("status", "contacted"),
    "creatorContacted.status",
  );
  return (hits as unknown[]).length > 0;
}

/** Discord server → number of distinct games linking to it (and their creators). */
export async function sharedServerInfo(serverId: string): Promise<{ games: number; creators: number }> {
  const links = await unwrap(
    await db()
      .from("game_discord_links")
      .select("universe_id, games!inner(creator_id, creator_type)")
      .eq("invite_code", (await inviteCodeForServer(serverId)) ?? ""),
    "sharedServerInfo",
  );
  const rows = links as unknown as Array<{ universe_id: number; games: { creator_id: number; creator_type: string } }>;
  const games = new Set(rows.map((r) => r.universe_id));
  const creators = new Set(rows.map((r) => `${r.games.creator_id}:${r.games.creator_type}`));
  return { games: games.size, creators: creators.size };
}

export async function inviteCodeForServer(serverId: string): Promise<string | null> {
  const data = await unwrap(
    await db()
      .from("discord_invites")
      .select("code")
      .eq("server_id", serverId)
      .eq("is_valid", true)
      .limit(1)
      .maybeSingle(),
    "inviteCodeForServer",
  );
  return (data as { code: string } | null)?.code ?? null;
}

/** Games linking to the same Discord server (for the shared-server warning). */
export async function gamesSharingInvite(inviteCode: string, excludeUniverse: number): Promise<number> {
  const data = await unwrap(
    await db()
      .from("game_discord_links")
      .select("universe_id")
      .eq("invite_code", inviteCode)
      .neq("universe_id", excludeUniverse),
    "gamesSharingInvite",
  );
  return (data as unknown[]).length;
}

export async function recordPosted(
  guildId: string,
  channelKey: ChannelKey,
  universeId: number,
  channelId: string,
  messageId: string,
): Promise<void> {
  await unwrap(
    await db().from("posted_messages").upsert(
      {
        guild_id: guildId,
        channel_key: channelKey,
        universe_id: universeId,
        channel_id: channelId,
        message_id: messageId,
        posted_at: new Date().toISOString(),
      },
      { onConflict: "guild_id,channel_key,universe_id" },
    ),
    "recordPosted",
  );
}

export async function alreadyPosted(
  guildId: string,
  channelKey: ChannelKey,
  universeId: number,
): Promise<boolean> {
  const data = await unwrap(
    await db()
      .from("posted_messages")
      .select("message_id")
      .eq("guild_id", guildId)
      .eq("channel_key", channelKey)
      .eq("universe_id", universeId)
      .maybeSingle(),
    "alreadyPosted",
  );
  return !!data;
}

export async function latestPosts(
  guildId: string,
  channelKey: ChannelKey,
  limit: number,
): Promise<
  Array<{
    universe_id: number;
    message_id: string;
    channel_id: string;
    posted_at: string;
    games: { name: string; current_ccu: number } | null;
    lead_scores: { score: number; classification: string } | null;
  }>
> {
  return (await unwrap(
    await db()
      .from("posted_messages")
      .select(
        "universe_id, message_id, channel_id, posted_at, games(name, current_ccu), lead_scores(score, classification)",
      )
      .eq("guild_id", guildId)
      .eq("channel_key", channelKey)
      .order("posted_at", { ascending: false })
      .limit(limit),
    "latestPosts",
  )) as never;
}
