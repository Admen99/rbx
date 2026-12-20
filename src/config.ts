/** Centralised environment configuration with validation helpers. */

function str(key: string, fallback = ""): string {
  const v = process.env[key];
  return v === undefined || v === "" ? fallback : v.trim();
}

function int(key: string, fallback: number): number {
  const v = process.env[key];
  if (!v) return fallback;
  const n = Number.parseInt(v, 10);
  if (Number.isNaN(n)) throw new Error(`Env ${key} must be an integer, got "${v}"`);
  return n;
}

function bool(key: string, fallback: boolean): boolean {
  const v = process.env[key];
  if (v === undefined || v === "") return fallback;
  return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

export interface AppConfig {
  discord: {
    token: string;
    applicationId: string;
    publicKey: string;
    guildId: string;
    /** Guilds where the bot is allowed to operate (private-bot lock). */
    allowedGuildIds: Set<string>;
  };
  supabase: {
    url: string;
    serviceRoleKey: string;
  };
  baseUrl: string;
  cronSecret: string;
  rostatsApiKey: string;
  robloxSessionCookie: string;
  scannerEnabled: boolean;
  workerConcurrency: number;
  workerPollMs: number;
  logLevel: "debug" | "info" | "warn" | "error";
  interactionHandler: "http" | "gateway";
}

export function loadConfig(): AppConfig {
  const level = str("LOG_LEVEL", "info");
  if (!["debug", "info", "warn", "error"].includes(level)) {
    throw new Error(`LOG_LEVEL must be debug|info|warn|error, got "${level}"`);
  }
  const handler = str("INTERACTION_HANDLER", "http");
  if (!["http", "gateway"].includes(handler)) {
    throw new Error(`INTERACTION_HANDLER must be http|gateway, got "${handler}"`);
  }
  return {
    discord: {
      token: str("DISCORD_BOT_TOKEN"),
      applicationId: str("DISCORD_APPLICATION_ID"),
      publicKey: str("DISCORD_PUBLIC_KEY"),
      guildId: str("DISCORD_GUILD_ID"),
      allowedGuildIds: new Set(
        (str("ALLOWED_GUILD_IDS") || str("DISCORD_GUILD_ID"))
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
      ),
    },
    supabase: {
      url: str("SUPABASE_URL"),
      serviceRoleKey: str("SUPABASE_SERVICE_ROLE_KEY"),
    },
    baseUrl: str("BASE_URL").replace(/\/+$/, ""),
    cronSecret: str("CRON_SECRET"),
    rostatsApiKey: str("ROSTATS_API_KEY"),
    robloxSessionCookie: str("ROBLOSECURITY"),
    scannerEnabled: bool("SCANNER_ENABLED", true),
    workerConcurrency: int("WORKER_CONCURRENCY", 3),
    workerPollMs: int("WORKER_POLL_MS", 5000),
    logLevel: level as AppConfig["logLevel"],
    interactionHandler: handler as AppConfig["interactionHandler"],
  };
}

/** Fails fast in entrypoints that cannot run without core secrets. */
export function requireCore(cfg: AppConfig, where: string): void {
  const missing: string[] = [];
  if (!cfg.discord.token) missing.push("DISCORD_BOT_TOKEN");
  if (!cfg.discord.applicationId) missing.push("DISCORD_APPLICATION_ID");
  if (!cfg.supabase.url) missing.push("SUPABASE_URL");
  if (!cfg.supabase.serviceRoleKey) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  if (missing.length) {
    throw new Error(`${where}: missing required env vars: ${missing.join(", ")}`);
  }
}
