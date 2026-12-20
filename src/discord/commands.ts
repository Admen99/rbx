/**
 * Slash command definitions (registered by scripts/register-commands.ts).
 * Config/scanner commands require Manage Guild by default; handlers additionally
 * honour guild_settings.staff_role_ids.
 */

import type { RESTPostAPIApplicationCommandsJSONBody } from "discord.js";

const ADMIN = "8"; // Manage Guild

const channelTypes = [
  { name: "All Leads", value: "all_leads" },
  { name: "Hot Leads", value: "hot_leads" },
  { name: "Tiny Discords", value: "tiny_discords" },
  { name: "High Revenue", value: "high_revenue" },
  { name: "Trending Games", value: "trending_games" },
  { name: "Saved Leads", value: "saved_leads" },
  { name: "Contacted", value: "contacted" },
  { name: "Scanner Logs", value: "scanner_logs" },
  { name: "Daily Summary", value: "summary" },
];

export const COMMANDS: RESTPostAPIApplicationCommandsJSONBody[] = [
  {
    name: "scanner",
    description: "Control the 24/7 Roblox lead scanner",
    default_member_permissions: ADMIN,
    options: [
      { type: 1, name: "start", description: "Start scanning" },
      { type: 1, name: "stop", description: "Pause scanning for this server" },
      { type: 1, name: "status", description: "Live scanner status" },
      { type: 1, name: "run", description: "Run one discovery pass now" },
      { type: 1, name: "stats", description: "Lead statistics for this server" },
    ],
  },
  {
    name: "config",
    description: "Configure RoLeads filters, channels and thresholds",
    default_member_permissions: ADMIN,
    options: [
      {
        type: 1,
        name: "channel",
        description: "Set a routing channel",
        options: [
          { type: 3, name: "type", description: "Which channel", required: true, choices: channelTypes },
          { type: 7, name: "channel", description: "Target channel", required: true, channel_types: [0, 5] },
        ],
      },
      { type: 1, name: "min-ccu", description: "Minimum CCU filter", options: [{ type: 4, name: "value", description: "e.g. 1000", required: true }] },
      { type: 1, name: "max-ccu", description: "Maximum CCU filter", options: [{ type: 4, name: "value", description: "e.g. 4999", required: true }] },
      { type: 1, name: "interval", description: "Scan interval in minutes", options: [{ type: 4, name: "minutes", description: "2–120", required: true, min_value: 2, max_value: 120 }] },
      { type: 1, name: "min-score", description: "Minimum lead score to post", options: [{ type: 4, name: "value", description: "0–100", required: true, min_value: 0, max_value: 100 }] },
      { type: 1, name: "min-revenue", description: "Minimum estimated monthly revenue (USD)", options: [{ type: 10, name: "value", description: "e.g. 2500", required: true }] },
      { type: 1, name: "max-discord", description: "Maximum Discord-to-CCU ratio (0 = disabled)", options: [{ type: 10, name: "value", description: "e.g. 7", required: true }] },
      { type: 1, name: "require-discord", description: "Only post leads with a Discord", options: [{ type: 5, name: "enabled", description: "On/off", required: true }] },
      { type: 1, name: "exclude-contacted", description: "Skip already-contacted leads", options: [{ type: 5, name: "enabled", description: "On/off", required: true }] },
      { type: 1, name: "exclude-contacted-creators", description: "Skip games whose creator was contacted", options: [{ type: 5, name: "enabled", description: "On/off", required: true }] },
      {
        type: 1,
        name: "staff-roles",
        description: "Roles allowed to use config/scanner commands",
        options: [{ type: 8, name: "roles", description: "Staff roles", required: true }],
      },
      { type: 1, name: "view", description: "Show current configuration" },
      { type: 1, name: "reset", description: "Reset configuration to defaults" },
    ],
  },
  {
    name: "game",
    description: "Look up or refresh a Roblox experience",
    options: [
      {
        type: 1,
        name: "lookup",
        description: "Look up a game by URL or ID",
        options: [{ type: 3, name: "url-or-id", description: "Game URL, place ID or universe ID", required: true }],
      },
      {
        type: 1,
        name: "refresh",
        description: "Force-refresh a game's stats and score",
        options: [{ type: 3, name: "universe-id", description: "Universe ID", required: true }],
      },
    ],
  },
  {
    name: "leads",
    description: "Browse discovered leads",
    options: [
      { type: 1, name: "latest", description: "Most recent qualified leads" },
      { type: 1, name: "top", description: "Highest scoring leads" },
      { type: 1, name: "saved", description: "Leads saved in this server" },
      { type: 1, name: "contacted", description: "Contacted leads" },
      { type: 1, name: "ignored", description: "Ignored leads" },
      { type: 1, name: "random", description: "A random qualified lead" },
      {
        type: 1,
        name: "search",
        description: "Search leads by name",
        options: [{ type: 3, name: "name", description: "Game name fragment", required: true }],
      },
      { type: 1, name: "export", description: "Export leads as CSV (ephemeral)" },
    ],
  },
  {
    name: "creator",
    description: "Creator intelligence",
    options: [
      {
        type: 1,
        name: "lookup",
        description: "Look up a creator by ID",
        options: [
          { type: 3, name: "id", description: "User or group ID", required: true },
          { type: 3, name: "type", description: "Creator type", required: false, choices: [
            { name: "User", value: "User" },
            { name: "Group", value: "Group" },
          ] },
        ],
      },
    ],
  },
  {
    name: "discord",
    description: "Discord invite intelligence",
    options: [
      {
        type: 1,
        name: "lookup",
        description: "Validate a Discord invite",
        options: [{ type: 3, name: "invite", description: "discord.gg/code or full URL", required: true }],
      },
    ],
  },
  { name: "stats", description: "Lead statistics for this server" },
  { name: "help", description: "How RoLeads works" },
];
