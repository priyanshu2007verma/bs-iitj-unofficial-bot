import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { EconomyService } from '../economy/services/economy.service.js';

export const dailyDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('daily')
  .setDescription('Claim your daily Bucks reward (B$100 every 24 hours)');

export const handleDaily: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'The `/daily` command can only be used within a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.user.bot) {
    await interaction.reply({
      content: '🤖 Bots cannot claim daily rewards.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();

  try {
    const economyService = new EconomyService();
    const result = await economyService.claimDaily(interaction.guildId, interaction.user.id);

    if (!result.success) {
      const waitTime = economyService.formatRemainingDuration(result.remainingSeconds);
      const embed = new EmbedBuilder()
        .setTitle('⏳ Daily Reward On Cooldown')
        .setColor(0xe67e22)
        .setDescription(
          `You have already claimed your daily reward today!\n\n**Time remaining:** ${waitTime}`,
        )
        .setFooter({ text: 'Daily reward resets 24 hours after your last claim.' })
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
      return;
    }

    const embed = new EmbedBuilder()
      .setTitle('🎁 Daily Reward Claimed!')
      .setColor(0x2ecc71)
      .setDescription(
        `You received **${economyService.formatBucks(result.claimedAmount)}**!\n\n` +
          `**New Balance:** ${economyService.formatBucks(result.newBalance)}`,
      )
      .setFooter({
        text: 'Come back in 24 hours for your next reward! Bucks has no real-money value.',
      })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Failed to claim daily reward.';
    await interaction.editReply({ content: `❌ ${errorMessage}` });
  }
};

export const dailyCommand: Command = {
  data: dailyDefinition,
  execute: handleDaily,
};
