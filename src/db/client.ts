import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { loadConfig } from "../config";

let client: SupabaseClient | null = null;

export function db(): SupabaseClient {
  if (!client) {
    const cfg = loadConfig();
    if (!cfg.supabase.url || !cfg.supabase.serviceRoleKey) {
      throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
    }
    client = createClient(cfg.supabase.url, cfg.supabase.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: fetch as unknown as typeof globalThis.fetch },
    });
  }
  return client;
}

/** Unwrap a Supabase response or throw with the error payload. */
export function unwrap<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
}

/** Extract `count` from a head/count query (data is null on head queries). */
export async function countOf(
  res: PromiseLike<{ count: number | null; error: { message: string } | null }>,
  what: string,
): Promise<number> {
  const r = await res;
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.count ?? 0;
}
