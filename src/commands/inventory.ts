import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { MarketplaceService } from '../economy/services/marketplace.service.js';

export const inventoryDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('inventory')
  .setDescription("View your owned marketplace items, perks, and collectibles")
  .addUserOption((opt) =>
    opt
      .setName('member')
      .setDescription('The member whose inventory you want to view (defaults to yourself)')
      .setRequired(false),
  );

export const handleInventory: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'The `/inventory` command can only be used within a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const targetUser = interaction.options.getUser('member') ?? interaction.user;
  const isSelf = targetUser.id === interaction.user.id;

  if (targetUser.bot) {
    await interaction.reply({
      content: '🤖 Bots do not hold inventory items.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();

  try {
    const marketplaceService = new MarketplaceService();
    const inventory = await marketplaceService.getInventory(interaction.guildId, targetUser.id);
    const flair = await marketplaceService.getUserProfileFlair(interaction.guildId, targetUser.id);

    const embed = new EmbedBuilder()
      .setTitle(`🎒 ${targetUser.username}'s Inventory`)
      .setColor(flair.colorInt)
      .setThumbnail(targetUser.displayAvatarURL());

    if (inventory.length === 0) {
      embed.setDescription(
        `${isSelf ? 'You do not' : `${targetUser.username} does not`} currently own any items.\nBrowse the marketplace with \`/shop\` to acquire items!`,
      );
    } else {
      embed.setDescription(
        `Owned Items and Collectibles (${inventory.length}/4):\n` +
          `Use \`/use item:<item_id>\` to activate or customize an owned item.`,
      );

      for (const invItem of inventory) {
        const catalogItem = marketplaceService.getShopItem(invItem.itemId);
        const itemName = catalogItem?.name ?? invItem.itemId;
        const acquiredDate = `<t:${Math.floor(invItem.acquiredAt.getTime() / 1000)}:d>`;

        let statusDetails = `Acquired: ${acquiredDate}`;

        if (invItem.itemId === 'custom_color') {
          statusDetails += `\n🎨 Active Flair: **${flair.colorHex ? `\`${flair.colorHex}\`` : 'Default'}** (\`/use item:custom_color\`)`;
        } else if (invItem.itemId === 'shiba_charm') {
          statusDetails += `\n🐕 Featured on wallet profile card: **Active**`;
        } else if (invItem.itemId === 'vip_role') {
          statusDetails += `\n👑 VIP Status: **${flair.isVip ? 'Active Role' : 'Granted'}**`;
        } else if (invItem.itemId === 'hall_of_fame') {
          statusDetails += `\n🌟 Shoutout Service: Check status or submit via \`/use item:hall_of_fame\``;
        }

        embed.addFields({
          name: `${itemName} (Qty: ${invItem.quantity})`,
          value: statusDetails,
          inline: false,
        });
      }
    }

    // If viewing own inventory, show pending redemptions if any
    if (isSelf) {
      const redemptions = await marketplaceService.getRedemptions(
        interaction.guildId,
        undefined,
        targetUser.id,
      );
      if (redemptions.length > 0) {
        const redemptionSummary = redemptions
          .map(
            (r) =>
              `• **${r.itemId}** — Status: \`${r.status.toUpperCase()}\`${
                r.message ? ` — *"${r.message}"*` : ' *(Awaiting message submission)*'
              }`,
          )
          .join('\n');

        embed.addFields({
          name: '📋 Redemption Requests',
          value: redemptionSummary,
          inline: false,
        });
      }
    }

    embed
      .setFooter({ text: 'Chief Meow Marketplace • Persistent Item Storage' })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Failed to retrieve inventory.';
    await interaction.editReply({ content: `❌ ${msg}` });
  }
};

export const inventoryCommand: Command = {
  data: inventoryDefinition,
  execute: handleInventory,
};
