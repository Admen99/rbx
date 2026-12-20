/**
 * Daily cron (vercel.json → "0 0 * * *"): run the daily summary job
 * and a maintenance sweep. Protected by CRON_SECRET (Vercel sends
 * `authorization: Bearer <CRON_SECRET>` automatically when configured).
 *
 * NOTE: Vercel Hobby allows daily crons only — the 10-minute scan loop
 * runs in the Railway worker (see docs/DEPLOYMENT.md).
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { loadConfig } from "../../src/config";
import { enqueue } from "../../src/db/jobs";
import { schedulerTick } from "../../src/scanner/scheduler";

export const config = { maxDuration: 60 };

function authorized(req: IncomingMessage): boolean {
  const cfg = loadConfig();
  if (!cfg.cronSecret) return true; // secret not configured → allow (Vercel still checks cron auth)
  const auth = req.headers.authorization;
  return auth === `Bearer ${cfg.cronSecret}`;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!authorized(req)) {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: "unauthorized" }));
    return;
  }

  try {
    await schedulerTick();
    const summaryId = await enqueue("daily_summary", {}, { priority: 30, dedupeKey: `summary:${new Date().toISOString().slice(0, 10)}` });
    const maint = await Promise.all([
      enqueue("refresh_revenue", {}, { priority: 80, dedupeKey: `rev:${Date.now() / 3600000 | 0}` }),
      enqueue("refresh_creator", {}, { priority: 85, dedupeKey: `cre:${Date.now() / 3600000 | 0}` }),
      enqueue("prune_snapshots", {}, { priority: 200, dedupeKey: `prune:${new Date().toISOString().slice(0, 10)}` }),
    ]);
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, summaryId, maintenance: maint }));
  } catch (err) {
    console.error("cron failed", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ ok: false, error: String(err) }));
  }
}
