import { ChannelType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types.js';
import { ModerationService } from '../../moderation/index.js';
import { checkTargetHierarchy, ensureModPermission } from './helpers.js';

export const vkickCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('vkick')
    .setDescription('Disconnect a member from their current voice channel')
    .addUserOption((o) => o.setName('user').setDescription('Member to disconnect').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason for disconnecting')),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.MoveMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const reason = interaction.options.getString('reason') ?? 'Disconnected from voice by staff';
    const member = await interaction.guild!.members.fetch(target.id);
    await checkTargetHierarchy(interaction, member);

    if (!member.voice.channelId) {
      await interaction.editReply(`■ <@${target.id}> is not connected to a voice channel.`);
      return;
    }

    const fromChannelId = member.voice.channelId;
    await member.voice.disconnect(reason);
    await new ModerationService().logSimpleModAction({
      guild: interaction.guild!,
      title: 'Voice Disconnect',
      color: 0xf97316,
      fields: [
        { name: '◉ Member', value: `<@${target.id}>`, inline: true },
        { name: '◈ Moderator', value: `<@${interaction.user.id}>`, inline: true },
        { name: '▸ Channel', value: `<#${fromChannelId}>`, inline: true },
        { name: '▸ Reason', value: reason },
      ],
    });

    await interaction.editReply(`◈ Disconnected <@${target.id}> from <#${fromChannelId}>.`);
  },
};

export const vmoveCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('vmove')
    .setDescription('Move a member to another voice channel')
    .addUserOption((o) => o.setName('user').setDescription('Member to move').setRequired(true))
    .addChannelOption((o) =>
      o
        .setName('channel')
        .setDescription('Target voice channel')
        .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
        .setRequired(true),
    ),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.MoveMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const channel = interaction.options.getChannel('channel', true);
    const member = await interaction.guild!.members.fetch(target.id);
    await checkTargetHierarchy(interaction, member);

    if (!member.voice.channelId) {
      await interaction.editReply(`■ <@${target.id}> is not connected to a voice channel.`);
      return;
    }

    await member.voice.setChannel(channel.id, `Moved by ${interaction.user.tag}`);
    await new ModerationService().logSimpleModAction({
      guild: interaction.guild!,
      title: 'Voice Move',
      fields: [
        { name: '◉ Member', value: `<@${target.id}>`, inline: true },
        { name: '◈ Moderator', value: `<@${interaction.user.id}>`, inline: true },
        { name: '▸ Destination', value: `<#${channel.id}>`, inline: true },
      ],
    });

    await interaction.editReply(`◈ Moved <@${target.id}> to <#${channel.id}>.`);
  },
};

export const temproleCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('temprole')
    .setDescription('Temporarily assign a role to a member with automatic expiry')
    .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
    .addRoleOption((o) => o.setName('role').setDescription('Role to assign').setRequired(true))
    .addStringOption((o) =>
      o.setName('duration').setDescription('Duration (e.g. 30m, 2h, 7d)').setRequired(true),
    )
    .addStringOption((o) => o.setName('reason').setDescription('Reason')),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ManageRoles))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const role = interaction.options.getRole('role', true);
    const duration = interaction.options.getString('duration', true);
    const reason = interaction.options.getString('reason') ?? 'Temporary role assignment';

    const member = await interaction.guild!.members.fetch(target.id);
    await checkTargetHierarchy(interaction, member);

    const botMember =
      interaction.guild!.members.me ?? (await interaction.guild!.members.fetchMe().catch(() => null));
    if (botMember && role.position >= botMember.roles.highest.position) {
      await interaction.editReply('■ My highest role must be above the target role to assign it.');
      return;
    }

    const { modCase, expiresAt } = await new ModerationService().temprole({
      guild: interaction.guild!,
      member,
      roleId: role.id,
      moderatorId: interaction.user.id,
      durationInput: duration,
      rawReason: reason,
    });

    await interaction.editReply(
      `◈ **Case #${modCase.caseNumber}**  •  Assigned <@&${role.id}> to <@${target.id}> until <t:${Math.floor(
        expiresAt.getTime() / 1000,
      )}:F>.`,
    );
  },
};

export const voiceRoleCommands: Command[] = [vkickCommand, vmoveCommand, temproleCommand];
