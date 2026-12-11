import { REST, Routes } from 'discord.js';
import { loadConfig, type Config } from '../config/index.js';
import { logger } from '../shared/logger.js';
import { getCommandDefinitions } from './index.js';

export interface SyncCommandsOptions {
  applicationId?: string;
  botToken?: string;
  guildId?: string;
  config?: Config;
  restClient?: Pick<REST, 'put'>;
}

export interface SyncCommandsResult {
  syncedCount: number;
  scope: 'guild' | 'global';
  guildId: string | null;
  commandNames: string[];
}

/**
 * Registers all active slash command definitions with Discord REST API.
 * Targets the configured guild when `guildId` is available, or falls back to global commands.
 */
export async function syncApplicationCommands(
  options: SyncCommandsOptions = {},
): Promise<SyncCommandsResult> {
  const config = options.config ?? loadConfig();
  const applicationId = options.applicationId ?? config.DISCORD_APPLICATION_ID;
  const botToken = options.botToken ?? config.DISCORD_BOT_TOKEN;
  const guildId =
    options.guildId !== undefined
      ? options.guildId
      : config.DISCORD_DEVELOPMENT_GUILD_ID || undefined;

  if (!applicationId) {
    throw new Error('Cannot sync slash commands: DISCORD_APPLICATION_ID / client user ID is missing.');
  }
  if (!botToken && !options.restClient) {
    throw new Error('Cannot sync slash commands: DISCORD_BOT_TOKEN is missing.');
  }

  const commandsPayload = getCommandDefinitions(config).map((cmd) => cmd.toJSON());
  const commandNames = commandsPayload.map((cmd) => cmd.name);
  const scope: 'guild' | 'global' = guildId ? 'guild' : 'global';

  logger.info(`[COMMANDS] Syncing ${commandsPayload.length} slash command(s)...`, {
    applicationId,
    scope,
    guildId: guildId ?? null,
  });

  const rest = options.restClient ?? new REST({ version: '10' }).setToken(botToken);
  const route = guildId
    ? Routes.applicationGuildCommands(applicationId, guildId)
    : Routes.applicationCommands(applicationId);

  const data = (await rest.put(route, {
    body: commandsPayload,
  })) as unknown[];

  const syncedCount = Array.isArray(data) ? data.length : commandsPayload.length;
  logger.info(`[COMMANDS] Successfully synced ${syncedCount} slash command(s).`, {
    applicationId,
    scope,
    guildId: guildId ?? null,
  });

  return {
    syncedCount,
    scope,
    guildId: guildId ?? null,
    commandNames,
  };
}

/**
 * Non-blocking startup wrapper so transient Discord REST errors or rate limits
 * never crash or delay bot initialization.
 */
export async function safeSyncApplicationCommandsOnStartup(
  options: SyncCommandsOptions = {},
): Promise<SyncCommandsResult | null> {
  try {
    return await syncApplicationCommands(options);
  } catch (err) {
    logger.warn('[COMMANDS] Startup slash command sync failed (non-fatal)', {
      error: err instanceof Error ? err.message : String(err),
      guildId: options.guildId ?? null,
    });
    return null;
  }
}
