import { Client } from 'discord.js';
import { registerReadyEvent } from './ready.js';
import { registerInteractionCreateEvent } from './interactionCreate.js';
import { registerVoiceStateUpdateEvent } from './voiceStateUpdate.js';
import { registerMessageCreateEvent } from './messageCreate.js';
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
}

export * from './messageCreate.js';
