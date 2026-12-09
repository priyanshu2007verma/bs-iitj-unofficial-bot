import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextChannel,
  type GuildTextBasedChannel,
} from 'discord.js';
import type { Command } from '../types.js';
import { filterPurgeMessages, ModerationService } from '../../moderation/index.js';
import { ensureModPermission } from './helpers.js';

export const purgeCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Bulk-delete 2 to 100 recent messages with optional filters')
    .addIntegerOption((o) =>
      o
        .setName('count')
        .setDescription('Number of messages to scan (2-100)')
        .setMinValue(2)
        .setMaxValue(100)
        .setRequired(true),
    )
    .addUserOption((o) => o.setName('user').setDescription('Only delete messages from this user'))
    .addBooleanOption((o) => o.setName('bots_only').setDescription('Only delete bot messages'))
    .addBooleanOption((o) => o.setName('links_only').setDescription('Only delete messages with links'))
    .addStringOption((o) =>
      o.setName('contains').setDescription('Only delete messages containing this text'),
    ),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ManageMessages))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const count = interaction.options.getInteger('count', true);
    const filterUser = interaction.options.getUser('user');
    const botsOnly = interaction.options.getBoolean('bots_only') ?? false;
    const linksOnly = interaction.options.getBoolean('links_only') ?? false;
    const contains = interaction.options.getString('contains') ?? undefined;

    const channel = interaction.channel as GuildTextBasedChannel | null;
    if (!channel || !('bulkDelete' in channel)) {
      await interaction.editReply('■ This channel does not support bulk message deletion.');
      return;
    }

    const fetched = await channel.messages.fetch({ limit: count });
    const eligible = filterPurgeMessages(Array.from(fetched.values()), {
      userId: filterUser?.id,
      botsOnly,
      linksOnly,
      contains,
    });

    if (eligible.length === 0) {
      await interaction.editReply('■ No eligible messages (<14 days old) matched your filters.');
      return;
    }

    const deleted = await channel.bulkDelete(eligible, true);
    const summaryParts = [
      filterUser ? `user:${filterUser.tag}` : null,
      botsOnly ? 'bots_only' : null,
      linksOnly ? 'links_only' : null,
      contains ? `contains:"${contains}"` : null,
    ].filter(Boolean);

    await new ModerationService().logPurgeSummary({
      guild: interaction.guild!,
      channelId: channel.id,
      moderatorId: interaction.user.id,
      deletedCount: deleted.size,
      filter: summaryParts.length > 0 ? summaryParts.join(', ') : 'all',
    });

    await interaction.editReply(
      `◈ Deleted **${deleted.size}** message(s) in <#${channel.id}>.`,
    );
  },
};

export const slowmodeCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('slowmode')
    .setDescription('Set channel slowmode in seconds (0 to disable, max 21600)')
    .addIntegerOption((o) =>
      o
        .setName('seconds')
        .setDescription('Slowmode delay in seconds (0-21600)')
        .setMinValue(0)
        .setMaxValue(21600)
        .setRequired(true),
    )
    .addChannelOption((o) =>
      o
        .setName('channel')
        .setDescription('Target channel (defaults to current)')
        .addChannelTypes(ChannelType.GuildText),
    ),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ManageChannels))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const seconds = interaction.options.getInteger('seconds', true);
    const ch = (interaction.options.getChannel('channel') ?? interaction.channel) as TextChannel | null;
    if (!ch || !('setRateLimitPerUser' in ch)) {
      await interaction.editReply('■ Slowmode can only be set on a standard text channel.');
      return;
    }

    await ch.setRateLimitPerUser(seconds, `Slowmode updated by ${interaction.user.tag}`);
    await new ModerationService().logSimpleModAction({
      guild: interaction.guild!,
      title: 'Channel Slowmode Updated',
      fields: [
        { name: '◉ Channel', value: `<#${ch.id}>`, inline: true },
        { name: '◈ Moderator', value: `<@${interaction.user.id}>`, inline: true },
        { name: '▸ Delay', value: seconds === 0 ? 'Disabled' : `${seconds}s`, inline: true },
      ],
    });

    await interaction.editReply(
      seconds === 0
        ? `◈ Slowmode disabled in <#${ch.id}>.`
        : `◈ Slowmode set to **${seconds}s** in <#${ch.id}>.`,
    );
  },
};

