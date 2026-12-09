import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command } from '../types.js';
import { ModerationService } from '../../moderation/index.js';
import { checkTargetHierarchy, ensureModPermission } from './helpers.js';

function createTimeoutCommand(cmdName: 'timeout' | 'mute', desc: string): Command {
  const data = new SlashCommandBuilder()
    .setName(cmdName)
    .setDescription(desc)
    .addUserOption((o) => o.setName('user').setDescription('Member to timeout').setRequired(true))
    .addStringOption((o) =>
      o.setName('duration').setDescription('Duration (e.g. 10m, 2h, 1d)').setRequired(true),
    )
    .addStringOption((o) => o.setName('reason').setDescription('Reason or alias').setRequired(true));

  const execute = async (interaction: ChatInputCommandInteraction): Promise<void> => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ModerateMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const duration = interaction.options.getString('duration', true);
    const reason = interaction.options.getString('reason', true);
    const member = await interaction.guild!.members.fetch(target.id);
    await checkTargetHierarchy(interaction, member);

    const modService = new ModerationService();
    const c = await modService.timeout({
      guild: interaction.guild!,
      client: interaction.client,
      member,
      moderatorId: interaction.user.id,
      durationInput: duration,
      rawReason: reason,
    });

    await interaction.editReply(
      `◈ **Case #${c.caseNumber}**  •  Timed out <@${target.id}> for \`${duration}\` — ${c.reason}`,
    );
  };

  return { data, execute };
}

function createUntimeoutCommand(cmdName: 'untimeout' | 'unmute', desc: string): Command {
  const data = new SlashCommandBuilder()
    .setName(cmdName)
    .setDescription(desc)
    .addUserOption((o) => o.setName('user').setDescription('Member to untimeout').setRequired(true))
    .addStringOption((o) =>
      o.setName('reason').setDescription('Reason for removing timeout').setRequired(false),
    );

  const execute = async (interaction: ChatInputCommandInteraction): Promise<void> => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ModerateMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const reason = interaction.options.getString('reason') ?? 'Timeout removed by moderator';
    const member = await interaction.guild!.members.fetch(target.id);
    await checkTargetHierarchy(interaction, member);

    const modService = new ModerationService();
    const c = await modService.untimeout({
      guild: interaction.guild!,
      member,
      moderatorId: interaction.user.id,
      rawReason: reason,
    });

    await interaction.editReply(
      `◈ **Case #${c.caseNumber}**  •  Removed timeout for <@${target.id}> — ${c.reason}`,
    );
  };

  return { data, execute };
}

export const warnCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Warn a member and trigger configured escalation rules')
    .addUserOption((o) => o.setName('user').setDescription('Member to warn').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason or alias').setRequired(true)),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ModerateMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const reason = interaction.options.getString('reason', true);
    const member = await interaction.guild!.members.fetch(target.id).catch(() => null);
    if (member) await checkTargetHierarchy(interaction, member);

    const modService = new ModerationService();
    const { modCase, escalationCase } = await modService.warn({
      guild: interaction.guild!,
      client: interaction.client,
      targetUserId: target.id,
      moderatorId: interaction.user.id,
      rawReason: reason,
      member,
    });

    const escNote = escalationCase
      ? `\n▸ Auto-Escalation triggered: **Case #${escalationCase.caseNumber}** (${escalationCase.action})`
      : '';
    await interaction.editReply(
      `◈ **Case #${modCase.caseNumber}**  •  Warned <@${target.id}> — ${modCase.reason}${escNote}`,
    );
  },
};

export const warningsCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('warnings')
    .setDescription('View active warnings for a member')
    .addUserOption((o) => o.setName('user').setDescription('Member to inspect').setRequired(true)),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ModerateMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const modService = new ModerationService();
    const all = await modService.getUserCases(interaction.guildId!, target.id);
    const warns = all.filter(
      (c) => (c.action === 'WARN' || c.action === 'AUTOMOD_WARN') && c.active,
    );

    const embed = new EmbedBuilder()
      .setTitle(`◈ Active Warnings  •  ${target.tag}`)
      .setColor(0xf59e0b)
      .setDescription(
        warns.length === 0
          ? '*No active warnings recorded.*'
          : warns
              .slice(0, 15)
              .map((w) => `▸ **#${w.caseNumber}**  •  ${w.reason}  *(by <@${w.moderatorId}>)*`)
              .join('\n'),
      )
      .setFooter({ text: `Total active warnings: ${warns.length}` })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  },
};

export const delwarnCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('delwarn')
    .setDescription('Delete a specific warning by case number')
    .addIntegerOption((o) =>
      o.setName('case_number').setDescription('Warning case number').setMinValue(1).setRequired(true),
    ),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ModerateMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const caseNumber = interaction.options.getInteger('case_number', true);
    const ok = await new ModerationService().delwarn(interaction.guildId!, caseNumber);
    await interaction.editReply(
      ok
        ? `◈ Warning **#${caseNumber}** has been removed.`
        : `■ Warning **#${caseNumber}** was not found or is not an active warning.`,
    );
  },
};

export const clearwarnsCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('clearwarns')
    .setDescription('Clear all active warnings for a member')
    .addUserOption((o) => o.setName('user').setDescription('Member to clear').setRequired(true)),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ModerateMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const count = await new ModerationService().clearwarns(interaction.guildId!, target.id);
    await interaction.editReply(`◈ Cleared **${count}** active warning(s) for <@${target.id}>.`);
  },
};

