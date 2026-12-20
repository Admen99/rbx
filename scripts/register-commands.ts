/**
 * Register slash commands with Discord.
 *
 *   npm run register                → global commands (propagate ~1 h)
 *   DISCORD_GUILD_ID=… npm run register → single-guild (instant, dev)
 */

import { loadConfig, requireCore } from "../src/config";
import { registerCommands } from "../src/discord/rest";
import { COMMANDS } from "../src/discord/commands";

async function main(): Promise<void> {
  const cfg = loadConfig();
  requireCore(cfg, "register-commands");
  const guildId = cfg.discord.guildId || undefined;

  console.log(
    `Registering ${COMMANDS.length} commands ${guildId ? `to guild ${guildId}` : "globally"}…`,
  );
  const result = (await registerCommands(
    COMMANDS,
    guildId,
  )) as Array<{ name: string; id: string }>;

  console.log("Registered:");
  for (const cmd of result) console.log(`  ✓ /${cmd.name}  (${cmd.id})`);
  if (!guildId) {
    console.log("\nGlobal commands can take up to an hour to appear everywhere.");
    console.log("Tip: set DISCORD_GUILD_ID for instant guild-scoped registration.");
  }
}

main().catch((err) => {
  console.error("Failed to register commands:", err);
  process.exit(1);
});
