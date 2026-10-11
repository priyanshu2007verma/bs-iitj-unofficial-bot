import type { Command, CommandDefinition } from './types.js';
import { pingCommand, pingDefinition } from './ping.js';
import { helpCommand, helpDefinition } from './help.js';

export * from './types.js';
export * from './ping.js';
export * from './help.js';

export const commands: Command[] = [pingCommand, helpCommand];

export const commandDefinitions: CommandDefinition[] = [pingDefinition, helpDefinition];

export const commandMap = new Map<string, Command>(
  commands.map((command) => [command.data.name, command]),
);
