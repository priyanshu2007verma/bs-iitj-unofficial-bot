import {
  ChatInputCommandInteraction,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { checkStaffAuthorization } from '../shared/permissions.js';
import { logger } from '../shared/logger.js';

export const sayDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('say')
  .setDescription('Send a plain text message as Chief Meow (Staff only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption((option) =>
    option
      .setName('message')
      .setDescription('The message text to send')
      .setRequired(true)
      .setMinLength(1)
      .setMaxLength(2000),
  );

export const handleSay: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // 1. Authorize staff / admin permissions
  checkStaffAuthorization(interaction);

  // 2. Extract and validate message text
  const message = interaction.options.getString('message', true);
  if (!message || message.trim().length === 0) {
    await interaction.reply({
      content: '❌ Cannot send an empty or whitespace-only message.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (message.length > 2000) {
    await interaction.reply({
      content: '❌ Message exceeds Discord\'s 2000-character limit.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // 3. Validate channel capability
  const channel = interaction.channel;
  if (!channel || !('send' in channel) || typeof channel.send !== 'function') {
    await interaction.reply({
      content: '❌ Cannot send messages in this channel.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // 4. Validate channel permissions if available
  if (
    interaction.guild.members.me &&
    'permissionsIn' in channel &&
    typeof channel.permissionsIn === 'function'
  ) {
    const permissions = channel.permissionsIn(interaction.guild.members.me);
    if (
      !permissions.has(PermissionFlagsBits.ViewChannel) ||
      !permissions.has(PermissionFlagsBits.SendMessages)
    ) {
      await interaction.reply({
        content: '❌ I do not have permission to send messages in this channel.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
  }

  // 5. Send plain text message with @everyone and @here mass mentions disabled
  try {
    await channel.send({
      content: message,
      allowedMentions: {
        parse: ['users', 'roles'], // Disables @everyone and @here mentions
      },
    });
  } catch (sendError) {
    const errorMsg =
      sendError instanceof Error ? sendError.message : String(sendError);
    logger.error('Failed to send message via /say', sendError);
    await interaction.reply({
      content: `❌ Failed to send message: ${errorMsg}`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // 6. Acknowledge ephemerally
  await interaction.reply({
    content: '✅ Message sent.',
    flags: MessageFlags.Ephemeral,
  });
};

export const sayCommand: Command = {
  data: sayDefinition,
  execute: handleSay,
};
