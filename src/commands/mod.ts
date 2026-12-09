import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type GuildTextBasedChannel,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { isStaffOrNightMod } from '../shared/permissions.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { ModerationService } from '../moderation/index.js';

export const modDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('mod')
  .setDescription('Sapphire-replacement moderation, case tracking, and purge tools')
  .addSubcommand((sub) =>
    sub
      .setName('warn')
      .setDescription('Warn a member and record a moderation case')
      .addUserOption((opt) => opt.setName('user').setDescription('Member to warn').setRequired(true))
      .addStringOption((opt) =>
        opt.setName('reason').setDescription('Reason or alias (e.g. spam, ads)').setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('timeout')
      .setDescription('Timeout a member (e.g. 10m, 2h, 1d)')
      .addUserOption((opt) => opt.setName('user').setDescription('Member to timeout').setRequired(true))
      .addStringOption((opt) =>
        opt.setName('duration').setDescription('Duration (e.g. 10m, 2h, 1d)').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('reason').setDescription('Reason or alias').setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('kick')
      .setDescription('Kick a member from the server')
      .addUserOption((opt) => opt.setName('user').setDescription('Member to kick').setRequired(true))
      .addStringOption((opt) =>
        opt.setName('reason').setDescription('Reason or alias').setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('ban')
      .setDescription('Ban a member from the server')
      .addUserOption((opt) => opt.setName('user').setDescription('User to ban').setRequired(true))
      .addStringOption((opt) =>
        opt.setName('reason').setDescription('Reason or alias').setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('delete_days')
          .setDescription('Days of messages to delete (0-7)')
          .setMinValue(0)
          .setMaxValue(7)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('unban')
      .setDescription('Unban a user by Discord ID')
      .addStringOption((opt) =>
        opt.setName('user_id').setDescription('Discord user ID to unban').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('reason').setDescription('Reason for unban').setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('cases')
      .setDescription('View moderation cases for a member')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('Member to inspect').setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('pardon')
      .setDescription('Pardon (deactivate) a moderation case by case number')
      .addIntegerOption((opt) =>
        opt.setName('case_number').setDescription('Case number').setMinValue(1).setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('reason').setDescription('Reason for pardon').setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('purge')
      .setDescription('Bulk-delete 2 to 100 recent messages (<14 days old)')
      .addIntegerOption((opt) =>
        opt
          .setName('count')
          .setDescription('Number of messages to scan/delete (2-100)')
          .setMinValue(2)
          .setMaxValue(100)
          .setRequired(true),
      )
      .addUserOption((opt) =>
        opt.setName('user').setDescription('Only delete messages from this user').setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('filter')
          .setDescription('Message filter')
          .addChoices(
            { name: 'All', value: 'all' },
            { name: 'Bots only', value: 'bots' },
            { name: 'Links only', value: 'links' },
            { name: 'Embeds only', value: 'embeds' },
          )
          .setRequired(false),
      ),
  );

export const handleMod: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({
      content: '`/mod` can only be used inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guildConfig = await new GuildConfigRepository().getGuildConfig(interaction.guildId).catch(() => null);
  if (!isStaffOrNightMod(interaction, guildConfig)) {
    await interaction.reply({
      content: 'You do not have permission to use moderation commands.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const sub = interaction.options.getSubcommand(true);
  const modService = new ModerationService();

  try {
    if (sub === 'warn') {
      const target = interaction.options.getUser('user', true);
      const reason = interaction.options.getString('reason', true);
      const { modCase: c } = await modService.warn({
        guild: interaction.guild,
        client: interaction.client,
        targetUserId: target.id,
        moderatorId: interaction.user.id,
        rawReason: reason,
      });
      await interaction.editReply(`Case #${c.caseNumber}: Warned <@${target.id}> — ${c.reason}`);
      return;
    }

    if (sub === 'timeout') {
      const target = interaction.options.getUser('user', true);
      const duration = interaction.options.getString('duration', true);
      const reason = interaction.options.getString('reason', true);
      const member = await interaction.guild.members.fetch(target.id);
      const c = await modService.timeout({
        guild: interaction.guild,
        client: interaction.client,
        member,
        moderatorId: interaction.user.id,
        durationInput: duration,
        rawReason: reason,
      });
      await interaction.editReply(
        `Case #${c.caseNumber}: Timed out <@${target.id}> for ${duration} — ${c.reason}`,
      );
      return;
    }

    if (sub === 'kick') {
      const target = interaction.options.getUser('user', true);
      const reason = interaction.options.getString('reason', true);
      const member = await interaction.guild.members.fetch(target.id);
      const c = await modService.kick({
        guild: interaction.guild,
        client: interaction.client,
        member,
        moderatorId: interaction.user.id,
        rawReason: reason,
      });
      await interaction.editReply(`Case #${c.caseNumber}: Kicked <@${target.id}> — ${c.reason}`);
      return;
    }

    if (sub === 'ban') {
      const target = interaction.options.getUser('user', true);
      const reason = interaction.options.getString('reason', true);
      const deleteDays = interaction.options.getInteger('delete_days') ?? 0;
      const c = await modService.ban({
        guild: interaction.guild,
        client: interaction.client,
        targetUserId: target.id,
        moderatorId: interaction.user.id,
        rawReason: reason,
        deleteDays,
      });
      await interaction.editReply(`Case #${c.caseNumber}: Banned <@${target.id}> — ${c.reason}`);
      return;
    }

    if (sub === 'unban') {
      const userId = interaction.options.getString('user_id', true).trim();
      const reason = interaction.options.getString('reason', true);
      const c = await modService.unban({
        guild: interaction.guild,
        targetUserId: userId,
        moderatorId: interaction.user.id,
        rawReason: reason,
      });
      await interaction.editReply(`Case #${c.caseNumber}: Unbanned \`${userId}\` — ${c.reason}`);
      return;
    }

    if (sub === 'cases') {
      const target = interaction.options.getUser('user', true);
      const cases = await modService.getUserCases(interaction.guildId, target.id);
      if (cases.length === 0) {
        await interaction.editReply(`No moderation cases found for <@${target.id}>.`);
        return;
      }
      const lines = cases
        .slice(0, 15)
        .map(
          (c) =>
            `**#${c.caseNumber}** [${c.action}] ${c.active ? '' : '(Pardoned) '}— ${c.reason}`,
        )
        .join('\n');
      const embed = new EmbedBuilder()
        .setTitle(`Moderation Cases — ${target.username}`)
        .setColor(0x6366f1)
        .setDescription(lines)
        .setTimestamp();
      await interaction.editReply({ embeds: [embed] });
      return;
    }

    if (sub === 'pardon') {
      const caseNumber = interaction.options.getInteger('case_number', true);
      const reason = interaction.options.getString('reason', true);
      const updated = await modService.pardonCase({
        guild: interaction.guild,
        caseNumber,
        moderatorId: interaction.user.id,
        reason,
      });
      if (!updated) {
        await interaction.editReply(`Case #${caseNumber} not found.`);
        return;
      }
      await interaction.editReply(`Case #${caseNumber} pardoned: ${reason}`);
      return;
    }

    if (sub === 'purge') {
      const count = interaction.options.getInteger('count', true);
      const targetUser = interaction.options.getUser('user');
      const filter = interaction.options.getString('filter') ?? 'all';
      const channel = interaction.channel as GuildTextBasedChannel | null;
      if (!channel || !('bulkDelete' in channel)) {
        await interaction.editReply('Cannot bulk-delete messages in this channel.');
        return;
      }

      const fetched = await channel.messages.fetch({ limit: count });
      const fourteenDaysAgo = Date.now() - 14 * 86_400_000;
      const toDelete = fetched.filter((m) => {
        if (m.createdTimestamp <= fourteenDaysAgo) return false;
        if (targetUser && m.author.id !== targetUser.id) return false;
        if (filter === 'bots' && !m.author.bot) return false;
        if (filter === 'links' && !/https?:\/\//i.test(m.content)) return false;
        if (filter === 'embeds' && m.embeds.length === 0) return false;
        return true;
      });

      const deleted = await channel.bulkDelete(toDelete, true);
      await modService.logPurgeSummary({
        guild: interaction.guild,
        channelId: channel.id,
        moderatorId: interaction.user.id,
        deletedCount: deleted.size,
        filter,
      });
      await interaction.editReply(`Deleted **${deleted.size}** message(s) (filter: ${filter}).`);
    }
  } catch (err) {
    await interaction.editReply(
      `Moderation action failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
    );
  }
};

export const modCommand: Command = {
  data: modDefinition,
  execute: handleMod,
};
