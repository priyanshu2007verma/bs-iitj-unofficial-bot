import {
  ChannelType,
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type TextBasedChannel,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { isStaffOrNightMod } from '../shared/permissions.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { ServerOpsRepository, StickyService } from '../server-ops/index.js';

export const stickyDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('sticky')
  .setDescription('Manage sticky messages pinned to the bottom of active channels')
  .addSubcommand((sub) =>
    sub
      .setName('set')
      .setDescription('Set or update a sticky message for a channel')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Target text channel')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('content').setDescription('Sticky message body').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('title').setDescription('Optional embed title').setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('interval')
          .setDescription('Messages between reposts (1-50, default 5)')
          .setMinValue(1)
          .setMaxValue(50)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('remove')
      .setDescription('Remove a sticky message from a channel')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Target text channel')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName('list').setDescription('List all configured sticky messages in this server'),
  );

export const handleSticky: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({
      content: '`/sticky` can only be used inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guildConfig = await new GuildConfigRepository()
    .getGuildConfig(interaction.guildId)
    .catch(() => null);
  if (!isStaffOrNightMod(interaction, guildConfig)) {
    await interaction.reply({
      content: 'You do not have permission to manage sticky messages.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const sub = interaction.options.getSubcommand(true);
  const repo = new ServerOpsRepository();

  if (sub === 'set') {
    const channel = interaction.options.getChannel('channel', true);
    const content = interaction.options.getString('content', true);
    const title = interaction.options.getString('title');
    const interval = interaction.options.getInteger('interval') ?? 5;

    const saved = await repo.upsertStickyMessage({
      guildId: interaction.guildId,
      guildName: interaction.guild.name,
      channelId: channel.id,
      enabled: true,
      title,
      content,
      embedColor: '#5865F2',
      messageInterval: interval,
      cooldownSeconds: 15,
      createdBy: interaction.user.id,
    });

    const fetchedChannel = await interaction.guild.channels.fetch(channel.id).catch(() => null);
    if (fetchedChannel && 'send' in fetchedChannel) {
      await new StickyService(repo).repostSticky(
        fetchedChannel as unknown as TextBasedChannel,
        saved,
      );
    }

    await interaction.editReply(
      `Sticky message configured for <#${channel.id}> (reposting every **${interval}** messages).`,
    );
    return;
  }

  if (sub === 'remove') {
    const channel = interaction.options.getChannel('channel', true);
    const deleted = await repo.deleteStickyMessage(interaction.guildId, channel.id);
    await interaction.editReply(
      deleted
        ? `Removed sticky message from <#${channel.id}>.`
        : `No sticky message was configured for <#${channel.id}>.`,
    );
    return;
  }

  if (sub === 'list') {
    const items = await repo.listStickyMessages(interaction.guildId);
    if (items.length === 0) {
      await interaction.editReply('No sticky messages configured in this server.');
      return;
    }

    const embed = new EmbedBuilder()
      .setTitle('Configured Sticky Messages')
      .setColor(0x5865f2)
      .setDescription(
        items
          .map(
            (s) =>
              `<#${s.channelId}> — every **${s.messageInterval}** msgs (${s.enabled ? 'Enabled' : 'Paused'})\n> ${s.content.slice(0, 80)}`,
          )
          .join('\n\n'),
      );
    await interaction.editReply({ embeds: [embed] });
  }
};

export const stickyCommand: Command = {
  data: stickyDefinition,
  execute: handleSticky,
};
