import {
  ChatInputCommandInteraction,
  GuildMember,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { MarketplaceService } from '../economy/services/marketplace.service.js';
import { COLOR_FLAIR_PALETTE } from '../economy/types.js';

export const useDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('use')
  .setDescription('Activate, customize, or submit redemption for an owned marketplace item')
  .addStringOption((opt) =>
    opt
      .setName('item')
      .setDescription('The item to use or customize')
      .setRequired(true)
      .addChoices(
        { name: '🎨 Custom Color Flair', value: 'custom_color' },
        { name: '🌟 Hall of Fame Shoutout', value: 'hall_of_fame' },
        { name: '🐕 Chancellor Shiba Charm', value: 'shiba_charm' },
        { name: '👑 VIP Role Status', value: 'vip_role' },
      ),
  )
  .addStringOption((opt) =>
    opt
      .setName('color')
      .setDescription('Color choice for Custom Color Flair')
      .setRequired(false)
      .addChoices(...COLOR_FLAIR_PALETTE.map((c) => ({ name: `${c.name} (${c.hex})`, value: c.id }))),
  )
  .addStringOption((opt) =>
    opt
      .setName('message')
      .setDescription('Shoutout message for Hall of Fame (up to 280 characters)')
      .setRequired(false),
  )
  .addStringOption((opt) =>
    opt
      .setName('achievement')
      .setDescription('Optional milestone or achievement text for Hall of Fame')
      .setRequired(false),
  );

export const handleUse: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'The `/use` command can only be used within a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const itemId = interaction.options.getString('item', true);
  const colorId = interaction.options.getString('color') ?? undefined;
  const message = interaction.options.getString('message') ?? undefined;
  const achievement = interaction.options.getString('achievement') ?? undefined;

  const member = interaction.member as GuildMember;
  const marketplaceService = new MarketplaceService();

  try {
    const result = await marketplaceService.useItem(interaction.guild, member, itemId, {
      colorId,
      message,
      achievement,
    });

    if (result.embed) {
      await interaction.editReply({
        content: result.message,
        embeds: [result.embed],
      });
    } else {
      await interaction.editReply({
        content: result.message,
      });
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Item activation failed.';
    await interaction.editReply({ content: `❌ ${msg}` });
  }
};

export const useCommand: Command = {
  data: useDefinition,
  execute: handleUse,
};