export const lockCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('lock')
    .setDescription('Lock a text channel so @everyone cannot send messages')
    .addChannelOption((o) =>
      o
        .setName('channel')
        .setDescription('Channel to lock (defaults to current)')
        .addChannelTypes(ChannelType.GuildText),
    )
    .addStringOption((o) => o.setName('reason').setDescription('Reason for locking')),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ManageChannels))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const ch = (interaction.options.getChannel('channel') ?? interaction.channel) as TextChannel | null;
    const reason = interaction.options.getString('reason') ?? 'Channel locked by staff';
    if (!ch || !('permissionOverwrites' in ch)) {
      await interaction.editReply('■ Target channel cannot be locked.');
      return;
    }

    await ch.permissionOverwrites.edit(interaction.guildId!, { SendMessages: false }, { reason });
    await new ModerationService().logSimpleModAction({
      guild: interaction.guild!,
      title: 'Channel Locked',
      color: 0xf59e0b,
      fields: [
        { name: '◉ Channel', value: `<#${ch.id}>`, inline: true },
        { name: '◈ Moderator', value: `<@${interaction.user.id}>`, inline: true },
        { name: '▸ Reason', value: reason },
      ],
    });

    await interaction.editReply(`◈ Locked <#${ch.id}> for \`@everyone\`.`);
  },
};

export const unlockCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('unlock')
    .setDescription('Unlock a text channel so @everyone can send messages again')
    .addChannelOption((o) =>
      o
        .setName('channel')
        .setDescription('Channel to unlock (defaults to current)')
        .addChannelTypes(ChannelType.GuildText),
    )
    .addStringOption((o) => o.setName('reason').setDescription('Reason for unlocking')),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ManageChannels))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const ch = (interaction.options.getChannel('channel') ?? interaction.channel) as TextChannel | null;
    const reason = interaction.options.getString('reason') ?? 'Channel unlocked by staff';
    if (!ch || !('permissionOverwrites' in ch)) {
      await interaction.editReply('■ Target channel cannot be unlocked.');
      return;
    }

    await ch.permissionOverwrites.edit(interaction.guildId!, { SendMessages: null }, { reason });
    await new ModerationService().logSimpleModAction({
      guild: interaction.guild!,
      title: 'Channel Unlocked',
      color: 0x10b981,
      fields: [
        { name: '◉ Channel', value: `<#${ch.id}>`, inline: true },
        { name: '◈ Moderator', value: `<@${interaction.user.id}>`, inline: true },
        { name: '▸ Reason', value: reason },
      ],
    });

    await interaction.editReply(`◈ Unlocked <#${ch.id}> for \`@everyone\`.`);
  },
};

export const nukeCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('nuke')
    .setDescription('Clone and delete the current channel to wipe all messages (requires confirmation)'),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ManageChannels))) return;
    if (!interaction.channel || interaction.channel.type !== ChannelType.GuildText) {
      await interaction.reply({
        content: '■ Only standard text channels can be nuked.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`mod:nuke_confirm:${interaction.channelId}:${interaction.user.id}`)
        .setLabel('■ Confirm Nuke Channel')
        .setStyle(ButtonStyle.Danger),
    );

    await interaction.reply({
      content: `◈ Are you sure you want to clone and delete <#${interaction.channelId}>? This permanently wipes all message history.`,
      components: [row],
      flags: MessageFlags.Ephemeral,
    });
  },
};

export async function handleNukeConfirmButton(interaction: ButtonInteraction): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [, , channelId, requesterId] = interaction.customId.split(':');
  if (interaction.user.id !== requesterId) {
    await interaction.reply({
      content: '■ Only the moderator who initiated `/nuke` can confirm it.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const ch = interaction.guild.channels.cache.get(channelId ?? '');
  if (!ch || ch.type !== ChannelType.GuildText) {
    await interaction.update({ content: '■ Channel no longer exists.', components: [] });
    return;
  }

  await interaction.update({ content: '◈ Nuking channel...', components: [] });
  const position = ch.position;
  const cloned = await ch.clone({ reason: `Channel nuked by ${interaction.user.tag}` });
  await cloned.setPosition(position).catch(() => {});
  await ch.delete(`Channel nuked by ${interaction.user.tag}`);

  await cloned.send(`◈ Channel reset by <@${interaction.user.id}>.`);
  await new ModerationService().logSimpleModAction({
    guild: interaction.guild,
    title: 'Channel Nuked',
    color: 0xef4444,
    fields: [
      { name: '◉ New Channel', value: `<#${cloned.id}>`, inline: true },
      { name: '◈ Moderator', value: `<@${interaction.user.id}>`, inline: true },
    ],
  });
}

export const channelHygieneCommands: Command[] = [
  purgeCommand,
  slowmodeCommand,
  lockCommand,
  unlockCommand,
  nukeCommand,
];
