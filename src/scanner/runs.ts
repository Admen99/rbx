import { db, unwrap } from "../db/client";

/** Track scan progress for /scanner status and dashboards. */
export async function startRun(type: string): Promise<number> {
  const row = await unwrap(
    await db().from("scanner_runs").insert({ type, status: "running" }).select("id").single(),
    "startRun",
  );
  return (row as { id: number }).id;
}

export async function finishRun(
  id: number,
  status: "ok" | "error",
  stats: Record<string, unknown> = {},
  error?: string,
): Promise<void> {
  await unwrap(
    await db()
      .from("scanner_runs")
      .update({
        status,
        finished_at: new Date().toISOString(),
        stats,
        error: error ?? null,
      })
      .eq("id", id),
    "finishRun",
  );
}
