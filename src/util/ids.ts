/** ID parsing helpers: Roblox universe/place ids and Discord invite codes. */

const GAME_URL_RE =
  /(?:roblox\.com\/games\/(\d+)|roblox\.com\/share\?code=(?:[^&]+)&type=place|placeId=(\d+))/i;
const UNIVERSE_RE = /^(\d{5,})$/;

/**
 * Parse a user-supplied URL or raw id.
 *  - "place"   → id came from a game URL (place id)
 *  - "id"      → bare numeric input (could be place OR universe id —
 *                callers must try both interpretations)
 */
export function parseGameInput(input: string): { kind: "place" | "id"; id: number } | null {
  const trimmed = input.trim();
  const m = trimmed.match(GAME_URL_RE);
  if (m) return { kind: "place", id: Number(m[1] || m[2]) };
  if (UNIVERSE_RE.test(trimmed)) return { kind: "id", id: Number(trimmed) };
  return null;
}

/** Extract a universe id when the input is already a universe id. */
export function parseUniverseId(input: string): number | null {
  const t = input.trim();
  return UNIVERSE_RE.test(t) ? Number(t) : null;
}

const INVITE_RE =
  /(?:https?:\/\/)?(?:www\.)?(?:discord(?:app)?\.com\/invite\/|discord\.gg\/)([A-Za-z0-9-]+)/gi;

/** All discord invite codes inside a block of text (deduped, order kept). */
export function extractInviteCodes(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  INVITE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INVITE_RE.exec(text)) !== null) {
    const code = m[1];
    if (code && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

export function inviteUrl(code: string): string {
  return `https://discord.gg/${code}`;
}

export function gameUrl(rootPlaceId: number, name?: string): string {
  const slug = (name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug
    ? `https://www.roblox.com/games/${rootPlaceId}/${slug}`
    : `https://www.roblox.com/games/${rootPlaceId}`;
}

export function creatorUrl(creatorId: number, creatorType: string): string {
  return creatorType === "Group"
    ? `https://www.roblox.com/groups/${creatorId}/`
    : `https://www.roblox.com/users/${creatorId}/profile`;
}

/** Chunk an array into pieces of at most `size`. */
export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
