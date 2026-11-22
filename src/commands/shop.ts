import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChatInputCommandInteraction,
  ComponentType,
  EmbedBuilder,
  GuildMember,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { EconomyService } from '../economy/services/economy.service.js';
import { MarketplaceService } from '../economy/services/marketplace.service.js';
import { logger } from '../shared/logger.js';

export const shopDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('shop')
  .setDescription('Browse the Bucks reward marketplace for virtual perks and items');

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
    const marketplaceService = new MarketplaceService();
    const items = marketplaceService.getShopCatalog();

    const userBalanceRecord = await economyService.getBalance(
      interaction.guildId,
      interaction.user.id,
    );

    const embed = new EmbedBuilder()
      .setTitle(`🛍️ ${interaction.guild.name} — Bucks Marketplace 2.0`)
      .setColor(0x9b59b6)
      .setDescription(
        `Welcome to the Chancellor Shiba Marketplace!\n` +
          `Your Balance: **${economyService.formatBucks(userBalanceRecord.balance)}**\n` +
          `Earn Bucks via \`/daily\`, \`/work\`, or \`/pay\` and redeem them for server perks below.\n` +
          `To buy an item, click a button below or type \`/buy item:<item_id>\`.`,
      );

    const actionRow = new ActionRowBuilder<ButtonBuilder>();

    for (const item of items) {
      const availability = await marketplaceService.checkItemAvailability(
        interaction.guildId,
        interaction.user.id,
        item.id,
        interaction.member as GuildMember,
      );

      let statusBadge = '🟢 **Available**';
      if (availability.isOwned) {
        statusBadge = '📦 **Owned**';
      } else if (!availability.available) {
        statusBadge = `⚠️ **Unavailable** (${availability.reason})`;
      }

      embed.addFields({
        name: `${item.name} — ${economyService.formatBucks(item.price)}`,
        value:
          `${item.description}\n` +
          `✨ **Benefits:** ${item.benefits}\n` +
          `📊 **Status:** ${statusBadge}\n` +
          `🔑 **Item ID:** \`${item.id}\``,
        inline: false,
      });

      const button = new ButtonBuilder()
        .setCustomId(`shop_buy:${item.id}`)
        .setLabel(`Buy ${item.name.replace(/[^a-zA-Z0-9 ]/g, '').trim()} (${economyService.formatBucks(item.price)})`)
        .setStyle(availability.available ? ButtonStyle.Primary : ButtonStyle.Secondary)
        .setDisabled(!availability.available);

      actionRow.addComponents(button);
    }

    embed
      .setFooter({
        text: 'Bucks and marketplace perks are virtual and hold zero real-world cash value.',
      })
      .setTimestamp();

    const responseMsg = await interaction.editReply({
      embeds: [embed],
      components: [actionRow],
    });

    // Component collector for direct button purchases
    const collector = responseMsg.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: 60_000,
    });

    collector.on('collect', async (btnInteraction) => {
      if (btnInteraction.user.id !== interaction.user.id) {
        await btnInteraction.reply({
          content: '⛔ This shop session is for another member. Please run `/shop` yourself!',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await btnInteraction.deferReply({ flags: MessageFlags.Ephemeral });

      const itemId = btnInteraction.customId.replace('shop_buy:', '');
      try {
        const purchaseResult = await marketplaceService.buyItem(
          interaction.guild!,
          btnInteraction.member as GuildMember,
          itemId,
        );

        const item = marketplaceService.getShopItem(itemId);
        const receiptEmbed = new EmbedBuilder()
          .setTitle('🧾 Purchase Confirmation Receipt')
          .setColor(0x2ecc71)
          .setDescription(`Successfully purchased **${item?.name ?? itemId}**!`)
          .addFields(
            { name: 'Item', value: item?.name ?? itemId, inline: true },
            {
              name: 'Price Paid',
              value: economyService.formatBucks(purchaseResult.amountDeducted),
              inline: true,
            },
            {
              name: 'Remaining Balance',
              value: economyService.formatBucks(purchaseResult.newBalance),
              inline: true,
            },
            {
              name: 'Delivery Status',
              value: `\`${purchaseResult.status.toUpperCase()}\``,
              inline: true,
            },
            {
              name: 'Order Reference',
              value: `\`${purchaseResult.purchaseId ?? 'N/A'}\``,
              inline: true,
            },
          );

        if (purchaseResult.deliveryMessage) {
          receiptEmbed.addFields({
            name: 'Item Activation',
            value: purchaseResult.deliveryMessage,
            inline: false,
          });
        }

        receiptEmbed.setFooter({ text: 'Chief Meow Economy • Marketplace 2.0' }).setTimestamp();

        await btnInteraction.editReply({ embeds: [receiptEmbed] });
      } catch (buyErr) {
        const msg = buyErr instanceof Error ? buyErr.message : String(buyErr);
        await btnInteraction.editReply({
          content: `❌ ${msg}`,
        });
      }
    });

    collector.on('end', async () => {
      try {
        const disabledRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
          actionRow.components.map((btn) => ButtonBuilder.from(btn).setDisabled(true)),
        );
        await interaction.editReply({ components: [disabledRow] }).catch(() => {});
      } catch (e) {
        logger.debug('Shop collector end edit failed (safe to ignore)', { error: e });
      }
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Failed to load shop catalog.';
    await interaction.editReply({ content: `❌ ${errorMessage}` });
  }
};

export const shopCommand: Command = {
  data: shopDefinition,
  execute: handleShop,
};