export const timeoutCommand = createTimeoutCommand('timeout', 'Timeout a member (e.g. 10m, 2h, 1d)');
export const muteCommand = createTimeoutCommand('mute', 'Mute (timeout) a member (e.g. 10m, 2h, 1d)');
export const untimeoutCommand = createUntimeoutCommand('untimeout', 'Remove timeout from a member');
export const unmuteCommand = createUntimeoutCommand('unmute', 'Unmute (remove timeout from) a member');

export const kickCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Kick a member from the server')
    .addUserOption((o) => o.setName('user').setDescription('Member to kick').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason or alias').setRequired(true)),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.KickMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const reason = interaction.options.getString('reason', true);
    const member = await interaction.guild!.members.fetch(target.id);
    await checkTargetHierarchy(interaction, member);

    const c = await new ModerationService().kick({
      guild: interaction.guild!,
      client: interaction.client,
      member,
      moderatorId: interaction.user.id,
      rawReason: reason,
    });
    await interaction.editReply(`◈ **Case #${c.caseNumber}**  •  Kicked <@${target.id}> — ${c.reason}`);
  },
};

export const banCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Ban a user from the server')
    .addUserOption((o) => o.setName('user').setDescription('User to ban').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason or alias').setRequired(true))
    .addIntegerOption((o) =>
      o.setName('delete_days').setDescription('Days of messages to delete (0-7)').setMinValue(0).setMaxValue(7),
    ),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.BanMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const reason = interaction.options.getString('reason', true);
    const deleteDays = interaction.options.getInteger('delete_days') ?? 0;
    const member = await interaction.guild!.members.fetch(target.id).catch(() => null);
    if (member) await checkTargetHierarchy(interaction, member);

    const c = await new ModerationService().ban({
      guild: interaction.guild!,
      client: interaction.client,
      targetUserId: target.id,
      moderatorId: interaction.user.id,
      rawReason: reason,
      deleteDays,
    });
    await interaction.editReply(`◈ **Case #${c.caseNumber}**  •  Banned <@${target.id}> — ${c.reason}`);
  },
};

export const unbanCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('unban')
    .setDescription('Unban a user by Discord ID')
    .addStringOption((o) => o.setName('user_id').setDescription('Discord user ID').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason for unban').setRequired(true)),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.BanMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const userId = interaction.options.getString('user_id', true).trim();
    const reason = interaction.options.getString('reason', true);
    const c = await new ModerationService().unban({
      guild: interaction.guild!,
      targetUserId: userId,
      moderatorId: interaction.user.id,
      rawReason: reason,
    });
    await interaction.editReply(`◈ **Case #${c.caseNumber}**  •  Unbanned <@${userId}> — ${c.reason}`);
  },
};

export const softbanCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('softban')
    .setDescription('Ban and immediately unban a user to purge their recent messages')
    .addUserOption((o) => o.setName('user').setDescription('User to softban').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason or alias').setRequired(true))
    .addIntegerOption((o) =>
      o.setName('delete_days').setDescription('Days of messages to delete (1-7)').setMinValue(1).setMaxValue(7),
    ),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.BanMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const reason = interaction.options.getString('reason', true);
    const deleteDays = interaction.options.getInteger('delete_days') ?? 1;
    const member = await interaction.guild!.members.fetch(target.id).catch(() => null);
    if (member) await checkTargetHierarchy(interaction, member);

    const c = await new ModerationService().softban({
      guild: interaction.guild!,
      client: interaction.client,
      targetUserId: target.id,
      moderatorId: interaction.user.id,
      rawReason: reason,
      deleteDays,
    });
    await interaction.editReply(`◈ **Case #${c.caseNumber}**  •  Softbanned <@${target.id}> — ${c.reason}`);
  },
};

export const tempbanCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('tempban')
    .setDescription('Temporarily ban a user with automatic scheduled unban')
    .addUserOption((o) => o.setName('user').setDescription('User to tempban').setRequired(true))
    .addStringOption((o) =>
      o.setName('duration').setDescription('Duration (e.g. 2h, 7d, 2w)').setRequired(true),
    )
    .addStringOption((o) => o.setName('reason').setDescription('Reason or alias').setRequired(true)),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.BanMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const duration = interaction.options.getString('duration', true);
    const reason = interaction.options.getString('reason', true);
    const member = await interaction.guild!.members.fetch(target.id).catch(() => null);
    if (member) await checkTargetHierarchy(interaction, member);

    const { modCase, expiresAt } = await new ModerationService().tempban({
      guild: interaction.guild!,
      client: interaction.client,
      targetUserId: target.id,
      moderatorId: interaction.user.id,
      durationInput: duration,
      rawReason: reason,
    });
    await interaction.editReply(
      `◈ **Case #${modCase.caseNumber}**  •  Tempbanned <@${target.id}> until <t:${Math.floor(
        expiresAt.getTime() / 1000,
      )}:F> — ${modCase.reason}`,
    );
  },
};

export const memberActionCommands: Command[] = [
  warnCommand,
  warningsCommand,
  delwarnCommand,
  clearwarnsCommand,
  timeoutCommand,
  muteCommand,
  untimeoutCommand,
  unmuteCommand,
  kickCommand,
  banCommand,
  unbanCommand,
  softbanCommand,
  tempbanCommand,
];
