import { db } from "./client";
import { logger, type LogLevel } from "../util/logger";

const log = logger("db.logs");

/** Persist a structured log row; never let persistence break the caller. */
export async function recordLog(
  level: LogLevel,
  source: string,
  message: string,
  context: Record<string, unknown> = {},
): Promise<void> {
  try {
    const { error } = await db().from("scanner_logs").insert({
      level,
      source,
      message: message.slice(0, 4000),
      context,
    });
    if (error) log.warn("failed to persist log row", { error: error.message });
  } catch (err) {
    log.warn("failed to persist log row", { error: String(err) });
  }
}

export async function recordError(
  source: string,
  message: string,
  context: Record<string, unknown> = {},
): Promise<void> {
  await recordLog("error", source, message, context);
}

/** Record an external provider request outcome for /scanner status. */
export async function recordProvider(
  provider: string,
  ok: boolean,
  errorMessage?: string,
): Promise<void> {
  try {
    const { data } = await db()
      .from("provider_status")
      .select("consecutive_failures, requests_total, requests_failed")
      .eq("provider", provider)
      .maybeSingle();
    if (!data) return;
    const patch: Record<string, unknown> = {
      requests_total: data.requests_total + 1,
      updated_at: new Date().toISOString(),
    };
    if (ok) {
      patch.last_success_at = new Date().toISOString();
      patch.consecutive_failures = 0;
      patch.last_error = null;
    } else {
      patch.requests_failed = data.requests_failed + 1;
      patch.consecutive_failures = data.consecutive_failures + 1;
      patch.last_error = (errorMessage ?? "unknown error").slice(0, 1000);
      patch.last_error_at = new Date().toISOString();
    }
    await db().from("provider_status").update(patch).eq("provider", provider);
  } catch (err) {
    log.warn("provider status update failed", { provider, error: String(err) });
  }
}
