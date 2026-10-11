import type { Command, CommandDefinition } from './types.js';
import { pingCommand, pingDefinition } from './ping.js';
import { helpCommand, helpDefinition } from './help.js';
import { subjectsCommand, subjectsDefinition } from './subjects.js';
import { resourcesCommand, resourcesDefinition } from './resources.js';
import { searchCommand, searchDefinition } from './search.js';
import { resourceAddCommand, resourceAddDefinition } from './resource-add.js';
import { resourceRemoveCommand, resourceRemoveDefinition } from './resource-remove.js';

export * from './types.js';
export * from './ping.js';
export * from './help.js';
export * from './subjects.js';
export * from './resources.js';
export * from './search.js';
export * from './resource-add.js';
export * from './resource-remove.js';

export const commands: Command[] = [
  pingCommand,
  helpCommand,
  subjectsCommand,
  resourcesCommand,
  searchCommand,
  resourceAddCommand,
  resourceRemoveCommand,
];

export const commandDefinitions: CommandDefinition[] = [
  pingDefinition,
  helpDefinition,
  subjectsDefinition,
  resourcesDefinition,
  searchDefinition,
  resourceAddDefinition,
  resourceRemoveDefinition,
];

export const commandMap = new Map<string, Command>(
  commands.map((command) => [command.data.name, command]),
);
