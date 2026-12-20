/**
 * Protected job-tick endpoint: drains a bounded batch of queue jobs.
 * Useful as a fallback when the Railway worker is down, or for manual
 * triggering:  curl -X POST -H "authorization: Bearer $CRON_SECRET" \
 *                  https://<deployment>/api/jobs/tick
 *
 * Never loops forever: each invocation processes at most
 * MAX_PER_TICK jobs (serverless-safe).
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { loadConfig } from "../../src/config";
import { claim, complete, fail } from "../../src/db/jobs";
import { dispatch } from "../../src/scanner/jobs";
import { schedulerTick } from "../../src/scanner/scheduler";
import { logger } from "../../src/util/logger";

export const config = { maxDuration: 60 };

const MAX_PER_TICK = 10;

const log = logger("api.tick");

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const cfg = loadConfig();
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.end(JSON.stringify({ error: "method not allowed" }));
    return;
  }
  if (cfg.cronSecret && req.headers.authorization !== `Bearer ${cfg.cronSecret}`) {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: "unauthorized" }));
    return;
  }

  try {
    // First make sure interval schedules are enqueued.
    await schedulerTick().catch(() => undefined);

    const workerId = `vercel-${process.env.VERCEL_DEPLOYMENT_ID ?? "tick"}`;
    const jobs = await claim(workerId, MAX_PER_TICK, 240);
    let done = 0;
    let failed = 0;

    for (const job of jobs) {
      try {
        await dispatch(job);
        await complete(job.id, workerId);
        done++;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log.error("tick job failed", { id: job.id, type: job.type, error: message });
        await fail(job.id, workerId, message).catch(() => undefined);
        failed++;
      }
    }

    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, claimed: jobs.length, done, failed }));
  } catch (err) {
    log.error("tick failed", { error: String(err) });
    res.statusCode = 500;
    res.end(JSON.stringify({ ok: false, error: String(err) }));
  }
}
