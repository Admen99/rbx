import { describe, it, expect } from "vitest";
import {
  extractInviteCodes,
  parseGameInput,
  parseUniverseId,
  inviteUrl,
  gameUrl,
  creatorUrl,
  chunk,
} from "../src/util/ids";

describe("discord invite extraction", () => {
  it("finds discord.gg links", () => {
    expect(extractInviteCodes("join discord.gg/abc-123 now")).toEqual(["abc-123"]);
  });

  it("finds discord.com/invite links", () => {
    expect(extractInviteCodes("https://discord.com/invite/Roblox")).toEqual(["Roblox"]);
  });

  it("finds discordapp.com links", () => {
    expect(extractInviteCodes("https://discordapp.com/invite/test-server")).toEqual(["test-server"]);
  });

  it("dedupes and keeps order", () => {
    const text = "discord.gg/first and discord.gg/second then discord.gg/first again";
    expect(extractInviteCodes(text)).toEqual(["first", "second"]);
  });

  it("ignores non-invite discord URLs", () => {
    expect(extractInviteCodes("https://discord.com/channels/1/2/3")).toEqual([]);
    expect(extractInviteCodes("https://discord.gg/")).toEqual([]);
  });

  it("returns empty for text without invites", () => {
    expect(extractInviteCodes("great game, no links here")).toEqual([]);
  });

  it("inviteUrl builds canonical links", () => {
    expect(inviteUrl("abc")).toBe("https://discord.gg/abc");
  });
});

describe("game input parsing", () => {
  it("parses standard game URLs", () => {
    expect(parseGameInput("https://www.roblox.com/games/920587237/Adopt-Me")).toEqual({
      kind: "place",
      id: 920587237,
    });
  });

  it("parses bare numeric ids as ambiguous (place or universe)", () => {
    expect(parseGameInput("1234567890")).toEqual({ kind: "id", id: 1234567890 });
  });

  it("parses universe ids", () => {
    expect(parseUniverseId("999888777")).toBe(999888777);
    expect(parseUniverseId("not-a-number")).toBeNull();
  });

  it("rejects garbage", () => {
    expect(parseGameInput("hello world")).toBeNull();
  });
});

describe("urls", () => {
  it("builds game urls with slugs", () => {
    expect(gameUrl(123, "Trade To Be Rich")).toBe(
      "https://www.roblox.com/games/123/trade-to-be-rich",
    );
  });

  it("builds creator urls per type", () => {
    expect(creatorUrl(5, "Group")).toBe("https://www.roblox.com/groups/5/");
    expect(creatorUrl(5, "User")).toBe("https://www.roblox.com/users/5/profile");
  });
});

describe("chunk", () => {
  it("splits into ≤size pieces", () => {
    const parts = chunk([1, 2, 3, 4, 5], 2);
    expect(parts).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 3)).toEqual([]);
  });
});
