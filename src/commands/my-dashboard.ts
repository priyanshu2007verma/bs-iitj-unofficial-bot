import {
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { StudentDashboardService } from '../dashboard/services/student-dashboard.service.js';
import { logger } from '../shared/logger.js';

export const myDashboardDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('my-dashboard')
  .setDescription('Open your private interactive Student Dashboard (Academic Hub)');

export const handleMyDashboard: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId) {
    await interaction.reply({
      content: 'The Student Dashboard is only available inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Acknowledge immediately as ephemeral to prevent public leakage and avoid timeouts
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const dashboardService = StudentDashboardService.createDefault();
    const displayName =
      interaction.guild?.members.me?.displayName ||
      (interaction.member && 'displayName' in interaction.member
        ? (interaction.member as { displayName: string }).displayName
        : interaction.user.globalName || interaction.user.username);

    const avatarUrl = interaction.user.displayAvatarURL();

    const view = await dashboardService.renderHomeView({
      guildId: interaction.guildId,
      userId: interaction.user.id,
      displayName,
      avatarUrl,
    });

    await interaction.editReply({
      embeds: [view.embed],
      components: view.components,
    });
  } catch (err) {
    logger.error('Failed to open Student Dashboard for user', {
      guildId: interaction.guildId,
      userId: interaction.user.id,
      error: err instanceof Error ? err.message : String(err),
    });

    await interaction.editReply({
      content:
        'An error occurred while preparing your Student Dashboard. Please try again in a few moments.',
    });
  }
};

export const myDashboardCommand: Command = {
  data: myDashboardDefinition,
  execute: handleMyDashboard,
};
