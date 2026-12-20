import { db, unwrap } from "./client";
import type { JobRow } from "../types";

export type JobType =
  | "discover"
  | "refresh_fast"
  | "refresh_active"
  | "refresh_inactive"
  | "refresh_discord"
  | "refresh_revenue"
  | "refresh_creator"
  | "enrich_game"
  | "score_game"
  | "post_lead"
  | "daily_summary"
  | "prune_snapshots";

export async function enqueue(
  type: JobType,
  payload: Record<string, unknown> = {},
  opts: { runAfter?: Date; priority?: number; dedupeKey?: string; maxAttempts?: number } = {},
): Promise<number | null> {
  const { data, error } = await db().rpc("enqueue_job", {
    p_type: type,
    p_payload: payload,
    p_run_after: (opts.runAfter ?? new Date()).toISOString(),
    p_priority: opts.priority ?? 100,
    p_dedupe: opts.dedupeKey ?? null,
    p_max_attempts: opts.maxAttempts ?? 5,
  });
  if (error) throw new Error(`enqueue_job(${type}): ${error.message}`);
  return data as number | null;
}

export async function claim(workerId: string, limit: number, leaseSeconds = 300): Promise<JobRow[]> {
  const data = await unwrap(
    await db().rpc("claim_jobs", {
      p_worker: workerId,
      p_limit: limit,
      p_lease_seconds: leaseSeconds,
    }),
    "claim_jobs",
  );
  return (data ?? []) as JobRow[];
}

export async function complete(id: number, workerId: string): Promise<void> {
  const { error } = await db().rpc("complete_job", { p_id: id, p_worker: workerId });
  if (error) throw new Error(`complete_job(${id}): ${error.message}`);
}

export async function fail(id: number, workerId: string, err: string): Promise<void> {
  const { error } = await db().rpc("fail_job", { p_id: id, p_worker: workerId, p_error: err });
  if (error) throw new Error(`fail_job(${id}): ${error.message}`);
}

export async function pendingCount(): Promise<number> {
  const res = await db()
    .from("scanner_jobs")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending");
  if (res.error) throw new Error(`pendingCount: ${res.error.message}`);
  return res.count ?? 0;
}
