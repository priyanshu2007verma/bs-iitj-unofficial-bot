import { Client, GatewayIntentBits } from 'discord.js';
import type { Config } from '../config/index.js';
import { registerEvents } from '../events/index.js';
import { logger } from '../shared/logger.js';
import { isPoolInitialized, closeDatabasePool } from '../database/pool.js';

export function createDiscordClient(): Client {
  // Use minimum required Gateway intents for slash commands
  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
  });

  registerEvents(client);
  return client;
}

export function setupProcessErrorHandlers(): void {
  process.on('unhandledRejection', (reason: unknown) => {
    logger.error('Unhandled Promise Rejection', reason);
  });

  process.on('uncaughtException', (error: Error) => {
    logger.error('Uncaught Exception thrown', error);
    process.exit(1);
  });
}

export function setupGracefulShutdown(client: Client): void {
  let isShuttingDown = false;

  const handleShutdown = async (signal: string) => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;
    logger.info(`Received ${signal}. Initiating graceful shutdown...`);

    try {
      await client.destroy();
      logger.info('Discord client destroyed cleanly.');

      if (isPoolInitialized()) {
        await closeDatabasePool();
      }

      process.exit(0);
    } catch (err) {
      logger.error('Error during shutdown', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void handleShutdown('SIGINT'));
  process.on('SIGTERM', () => void handleShutdown('SIGTERM'));
}

export async function startBot(config: Config): Promise<Client> {
  setupProcessErrorHandlers();

  logger.info('Initializing Discord bot client...');
  const client = createDiscordClient();

  setupGracefulShutdown(client);

  logger.info('Logging in to Discord...');
  await client.login(config.DISCORD_BOT_TOKEN);

  return client;
}
