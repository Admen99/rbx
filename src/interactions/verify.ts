/**
 * Discord Ed25519 request-signature verification using only node:crypto
 * (no extra dependency). Discord signs `timestamp + body` with the
 * application's key given in the Developer Portal.
 */

import { createPublicKey, verify as edVerify } from "node:crypto";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function verifyInteractionSignature(params: {
  publicKeyHex: string;
  signatureBase64: string;
  timestamp: string;
  body: string;
}): boolean {
  try {
    const raw = Buffer.from(params.publicKeyHex.trim(), "hex");
    if (raw.length !== 32) return false;
    const spki = Buffer.concat([ED25519_SPKI_PREFIX, raw]);
    const publicKey = createPublicKey({ key: spki, format: "der", type: "spki" });
    // Discord's X-Signature-Ed25519 header is a 128-char HEX string
    // (64 raw bytes). Base64 is kept as a fallback for tests/tooling.
    const sigStr = params.signatureBase64.trim();
    const signature = /^[0-9a-fA-F]{128}$/.test(sigStr)
      ? Buffer.from(sigStr, "hex")
      : Buffer.from(sigStr, "base64");
    if (signature.length !== 64) return false;
    const signed = Buffer.from(`${params.timestamp}${params.body}`, "utf8");
    return edVerify(null, signed, publicKey, signature);
  } catch {
    return false;
  }
}
