import {
  ChannelType,
  ChatInputCommandInteraction,
  EmbedBuilder,
  Message,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextChannel,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { AcademicService } from '../academic/services/academic.service.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { checkStaffAuthorization } from '../shared/permissions.js';
import { logger } from '../shared/logger.js';

export const resourcePanelSetupDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('resource-panel-setup')
  .setDescription(
    'Deploy or update the permanent Academic Resource Hub panel in a channel (Staff only)',
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addChannelOption((opt) =>
    opt
      .setName('channel')
      .setDescription(
        'Target text channel (defaults to configured resources channel or current channel)',
      )
      .addChannelTypes(ChannelType.GuildText)
      .setRequired(false),
  );

export const handleResourcePanelSetup: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Enforce staff authorization before deferring
  checkStaffAuthorization(interaction);

  // Acknowledge promptly as ephemeral response
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guildConfigRepo = new GuildConfigRepository();
  const guildConfig = await guildConfigRepo.getGuildConfig(interaction.guildId);

  // Determine target channel
  const optionChannel = interaction.options.getChannel('channel');
  let targetChannel: TextChannel | null = null;

  if (optionChannel && optionChannel.type === ChannelType.GuildText) {
    targetChannel = optionChannel as TextChannel;
  } else if (guildConfig?.resourcesChannelId) {
    try {
      const fetched = await interaction.guild.channels.fetch(guildConfig.resourcesChannelId);
      if (fetched && fetched.type === ChannelType.GuildText) {
        targetChannel = fetched as TextChannel;
      }
    } catch (fetchErr) {
      logger.warn('Failed to fetch configured resources channel', {
        channelId: guildConfig.resourcesChannelId,
        error: fetchErr,
      });
    }
  }

  if (!targetChannel) {
    if (interaction.channel && interaction.channel.type === ChannelType.GuildText) {
      targetChannel = interaction.channel as TextChannel;
    } else {
      await interaction.editReply({
        content:
          '❌ Could not determine a valid text channel for the panel. Please specify the `channel` option or configure the resources channel.',
      });
      return;
    }
  }

  // Verify bot send permissions in target channel
  const botMember = interaction.guild.members.me;
  if (!botMember) {
    await interaction.editReply({
      content: '❌ Bot member details could not be retrieved in this server.',
    });
    return;
  }

  const permissions = targetChannel.permissionsFor(botMember);
  if (
    !permissions.has(PermissionFlagsBits.ViewChannel) ||
    !permissions.has(PermissionFlagsBits.SendMessages)
  ) {
    await interaction.editReply({
      content: `❌ Missing permissions to send messages in <#${targetChannel.id}>. Please grant View Channel and Send Messages.`,
    });
    return;
  }

  const academicService = new AcademicService();
  const panel = academicService.renderPermanentHomePanel();

  // Discover existing panel message in the target channel if pinned
  let existingMessage: Message | null = null;
  try {
    const pinnedMessages = await targetChannel.messages.fetchPinned();
    const messagesArray = Array.from(pinnedMessages.values());
    const found = messagesArray.find(
      (msg) =>
        msg.author.id === botMember.id &&
        msg.embeds.some((e) => e.title?.includes('Academic Resource Hub')),
    );
    if (found) {
      existingMessage = found;
    }
  } catch (pinFetchErr) {
    logger.warn('Could not fetch pinned messages; will search recent messages', {
      error: pinFetchErr,
    });
  }

  // Fallback: search last 20 messages in channel
  if (!existingMessage) {
    try {
      const recentMessages = await targetChannel.messages.fetch({ limit: 20 });
      const messagesArray = Array.from(recentMessages.values());
      const found = messagesArray.find(
        (msg) =>
          msg.author.id === botMember.id &&
          msg.embeds.some((e) => e.title?.includes('Academic Resource Hub')),
      );
      if (found) {
        existingMessage = found;
      }
    } catch (recentFetchErr) {
      logger.warn('Could not fetch recent messages', { error: recentFetchErr });
    }
  }

  let finalMessage: Message;
  let actionTaken: 'updated' | 'posted';

  if (existingMessage) {
    await existingMessage.edit({
      embeds: [panel.embed],
      components: panel.components,
    });
    finalMessage = existingMessage;
    actionTaken = 'updated';
  } else {
    finalMessage = await targetChannel.send({
      embeds: [panel.embed],
      components: panel.components,
    });
    actionTaken = 'posted';

    // Attempt to pin the new panel if permissions allow
    if (permissions.has(PermissionFlagsBits.ManageMessages)) {
      try {
        await finalMessage.pin();
      } catch (pinErr) {
        logger.warn('Failed to pin resource hub panel message', { error: pinErr });
      }
    }
  }

  // Update guild configuration if target channel differs from configured resources channel
  if (guildConfig?.resourcesChannelId !== targetChannel.id) {
    try {
      await guildConfigRepo.upsertGuildConfig(
        interaction.guildId,
        { resourcesChannelId: targetChannel.id },
        interaction.guild.name,
      );
    } catch (configErr) {
      logger.warn('Failed to persist resourcesChannelId in guild_config', { error: configErr });
    }
  }

  const resultEmbed = new EmbedBuilder()
    .setTitle(`✅ Resource Hub Panel ${actionTaken === 'updated' ? 'Updated' : 'Deployed'}`)
    .setColor(0x00ae86)
    .setDescription(
      `The permanent Resource Hub panel has been **${actionTaken}** in <#${targetChannel.id}>.\n\n` +
        `• **Message URL:** [Jump to Panel](${finalMessage.url})\n` +
        `• **Channel:** <#${targetChannel.id}>\n` +
        `• **Pinned:** ${finalMessage.pinned ? 'Yes 📌' : 'No (Grant Manage Messages to auto-pin)'}`,
    )
    .setFooter({ text: `Configured by ${interaction.user.tag}` })
    .setTimestamp();

  await interaction.editReply({
    embeds: [resultEmbed],
  });
};

export const resourcePanelSetupCommand: Command = {
  data: resourcePanelSetupDefinition,
  execute: handleResourcePanelSetup,
};
