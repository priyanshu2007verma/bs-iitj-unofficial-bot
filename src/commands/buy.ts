import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  GuildMember,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { EconomyService } from '../economy/services/economy.service.js';
import { MarketplaceService } from '../economy/services/marketplace.service.js';

export const buyDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('buy')
  .setDescription('Purchase an item or perk from the Bucks marketplace')
  .addStringOption((opt) =>
    opt
      .setName('item')
      .setDescription('The item ID to purchase')
      .setRequired(true)
      .addChoices(
        { name: '👑 VIP Role (B$5,000)', value: 'vip_role' },
        { name: '🎨 Custom Color Flair (B$1,500)', value: 'custom_color' },
        { name: '🌟 Hall of Fame Shoutout (B$3,000)', value: 'hall_of_fame' },
        { name: '🐕 Chancellor Shiba Charm (B$500)', value: 'shiba_charm' },
      ),
  );

export const handleBuy: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'The `/buy` command can only be used within a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Ephemeral confirmation receipt protects member privacy and avoids chat clutter
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const itemId = interaction.options.getString('item', true);
  const member = interaction.member as GuildMember;

  const marketplaceService = new MarketplaceService();
  const economyService = new EconomyService();

  try {
    const item = marketplaceService.getShopItem(itemId);
    if (!item) {
      await interaction.editReply({
        content: `❌ Unknown item ID \`${itemId}\`. View available items via \`/shop\`.`,
      });
      return;
    }

    const result = await marketplaceService.buyItem(
      interaction.guild,
      member,
      itemId,
      `${interaction.guildId}:${member.id}:${itemId}:${interaction.id}`,
    );

    const receiptEmbed = new EmbedBuilder()
      .setTitle('🧾 Bucks Marketplace Purchase Receipt')
      .setColor(0x2ecc71)
      .setDescription(`Successfully purchased **${item.name}**!`)
      .addFields(
        { name: 'Item', value: item.name, inline: true },
        {
          name: 'Price Paid',
          value: economyService.formatBucks(result.amountDeducted),
          inline: true,
        },
        {
          name: 'Previous Balance',
          value: economyService.formatBucks(result.previousBalance),
          inline: true,
        },
        {
          name: 'Remaining Balance',
          value: economyService.formatBucks(result.newBalance),
          inline: true,
        },
        {
          name: 'Delivery Status',
          value: `\`${result.status.toUpperCase()}\``,
          inline: true,
        },
        {
          name: 'Order Reference',
          value: `\`${result.purchaseId ?? 'N/A'}\``,
          inline: true,
        },
      );

    if (result.deliveryMessage) {
      receiptEmbed.addFields({
        name: 'Delivery Details & Activation',
        value: result.deliveryMessage,
        inline: false,
      });
    }

    receiptEmbed
      .setFooter({ text: 'Chief Meow Economy • Instant Delivery Ledger' })
      .setTimestamp();

    await interaction.editReply({ embeds: [receiptEmbed] });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Purchase transaction failed.';
    await interaction.editReply({
      content: `❌ ${msg}`,
    });
  }
};

export const buyCommand: Command = {
  data: buyDefinition,
  execute: handleBuy,
};
