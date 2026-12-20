/** Simple health probe (no secrets touched). */

import type { IncomingMessage, ServerResponse } from "node:http";

export default async function handler(_req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.statusCode = 200;
  res.end(JSON.stringify({ ok: true, service: "roleads", ts: new Date().toISOString() }));
}
