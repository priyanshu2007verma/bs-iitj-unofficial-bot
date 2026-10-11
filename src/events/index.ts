import { Client } from 'discord.js';
import { registerReadyEvent } from './ready.js';
import { registerInteractionCreateEvent } from './interactionCreate.js';

export function registerEvents(client: Client): void {
  registerReadyEvent(client);
  registerInteractionCreateEvent(client);
}
