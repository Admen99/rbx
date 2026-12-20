import { describe, it, expect } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import { verifyInteractionSignature } from "../src/interactions/verify";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const spkiDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
// strip the 12-byte SPKI header → raw 32-byte key (what Discord shows)
const rawKey = spkiDer.subarray(spkiDer.length - 32).toString("hex");

function signPayload(body: string, timestamp: string): string {
  const data = Buffer.from(timestamp + body, "utf8");
  return sign(null, data, privateKey).toString("base64");
}

describe("discord interaction signature verification", () => {
  const body = JSON.stringify({ type: 1, id: "1", token: "t" });
  const ts = "1700000000";

  it("accepts a correctly signed payload", () => {
    const sig = signPayload(body, ts);
    expect(
      verifyInteractionSignature({ publicKeyHex: rawKey, signatureBase64: sig, timestamp: ts, body }),
    ).toBe(true);
  });

  it("accepts a hex-encoded signature (Discord's real format)", () => {
    const data = Buffer.from(ts + body, "utf8");
    const hexSig = sign(null, data, privateKey).toString("hex");
    expect(hexSig).toHaveLength(128);
    expect(
      verifyInteractionSignature({ publicKeyHex: rawKey, signatureBase64: hexSig, timestamp: ts, body }),
    ).toBe(true);
  });

  it("rejects a tampered body", () => {
    const sig = signPayload(body, ts);
    expect(
      verifyInteractionSignature({
        publicKeyHex: rawKey,
        signatureBase64: sig,
        timestamp: ts,
        body: body + " ",
      }),
    ).toBe(false);
  });

  it("rejects a swapped timestamp", () => {
    const sig = signPayload(body, ts);
    expect(
      verifyInteractionSignature({
        publicKeyHex: rawKey,
        signatureBase64: sig,
        timestamp: "1700000001",
        body,
      }),
    ).toBe(false);
  });

  it("rejects a wrong key", () => {
    const other = generateKeyPairSync("ed25519");
    const otherDer = other.publicKey.export({ type: "spki", format: "der" }) as Buffer;
    const otherRaw = otherDer.subarray(otherDer.length - 32).toString("hex");
    const sig = signPayload(body, ts);
    expect(
      verifyInteractionSignature({ publicKeyHex: otherRaw, signatureBase64: sig, timestamp: ts, body }),
    ).toBe(false);
  });

  it("rejects malformed input without throwing", () => {
    expect(
      verifyInteractionSignature({ publicKeyHex: "zz", signatureBase64: "??", timestamp: ts, body }),
    ).toBe(false);
    expect(
      verifyInteractionSignature({ publicKeyHex: rawKey, signatureBase64: "AA", timestamp: ts, body }),
    ).toBe(false);
  });
});
