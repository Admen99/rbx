/**
 * Discord Interactions endpoint (Vercel serverless function).
 * Set this URL in the Developer Portal:
 *   https://<your-deployment>/api/interactions
 *
 * Verifies the Ed25519 signature on every request, answers PINGs and
 * routes commands/buttons through the shared interaction router.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { verifyInteractionSignature } from "../src/interactions/verify";
import { routeInteraction } from "../src/interactions/router";
import { loadConfig } from "../src/config";
import type { APIInteraction } from "discord.js";

export const config = { api: { bodyParser: false } };

async function readRawBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  console.log(`[interactions] ${req.method} ${req.url}`);
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.end(JSON.stringify({ error: "method not allowed" }));
    return;
  }

  const cfg = loadConfig();
  const signature = req.headers["x-signature-ed25519"];
  const timestamp = req.headers["x-signature-timestamp"];
  if (typeof signature !== "string" || typeof timestamp !== "string" || !cfg.discord.publicKey) {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: "missing signature" }));
    return;
  }

  let body: string;
  try {
    body = await readRawBody(req);
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "bad body" }));
    return;
  }

  const valid = verifyInteractionSignature({
    publicKeyHex: cfg.discord.publicKey,
    signatureBase64: signature,
    timestamp,
    body,
  });
  const { createHash } = await import("node:crypto");
  const keySha = createHash("sha256").update(cfg.discord.publicKey.trim()).digest("hex").slice(0, 16);
  const bodySha = createHash("sha256").update(body).digest("hex").slice(0, 16);
  const sigBytes = Buffer.from(signature, "base64").length;
  const v = (msg: string) =>
    verifyInteractionSignature({
      publicKeyHex: cfg.discord.publicKey,
      signatureBase64: signature,
      timestamp: "",
      body: msg,
    });
  const variants = {
    ts_body: valid,
    body_only: v(body),
    body_ts: v(`${body}${timestamp}`),
    ts_only: v(timestamp),
  };
  console.log(
    `[interactions] ts=${timestamp} len=${body.length} sigBytes=${sigBytes} keySha=${keySha} bodySha=${bodySha} variants=${JSON.stringify(variants)}`,
  );
  if (!valid) {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: "invalid request signature" }));
    return;
  }

  let interaction: APIInteraction;
  try {
    interaction = JSON.parse(body) as APIInteraction;
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "invalid json" }));
    return;
  }

  let responded = false;
  const send = async (payload: unknown): Promise<void> => {
    if (responded) return;
    responded = true;
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(payload));
  };

  try {
    await routeInteraction(interaction, send as never);
    // routeInteraction always answers at least once (defer or reply);
    // if it somehow didn't, ack with a no-op to stop Discord retries.
    if (!responded) await send({ type: 6 });
  } catch (err) {
    console.error("interaction routing failed", err);
    if (!responded) {
      res.statusCode = 200;
      res.end(JSON.stringify({ type: 6 }));
    }
  }
}
