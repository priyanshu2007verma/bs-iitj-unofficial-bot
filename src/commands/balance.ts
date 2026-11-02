import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { EconomyService } from '../economy/services/economy.service.js';
import { DAILY_COOLDOWN_SECONDS, WORK_COOLDOWN_SECONDS } from '../economy/types.js';

export const balanceDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('balance')
  .setDescription("Check your Bucks balance or view another member's balance")
  .addUserOption((option) =>
    option
      .setName('member')
      .setDescription('The member whose balance you want to check (defaults to yourself)')
      .setRequired(false),
  );

export const handleBalance: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'The `/balance` command can only be used within a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const targetUser = interaction.options.getUser('member') ?? interaction.user;

  if (targetUser.bot) {
    await interaction.reply({
      content: '🤖 Bots do not participate in the Bucks economy.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();

  try {
    const economyService = new EconomyService();
    const balanceRecord = await economyService.getBalance(interaction.guildId, targetUser.id);

    // Calculate daily status
    let dailyStatus = '✅ Ready to claim (`/daily`)';
    if (balanceRecord.lastDailyAt) {
      const elapsedSeconds = Math.floor((Date.now() - balanceRecord.lastDailyAt.getTime()) / 1000);
      if (elapsedSeconds < DAILY_COOLDOWN_SECONDS) {
        const remaining = DAILY_COOLDOWN_SECONDS - elapsedSeconds;
        dailyStatus = `⏳ On cooldown (${economyService.formatRemainingDuration(remaining)})`;
      }
    }

    // Calculate work status
    let workStatus = '✅ Ready to work (`/work`)';
    if (balanceRecord.lastWorkAt) {
      const elapsedSeconds = Math.floor((Date.now() - balanceRecord.lastWorkAt.getTime()) / 1000);
      if (elapsedSeconds < WORK_COOLDOWN_SECONDS) {
        const remaining = WORK_COOLDOWN_SECONDS - elapsedSeconds;
        workStatus = `⏳ On cooldown (${economyService.formatRemainingDuration(remaining)})`;
      }
    }

    const embed = new EmbedBuilder()
      .setTitle(`🪙 ${targetUser.username}'s Bucks Wallet`)
      .setColor(0xf1c40f)
      .setThumbnail(targetUser.displayAvatarURL())
      .addFields(
        {
          name: 'Current Balance',
          value: `**${economyService.formatBucks(balanceRecord.balance)}**`,
          inline: false,
        },
        {
          name: 'Daily Reward Status',
          value: dailyStatus,
          inline: true,
        },
        {
          name: 'Work Status',
          value: workStatus,
          inline: true,
        },
      )
      .setFooter({ text: 'Bucks is a virtual currency with no real-world monetary value.' })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Failed to retrieve balance.';
    await interaction.editReply({ content: `❌ ${errorMessage}` });
  }
};

export const balanceCommand: Command = {
  data: balanceDefinition,
  execute: handleBalance,
};
