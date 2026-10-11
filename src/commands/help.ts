import { ChatInputCommandInteraction, EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';

export const helpDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('help')
  .setDescription('Display available commands and bot information');

export const handleHelp: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  const embed = new EmbedBuilder()
    .setTitle('BS IITJ Unofficial Bot')
    .setDescription(
      'Welcome to **BS IITJ Unofficial**! Below are the commands currently available in Phase 1:',
    )
    .setColor(0x5865f2)
    .addFields(
      {
        name: '`/ping`',
        value: 'Checks bot responsiveness, Gateway latency, and REST API roundtrip time.',
      },
      {
        name: '`/help`',
        value: 'Displays this command overview and status info.',
      },
    )
    .setFooter({
      text: 'BS IITJ Unofficial • Phase 1: Foundation',
    })
    .setTimestamp();

  await interaction.reply({
    embeds: [embed],
    ephemeral: true,
  });
};

export const helpCommand: Command = {
  data: helpDefinition,
  execute: handleHelp,
};
