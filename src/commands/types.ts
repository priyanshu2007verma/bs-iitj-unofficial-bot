import type {
  ChatInputCommandInteraction,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
} from 'discord.js';

export interface CommandDefinition {
  name: string;
  description: string;
  toJSON: () => RESTPostAPIChatInputApplicationCommandsJSONBody;
}

export type CommandHandler = (interaction: ChatInputCommandInteraction) => Promise<void>;

export type CommandData =
  | SlashCommandBuilder
  | SlashCommandSubcommandsOnlyBuilder
  | SlashCommandOptionsOnlyBuilder
  | CommandDefinition;

export interface Command {
  data: CommandData;
  execute: CommandHandler;
}
