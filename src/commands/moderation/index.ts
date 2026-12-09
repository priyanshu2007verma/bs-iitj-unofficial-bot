import type { Command, CommandDefinition } from '../types.js';
import { memberActionCommands } from './member-actions.js';
import { channelHygieneCommands, handleNukeConfirmButton } from './channel-hygiene.js';
import { caseNoteCommands } from './case-notes.js';
import { voiceRoleCommands } from './voice-role.js';

export * from './helpers.js';
export * from './member-actions.js';
export * from './channel-hygiene.js';
export * from './case-notes.js';
export * from './voice-role.js';

export const moderationCommands: Command[] = [
  ...memberActionCommands,
  ...channelHygieneCommands,
  ...caseNoteCommands,
  ...voiceRoleCommands,
];

export const moderationDefinitions: CommandDefinition[] = moderationCommands.map((c) => c.data);
export { handleNukeConfirmButton };
