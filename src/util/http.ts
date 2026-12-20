/**
 * HTTP client with per-host rate limiting, timeouts, exponential
 * backoff + jitter, and Retry-After honouring. No request is ever
 * fabricated: failures surface as typed errors.
 */

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly url: string,
    public readonly bodySnippet: string,
    public readonly retryAfterMs: number | null,
  ) {
    super(`HTTP ${status} for ${url}: ${bodySnippet.slice(0, 200)}`);
    this.name = "HttpError";
  }
}

export interface HttpOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  retries?: number;
  /** Minimum spacing between requests to the same host (ms). */
  minIntervalMs?: number;
}

interface HostState {
  lastRequestAt: number;
  pausedUntil: number;
}

const hosts = new Map<string, HostState>();

function stateFor(url: string): HostState {
  const host = new URL(url).host;
  let s = hosts.get(host);
  if (!s) {
    s = { lastRequestAt: 0, pausedUntil: 0 };
    hosts.set(host, s);
  }
  return s;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function backoffMs(attempt: number): number {
  const base = Math.min(500 * 2 ** attempt, 30_000);
  return base + Math.floor(Math.random() * 250);
}

export async function request(url: string, opts: HttpOptions = {}): Promise<Response> {
  const {
    method = "GET",
    headers = {},
    body,
    timeoutMs = 15_000,
    retries = 4,
    minIntervalMs = 150,
  } = opts;

  const state = stateFor(url);
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    // per-host spacing + provider-imposed pause
    const now = Date.now();
    const wait = Math.max(state.pausedUntil - now, state.lastRequestAt + minIntervalMs - now, 0);
    if (wait > 0) await sleep(wait);
    state.lastRequestAt = Date.now();

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method, headers, body, signal: ctrl.signal });
      if (res.ok) return res;

      const snippet = await res.text().catch(() => "");
      const retryAfterHeader = res.headers.get("retry-after");
      const retryAfterMs = retryAfterHeader
        ? Number(retryAfterHeader) * 1000 || null
        : null;

      // Retry on rate limits and transient server errors only.
      if (res.status === 429 || res.status >= 500) {
        lastError = new HttpError(res.status, url, snippet, retryAfterMs);
        // A provider that explicitly demands a long cool-off gets one:
        // fail fast so the caller can circuit-break instead of burning
        // the whole retry budget sleeping (and hammering) during a ban window.
        if (res.status === 429 && retryAfterMs !== null && retryAfterMs >= 10_000) {
          // Cap the host pause — an unbounded Retry-After used to park
          // the whole worker for many minutes.
          state.pausedUntil = Date.now() + Math.min(retryAfterMs, 120_000);
          break;
        }
        const pause = Math.min(retryAfterMs ?? backoffMs(attempt), 120_000);
        state.pausedUntil = Date.now() + pause;
        await sleep(Math.min(pause, 60_000));
        continue;
      }
      throw new HttpError(res.status, url, snippet, retryAfterMs);
    } catch (err) {
      if (err instanceof HttpError && err.status !== 429 && err.status < 500) throw err;
      lastError = err;
      if (attempt === retries) break;
      await sleep(backoffMs(attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function getJson<T>(url: string, opts: HttpOptions = {}): Promise<T> {
  const res = await request(url, opts);
  return (await res.json()) as T;
}

export async function getText(url: string, opts: HttpOptions = {}): Promise<string> {
  const res = await request(url, opts);
  return await res.text();
}
