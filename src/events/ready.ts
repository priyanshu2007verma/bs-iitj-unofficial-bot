import { Client, Events } from 'discord.js';
import { logger } from '../shared/logger.js';

export function registerReadyEvent(client: Client): void {
  client.once(Events.ClientReady, (readyClient) => {
    logger.info(`Logged in and ready as ${readyClient.user.tag}`, {
      userId: readyClient.user.id,
      guildCount: readyClient.guilds.cache.size,
    });
  });
}
