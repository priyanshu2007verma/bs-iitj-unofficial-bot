import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { EconomyService } from '../economy/services/economy.service.js';

export const payDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('pay')
  .setDescription('Transfer Bucks to another member in this server')
  .addUserOption((option) =>
    option.setName('member').setDescription('The recipient member').setRequired(true),
  )
  .addIntegerOption((option) =>
    option
      .setName('amount')
      .setDescription('Amount of Bucks to transfer')
      .setRequired(true)
      .setMinValue(1),
  );

export const handlePay: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'The `/pay` command can only be used within a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const recipient = interaction.options.getUser('member', true);
  const amountInput = interaction.options.getInteger('amount', true);

  if (recipient.bot) {
    await interaction.reply({
      content: '🤖 Bots cannot receive Bucks.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (recipient.id === interaction.user.id) {
    await interaction.reply({
      content: '❌ You cannot transfer Bucks to yourself.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (amountInput <= 0) {
    await interaction.reply({
      content: '❌ Transfer amount must be a positive integer.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();

  try {
    const economyService = new EconomyService();
    const result = await economyService.transfer(
      interaction.guildId,
      interaction.user.id,
      recipient.id,
      BigInt(amountInput),
      recipient.bot,
    );

    const embed = new EmbedBuilder()
      .setTitle('💸 Payment Successful')
      .setColor(0x2ecc71)
      .setDescription(
        `Successfully transferred **${economyService.formatBucks(result.amount)}** to <@${recipient.id}>!`,
      )
      .addFields({
        name: 'Your Remaining Balance',
        value: economyService.formatBucks(result.senderBalance),
        inline: true,
      })
      .setFooter({ text: 'Bucks is a virtual currency with no real-world monetary value.' })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Transfer failed.';
    await interaction.editReply({ content: `❌ ${errorMessage}` });
  }
};

export const payCommand: Command = {
  data: payDefinition,
  execute: handlePay,
};
