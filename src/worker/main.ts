/**
 * RoLeads persistent worker (Railway / VPS).
 *
 * Runs three things in one process:
 *  1. Discord gateway connection (discord.js client) — keeps the bot
 *     online 24/7 and, on Railway Free, keeps the container awake
 *     (open WebSocket = outbound traffic).
 *  2. Queue runner — claims scanner_jobs with SKIP LOCKED and executes
 *     them with bounded concurrency, retries and crash recovery.
 *  3. Scheduler — calls scanner_tick() periodically so interval jobs
 *     (discover 10 min, refresh, discord 6 h, revenue 24 h, summary…)
 *     are enqueued even if pg_cron is disabled.
 *
 * If INTERACTION_HANDLER=gateway and no Interactions Endpoint URL is
 * set in the Developer Portal, interactions are handled here too.
 */

import { Client, GatewayIntentBits, Partials } from "discord.js";
import { loadConfig, requireCore } from "../config";
import { setLogLevel, logger } from "../util/logger";
import { JobRunner } from "../scanner/runner";
import { schedulerTick } from "../scanner/scheduler";
import { routeInteraction } from "../interactions/router";
import { sendInteractionCallback } from "../discord/rest";
import { recordLog } from "../db/logs";
import type { APIInteraction } from "discord.js";

const log = logger("worker");

async function main(): Promise<void> {
  const cfg = loadConfig();
  setLogLevel(cfg.logLevel);
  requireCore(cfg, "worker");

  log.info("RoLeads worker starting", {
    scanner: cfg.scannerEnabled,
    handler: cfg.interactionHandler,
    concurrency: cfg.workerConcurrency,
  });

  // ── Discord gateway ──
  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
    partials: [Partials.Channel],
  });

  client.once("ready", (c) => {
    log.info("discord gateway ready", { user: c.user.tag, guilds: c.guilds.cache.size });
    void recordLog("info", "worker", `Gateway connected as ${c.user.tag}`, {
      guilds: c.guilds.cache.size,
    });
  });

  client.on("error", (err) => log.error("gateway error", { error: String(err) }));

  if (cfg.interactionHandler === "gateway") {
    client.on("interactionCreate", (interaction) => {
      // Re-serialize into the raw API payload shape the shared router expects.
      const raw = interaction.toJSON() as unknown as APIInteraction & { token: string; id: string };
      void routeInteraction(raw, (body) =>
        sendInteractionCallback(raw.id, raw.token, body as never),
      ).catch((err) => log.error("gateway interaction failed", { error: String(err) }));
    });
    log.info("handling interactions over the gateway");
  }

  await client.login(cfg.discord.token);

  // ── Queue runner ──
  const runner = new JobRunner({
    workerId: `railway-${process.env.RAILWAY_SERVICE_NAME ?? "worker"}-${process.pid}`,
    concurrency: cfg.workerConcurrency,
    pollMs: cfg.workerPollMs,
    leaseSeconds: 900,
  });

  if (cfg.scannerEnabled) {
    runner.start();
  } else {
    log.warn("SCANNER_ENABLED=false — queue runner not started");
  }

  // ── Scheduler ──
  const scheduleTick = async () => {
    try {
      await schedulerTick();
    } catch (err) {
      log.warn("scheduler tick failed", { error: String(err) });
    }
  };
  await scheduleTick();
  // Fast scheduler: interval jobs (refresh_fast every 3 s, discover every
  // 60 s, …) are enqueued here; pg_cron's once-a-minute tick is only the
  // crash-proof backup. One cheap RPC per 2 s keeps sub-minute cadences
  // real without hammering the database.
  const scheduler = setInterval(scheduleTick, 2_000);

  // ── Graceful shutdown ──
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info("shutting down", { signal });
    clearInterval(scheduler);
    runner.stop();
    await recordLog("info", "worker", `Shutdown (${signal})`).catch(() => undefined);
    client.destroy();
    // let in-flight jobs finish their DB writes
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("unhandledRejection", (reason) => {
    log.error("unhandledRejection", { reason: String(reason) });
  });

  log.info("worker fully started");
}

main().catch((err) => {
  console.error("worker failed to start:", err);
  process.exit(1);
});
