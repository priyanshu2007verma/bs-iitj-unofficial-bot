import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { EconomyService } from '../economy/services/economy.service.js';
import { buildXpLeaderboardEmbed, LevelsRepository } from '../levels/index.js';

export const leaderboardDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('leaderboard')
  .setDescription('View the server XP & Level leaderboard or on-demand Bucks standings')
  .addStringOption((opt) =>
    opt
      .setName('type')
      .setDescription('Leaderboard to display (defaults to XP & Levels)')
      .addChoices(
        { name: 'XP & Levels', value: 'xp' },
        { name: 'Bucks (B$)', value: 'bucks' },
      )
      .setRequired(false),
  );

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

  const mode = interaction.options.getString('type') ?? 'xp';

  if (mode === 'bucks') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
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

      const rows = topEntries.map((entry) => {
        const rankBadge = `\`#${String(entry.rank).padStart(2, '0')}\``;
        return `${rankBadge} <@${entry.userId}> — **${economyService.formatBucks(entry.balance)}**`;
      });

      const embed = new EmbedBuilder()
        .setAuthor({ name: `${interaction.guild.name.toUpperCase()} · ON-DEMAND ECONOMY` })
        .setTitle('◈ CHANCELLOR SHIBA BUCKS STANDINGS')
        .setColor(0xf59e0b)
        .setDescription(rows.join('\n'))
        .setFooter({ text: 'Bucks is a virtual community currency with no real-world value.' })
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to retrieve leaderboard.';
      await interaction.editReply({ content: `✕ ${errorMessage}` });
    }
    return;
  }

  await interaction.deferReply();
  const repo = new LevelsRepository();
  const data = await repo.listLeaderboard(interaction.guildId, 1, 10);
  const embed = buildXpLeaderboardEmbed(interaction.guild.name, data);
  await interaction.editReply({ embeds: [embed] });
};

export const leaderboardCommand: Command = {
  data: leaderboardDefinition,
  execute: handleLeaderboard,
};
