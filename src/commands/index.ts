import type { Command, CommandDefinition } from './types.js';
import { pingCommand, pingDefinition } from './ping.js';
import { helpCommand, helpDefinition } from './help.js';
import { subjectsCommand, subjectsDefinition } from './subjects.js';
import { resourcesCommand, resourcesDefinition } from './resources.js';
import { searchCommand, searchDefinition } from './search.js';
import { resourceAddCommand, resourceAddDefinition } from './resource-add.js';
import { resourceRemoveCommand, resourceRemoveDefinition } from './resource-remove.js';
import { classAddCommand, classAddDefinition } from './class-add.js';
import { testAddCommand, testAddDefinition } from './test-add.js';
import { scheduleRemoveCommand, scheduleRemoveDefinition } from './schedule-remove.js';
import { scheduleStatusCommand, scheduleStatusDefinition } from './schedule-status.js';
import { classesCommand, classesDefinition } from './classes.js';
import { testsCommand, testsDefinition } from './tests.js';
import { scheduleCommand, scheduleDefinition } from './schedule.js';
import { remindersCommand, remindersDefinition } from './reminders.js';

export * from './types.js';
export * from './ping.js';
export * from './help.js';
export * from './subjects.js';
export * from './resources.js';
export * from './search.js';
export * from './resource-add.js';
export * from './resource-remove.js';
export * from './class-add.js';
export * from './test-add.js';
export * from './schedule-remove.js';
export * from './schedule-status.js';
export * from './classes.js';
export * from './tests.js';
export * from './schedule.js';
export * from './reminders.js';

export const commands: Command[] = [
  pingCommand,
  helpCommand,
  subjectsCommand,
  resourcesCommand,
  searchCommand,
  resourceAddCommand,
  resourceRemoveCommand,
  classAddCommand,
  testAddCommand,
  scheduleRemoveCommand,
  scheduleStatusCommand,
  classesCommand,
  testsCommand,
  scheduleCommand,
  remindersCommand,
];

export const commandDefinitions: CommandDefinition[] = [
  pingDefinition,
  helpDefinition,
  subjectsDefinition,
  resourcesDefinition,
  searchDefinition,
  resourceAddDefinition,
  resourceRemoveDefinition,
  classAddDefinition,
  testAddDefinition,
  scheduleRemoveDefinition,
  scheduleStatusDefinition,
  classesDefinition,
  testsDefinition,
  scheduleDefinition,
  remindersDefinition,
];

export const commandMap = new Map<string, Command>(
  commands.map((command) => [command.data.name, command]),
);
