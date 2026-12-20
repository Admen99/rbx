import type { APIEmbed } from "discord.js";

export interface HandlerOutcome {
  ephemeral?: boolean;
  payload: {
    content?: string;
    embeds?: APIEmbed[];
    components?: unknown[];
    files?: Array<{ name: string; data: Buffer }>;
  };
}
