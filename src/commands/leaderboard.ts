import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { EconomyService } from '../economy/services/economy.service.js';

export const leaderboardDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('leaderboard')
  .setDescription('View the top Bucks holders in the server');

export const handleLeaderboard: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'The `/leaderboard` command can only be used within a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();

  try {
    const economyService = new EconomyService();
    const topEntries = await economyService.getLeaderboard(interaction.guildId, 10);

    if (topEntries.length === 0) {
      await interaction.editReply({
        content:
          'No members have active Bucks accounts in this server yet! Run `/daily` or `/work` to get started.',
      });
      return;
    }

    const medals = ['🥇', '🥈', '🥉'];
    const rows = topEntries.map((entry) => {
      const rankBadge = medals[entry.rank - 1] ?? `**#${entry.rank}**`;
      return `${rankBadge} <@${entry.userId}> — **${economyService.formatBucks(entry.balance)}**`;
    });

    const embed = new EmbedBuilder()
      .setTitle(`🏆 ${interaction.guild.name} — Bucks Leaderboard`)
      .setColor(0xf39c12)
      .setDescription(rows.join('\n\n'))
      .setFooter({ text: 'Bucks is a virtual currency with no real-world monetary value.' })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Failed to retrieve leaderboard.';
    await interaction.editReply({ content: `❌ ${errorMessage}` });
  }
};

export const leaderboardCommand: Command = {
  data: leaderboardDefinition,
  execute: handleLeaderboard,
};
