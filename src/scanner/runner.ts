/**
 * Queue runner: claims jobs with SKIP LOCKED (via RPC), executes them
 * with a concurrency cap, retries with exponential backoff (handled in
 * SQL fail_job) and recovers leases after crashes.
 *
 * This is a polling loop with sleeps — NOT a hot infinite loop. It runs
 * inside the Railway worker process (which stays awake thanks to the
 * Discord gateway WebSocket). Never deploy this loop to a Vercel
 * function: Vercel functions are invoked, they do not host loops.
 */

import { claim, complete, fail } from "../db/jobs";
import { dispatch } from "./jobs";
import { recordError } from "../db/logs";
import { logger } from "../util/logger";

const log = logger("runner");

export interface RunnerOptions {
  workerId: string;
  concurrency: number;
  pollMs: number;
  leaseSeconds?: number;
}

export class JobRunner {
  private running = false;
  private inFlight = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly opts: RunnerOptions;

  constructor(opts: RunnerOptions) {
    this.opts = opts;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    log.info("runner started", { worker: this.opts.workerId, concurrency: this.opts.concurrency });
    const tick = async () => {
      if (!this.running) return;
      try {
        await this.drainOnce();
      } catch (err) {
        log.error("runner tick failed", { error: String(err) });
      }
      if (this.running) {
        this.timer = setTimeout(() => void tick(), this.opts.pollMs);
      }
    };
    void tick();
  }

  async drainOnce(): Promise<number> {
    const capacity = this.opts.concurrency - this.inFlight;
    if (capacity <= 0) return 0;

    // Long jobs (discovery sweeps + enrichment) must outlive their lease:
      // a too-short lease makes crash-recovery double-run them.
      const jobs = await claim(this.opts.workerId, capacity, this.opts.leaseSeconds ?? 900);
    if (!jobs.length) return 0;

    await Promise.all(
      jobs.map(async (job) => {
        this.inFlight++;
        const startedAt = Date.now();
        try {
          const result = await dispatch(job);
          await complete(job.id, this.opts.workerId);
          log.info("job done", {
            id: job.id,
            type: job.type,
            ms: Date.now() - startedAt,
            attempts: job.attempts,
            result,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          log.error("job failed", {
            id: job.id,
            type: job.type,
            attempts: job.attempts,
            error: message,
          });
          await recordError(`job.${job.type}`, message, { jobId: job.id, attempts: job.attempts });
          try {
            await fail(job.id, this.opts.workerId, message);
          } catch (failErr) {
            log.error("fail_job errored", { id: job.id, error: String(failErr) });
          }
        } finally {
          this.inFlight--;
        }
      }),
    );
    return jobs.length;
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    log.info("runner stopped", { worker: this.opts.workerId });
  }
}
