/** Minimal structured JSON logger with level filtering. */

export type LogLevel = "debug" | "info" | "warn" | "error";

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

let threshold: number = ORDER.info;

export function setLogLevel(level: LogLevel): void {
  threshold = ORDER[level];
}

function emit(level: LogLevel, source: string, message: string, ctx?: Record<string, unknown>): void {
  if (ORDER[level] < threshold) return;
  const line = JSON.stringify({
    t: new Date().toISOString(),
    level,
    source,
    message,
    ...(ctx ? { ctx } : {}),
  });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export function logger(source: string) {
  return {
    debug: (message: string, ctx?: Record<string, unknown>) => emit("debug", source, message, ctx),
    info: (message: string, ctx?: Record<string, unknown>) => emit("info", source, message, ctx),
    warn: (message: string, ctx?: Record<string, unknown>) => emit("warn", source, message, ctx),
    error: (message: string, ctx?: Record<string, unknown>) => emit("error", source, message, ctx),
  };
}
