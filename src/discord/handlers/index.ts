/** Command dispatch — routes APPLICATION_COMMAND interactions to handlers. */

import type { APIInteraction } from "discord.js";
import type { HandlerOutcome } from "./types";
import { handleScanner } from "./scanner";
import { handleConfig } from "./config";
import { handleGame } from "./game";
import { handleLeads } from "./leads";
import { handleCreator, handleDiscordLookup, handleStats, handleHelp } from "./lookups";
import { logger } from "../../util/logger";

const log = logger("handlers");

export async function handleCommand(interaction: APIInteraction): Promise<HandlerOutcome> {
  const data = interaction.data as { name: string };
  switch (data.name) {
    case "scanner":
      return handleScanner(interaction);
    case "config":
      return handleConfig(interaction);
    case "game":
      return handleGame(interaction);
    case "leads":
      return handleLeads(interaction);
    case "creator":
      return handleCreator(interaction);
    case "discord":
      return handleDiscordLookup(interaction);
    case "stats":
      return handleStats(interaction);
    case "help":
      return handleHelp();
    default:
      log.warn("unknown command", { name: data.name });
      return { ephemeral: true, payload: { content: "Unknown command." } };
  }
}

export { handleButton } from "./buttons";
export type { HandlerOutcome };
