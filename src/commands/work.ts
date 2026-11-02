import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { EconomyService } from '../economy/services/economy.service.js';

const WORK_FLAVORS = [
  '💻 You fixed a critical bug in the department repository and earned',
  '📚 You organized study notes for the upcoming midterm and earned',
  '🐕 You walked Chancellor Shiba around campus and earned',
  '☕ You managed the campus coffee booth during peak hours and earned',
  '📝 You peer-reviewed five student project proposals and earned',
  '🛠️ You calibrated lab equipment in the computing center and earned',
];

export const workDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('work')
  .setDescription('Work a shift to earn Bucks (B$20–60, 1-hour cooldown)');

export const handleWork: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'The `/work` command can only be used within a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.user.bot) {
    await interaction.reply({
      content: '🤖 Bots cannot work shifts.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();

  try {
    const economyService = new EconomyService();
    const result = await economyService.claimWork(interaction.guildId, interaction.user.id);

    if (!result.success) {
      const waitTime = economyService.formatRemainingDuration(result.remainingSeconds);
      const embed = new EmbedBuilder()
        .setTitle('⏳ Resting Between Shifts')
        .setColor(0xe67e22)
        .setDescription(
          `You are currently exhausted from your last shift!\n\n**Time remaining:** ${waitTime}`,
        )
        .setFooter({ text: 'You can work once every hour.' })
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
      return;
    }

    const randomFlavor = WORK_FLAVORS[Math.floor(Math.random() * WORK_FLAVORS.length)];
    const embed = new EmbedBuilder()
      .setTitle('💼 Work Shift Complete!')
      .setColor(0x3498db)
      .setDescription(
        `${randomFlavor} **${economyService.formatBucks(result.claimedAmount)}**!\n\n` +
          `**New Balance:** ${economyService.formatBucks(result.newBalance)}`,
      )
      .setFooter({ text: 'Take a break! You can work again in 1 hour.' })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Failed to complete work shift.';
    await interaction.editReply({ content: `❌ ${errorMessage}` });
  }
};

export const workCommand: Command = {
  data: workDefinition,
  execute: handleWork,
};
