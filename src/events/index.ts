import { Client, Events } from 'discord.js';
import { registerReadyEvent } from './ready.js';
import { registerInteractionCreateEvent } from './interactionCreate.js';
import { registerVoiceStateUpdateEvent } from './voiceStateUpdate.js';
import { registerMessageCreateEvent } from './messageCreate.js';
import { isPoolInitialized } from '../database/pool.js';
import { AutoModService } from '../moderation/index.js';
import { logger } from '../shared/logger.js';
import type { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';

export function registerEvents(
  client: Client,
  guildConfigRepo?: GuildConfigRepository,
  devGuildId?: string,
): void {
  registerReadyEvent(client, guildConfigRepo, devGuildId);
  registerInteractionCreateEvent(client);
  registerVoiceStateUpdateEvent(client);
  registerMessageCreateEvent(client);

  const autoMod = new AutoModService();
  client.on(Events.GuildMemberAdd, async (member) => {
    try {
      if (isPoolInitialized()) {
        await autoMod.handleGuildMemberAdd(member);
      }
    } catch (err) {
      logger.error('[GUILD_MEMBER_ADD] Unhandled error in Join Gate', err);
    }
  });
}

export * from './messageCreate.js';
