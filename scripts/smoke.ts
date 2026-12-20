/**
 * End-to-end smoke test: runs the REAL job queue against the REAL
 * Supabase database and REAL Roblox/Discord APIs. No mock data.
 *
 * Usage:
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/smoke.ts
 *
 * Bounded: stops when the due-queue is empty (twice) or the deadline hits.
 * Never posts to Discord (no guild_settings rows yet) but exercises
 * discovery, enrichment, scoring, snapshots and queue state transitions.
 */
import { JobRunner } from "../src/scanner/runner";
import { pendingCount } from "../src/db/jobs";

async function main(): Promise<void> {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
    process.exit(2);
  }

  const runner = new JobRunner({
    workerId: `smoke-${process.pid}`,
    concurrency: 2,
    pollMs: 1000,
    leaseSeconds: 900,
  });

  const deadline = Date.now() + 240_000; // hard cap: 4 minutes
  let processed = 0;
  let emptyStreak = 0;

  while (Date.now() < deadline) {
    const n = await runner.drainOnce();
    processed += n;
    if (n > 0) {
      emptyStreak = 0;
      console.log(`[smoke] processed batch of ${n} (total ${processed})`);
      continue;
    }
    emptyStreak += 1;
    const pending = await pendingCount();
    console.log(`[smoke] idle (streak ${emptyStreak}, pending=${pending})`);
    if (emptyStreak >= 2 && pending === 0) break;
    if (emptyStreak >= 4) break; // all remaining jobs are scheduled in the future
    await new Promise((r) => setTimeout(r, 3000));
  }

  console.log(`[smoke] done: processed=${processed} pending=${await pendingCount()}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[smoke] fatal:", err);
    process.exit(1);
  });
