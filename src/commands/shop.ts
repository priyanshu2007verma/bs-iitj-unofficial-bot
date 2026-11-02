import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { EconomyService } from '../economy/services/economy.service.js';

export const shopDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('shop')
  .setDescription('Browse the Bucks reward shop for virtual items and server perks');

export const handleShop: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'The `/shop` command can only be used within a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();

  try {
    const economyService = new EconomyService();
    const items = economyService.getShopCatalog();

    const embed = new EmbedBuilder()
      .setTitle(`🛍️ ${interaction.guild.name} — Bucks Shop`)
      .setColor(0x9b59b6)
      .setDescription(
        'Welcome to the Chancellor Shiba Bucks Shop!\nEarn Bucks via `/daily`, `/work`, or `/pay`, and redeem them for server perks.',
      );

    for (const item of items) {
      embed.addFields({
        name: `${item.name} — ${economyService.formatBucks(item.price)}`,
        value: `${item.description}\n*Item ID: \`${item.id}\`*`,
        inline: false,
      });
    }

    embed
      .setFooter({
        text: 'Bucks and shop items are strictly virtual and have zero real-world monetary value.',
      })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Failed to load shop catalog.';
    await interaction.editReply({ content: `❌ ${errorMessage}` });
  }
};

export const shopCommand: Command = {
  data: shopDefinition,
  execute: handleShop,
};
