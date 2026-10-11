import { Client, Events } from 'discord.js';
import { logger } from '../shared/logger.js';

export function registerReadyEvent(client: Client): void {
  client.once(Events.ClientReady, (readyClient) => {
    const hasMembersIntent = readyClient.options.intents.has('GuildMembers');
    logger.info(`Logged in and ready as ${readyClient.user.tag}`, {
      userId: readyClient.user.id,
      guildCount: readyClient.guilds.cache.size,
      hasGuildMembersIntent: hasMembersIntent,
    });
    if (!hasMembersIntent) {
      logger.warn(
        'Privileged GuildMembers intent is not enabled on Discord client. DM reminder broadcasts may not reach uncached members.',
      );
    }
  });
}
