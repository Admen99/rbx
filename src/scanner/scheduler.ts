/**
 * Scheduler tick: calls the Postgres `scanner_tick()` function which
 * (a) recovers stale job leases and (b) enqueues every interval job
 * whose window has elapsed (idempotent via dedupe keys).
 *
 * pg_cron also runs scanner_tick() every minute, so scanning continues
 * even if the worker briefly restarts — both paths are safe together.
 */

import { db, unwrap } from "../db/client";
import { logger } from "../util/logger";

const log = logger("scheduler");

export interface TickResult {
  enqueued: number;
  recovered: number;
}

export async function schedulerTick(): Promise<TickResult> {
  const data = await unwrap(await db().rpc("scanner_tick"), "scanner_tick");
  const result = (data ?? {}) as { enqueued?: number; recovered?: number };
  const out = { enqueued: result.enqueued ?? 0, recovered: result.recovered ?? 0 };
  if (out.enqueued || out.recovered) log.info("scheduler tick", out);
  return out;
}

/** Next due schedule window (seconds) — used by /scanner status. */
export async function nextScanSeconds(): Promise<number | null> {
  const rows = (await unwrap(
    await db().from("job_schedules").select("name, interval_seconds, last_enqueued_at").eq("enabled", true),
    "nextScanSeconds",
  )) as Array<{ name: string; interval_seconds: number; last_enqueued_at: string | null }>;
  let best: number | null = null;
  const now = Date.now();
  for (const r of rows) {
    if (r.name !== "discover" && r.name !== "refresh_active") continue;
    const last = r.last_enqueued_at ? new Date(r.last_enqueued_at).getTime() : 0;
    const due = last + r.interval_seconds * 1000;
    const secs = Math.max(0, Math.round((due - now) / 1000));
    if (best === null || secs < best) best = secs;
  }
  return best;
}
