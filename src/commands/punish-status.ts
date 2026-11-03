import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getActivePunishmentService } from '../punishment/index.js';

export const punishStatusDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('punish-status')
  .setDescription('Owner-only: Inspect the voice rotation punishment status of a member')
  .addUserOption((opt) =>
    opt.setName('member').setDescription('Target member').setRequired(true),
  );

export const handlePunishStatus: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!interaction.guild) {
    await interaction.editReply({
      content: '❌ The `/punish-status` command can only be executed within a server.',
    });
    return;
  }

  const punishmentService = getActivePunishmentService();

  const auth = punishmentService.verifyOwner(interaction.user.id);
  if (!auth.authorized) {
    await interaction.editReply({
      content: `⛔ ${auth.reason ?? 'Unauthorized: Server-side owner verification failed.'}`,
    });
    return;
  }

  const targetUser = interaction.options.getUser('member', true);
  const statusView = await punishmentService.getStatus(interaction.guild.id, targetUser.id);

  if (!statusView.found || !statusView.punishment) {
    await interaction.editReply({
      content: `ℹ️ Member <@${targetUser.id}> does not have an active or paused voice rotation punishment.`,
    });
    return;
  }

  const p = statusView.punishment;
  const statusEmoji = p.status === 'active' ? '🟢 Active' : '⏸️ Paused';

  const embed = new EmbedBuilder()
    .setTitle(`Voice Punishment Status: ${targetUser.username}`)
    .setColor(p.status === 'active' ? 0x2ecc71 : 0xf39c12)
    .addFields(
      { name: 'Target', value: `<@${targetUser.id}>`, inline: true },
      { name: 'Status', value: statusEmoji, inline: true },
      {
        name: 'Current Channel',
        value: statusView.currentChannelId ? `<#${statusView.currentChannelId}>` : 'None',
        inline: true,
      },
      {
        name: 'Next Channel',
        value: statusView.nextChannelId ? `<#${statusView.nextChannelId}>` : 'Final Channel',
        inline: true,
      },
      {
        name: 'Channel Dwell Time Left',
        value: `${statusView.timeRemainingInChannelSeconds}s`,
        inline: true,
      },
      {
        name: 'Progress',
        value: `${statusView.channelsVisited + 1} / ${statusView.totalChannels} channels`,
        inline: true,
      },
      {
        name: 'Overall Deadline',
        value: `<t:${Math.floor(p.overallDeadlineAt.getTime() / 1000)}:R>`,
        inline: true,
      },
      { name: 'Punishment ID', value: `\`${p.id}\``, inline: true },
    )
    .setFooter({ text: 'Chief Meow Moderation • Voice Punishment' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
};

export const punishStatusCommand: Command = {
  data: punishStatusDefinition,
  execute: handlePunishStatus,
};
